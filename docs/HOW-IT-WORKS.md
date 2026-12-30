# How It Works

> End-to-end explanation of DropDeploy's runtime behavior.
> For code structure and conventions, see [ARCHITECTURE.md](./ARCHITECTURE.md).

---

## 1. Overview

DropDeploy lets users deploy projects instantly by pasting a GitHub or GitLab repository URL, or by selecting a repo from a connected account (including private repos). The system clones the repo, builds a Docker image, starts a container, and returns a live subdomain URL.

```mermaid
graph LR
    A[Paste URL or Pick Repo] --> B[Queue Job]
    B --> C[Clone Repo]
    C --> D[Build Docker Image]
    D --> E[Start Container]
    E --> F[Live URL Ready]

    style A fill:#e0f2fe
    style F fill:#dcfce7
```

**Two processes run side by side:**

| Process | Command | Purpose |
|---------|---------|---------|
| **Next.js app** | `npm run dev` / `npm start` | UI + API routes |
| **BullMQ worker** | `npm run worker` | Background deployment jobs |

---

## 2. System Architecture

```mermaid
graph TB
    subgraph Client["Browser"]
        UI[React UI + shadcn/ui]
    end

    subgraph Server["Next.js Server"]
        API[API Routes]
        MW[Middleware — JWT]
        SVC[Services]
    end

    subgraph Worker["Worker Process"]
        BW[BullMQ Worker]
    end

    subgraph External["Infrastructure"]
        PG[(PostgreSQL)]
        RD[(Redis)]
        DK[Docker Engine]
        NG[Nginx Proxy]
    end

    UI -->|HTTP| API
    API --> MW
    API --> SVC
    SVC --> PG
    SVC -->|enqueue| RD
    RD -->|dequeue| BW
    BW --> SVC
    SVC --> DK
    NG -->|route traffic| DK
    UI -.->|subdomain| NG
```

---

## 3. Database Models

```mermaid
erDiagram
    User ||--o{ Project : owns
    User ||--o{ GitProvider : "connects"
    Project ||--o{ Deployment : has
    Project ||--o| ProjectShowcase : "publishes"
    Project ||--o{ ProxyHit : "receives"

    User {
        string id PK "cuid"
        string email UK
        string passwordHash "bcrypt"
        datetime createdAt
    }

    GitProvider {
        string id PK "cuid"
        enum provider "GITHUB | GITLAB"
        string providerUserId
        string username
        string avatarUrl
        string encryptedToken "AES-256-GCM"
        string iv
        string authTag
        string encryptedRefreshToken "GitLab only"
        datetime tokenExpiresAt "GitLab only"
        string userId FK
    }

    Project {
        string id PK "cuid"
        string name
        string slug UK "used as subdomain"
        string githubUrl
        enum source "GITHUB | GITLAB"
        enum type "STATIC | NODEJS | NEXTJS | DJANGO | REACT | VUE | SVELTE | ..."
        string branch "default: main"
        boolean useStaticHosting "default: false — user preference for static types"
        string userId FK
    }

    Deployment {
        string id PK "cuid"
        enum status "QUEUED | BUILDING | DEPLOYED | FAILED"
        string buildStep "CLONING | SCANNING | BUILDING_IMAGE | EXTRACTING | STARTING (kept on failure)"
        string failureReason "one line, why a FAILED deployment failed"
        int containerPort "host port 4000-9999 (null for static)"
        enum servingMethod "CONTAINER | STATIC_FILES — default: CONTAINER"
        string subdomain UK
        text buildLog
        string commitHash
        datetime startedAt
        datetime completedAt
        string projectId FK
    }

    ProjectShowcase {
        string id PK "cuid"
        string projectId FK UK
        string shortDescription "max 140 chars"
        string[] tags
        string liveUrl
        string repoUrl
        string contactUrl
        boolean isPublished
        datetime publishedAt
        int viewCount
    }

    ProxyHit {
        string id PK "cuid"
        string projectId FK
        string path "default: /"
        string referer
        string device "mobile | desktop | bot | unknown"
        int status "what the visitor got; 502/504 when the app was unreachable"
        int durationMs "until the response headers"
        datetime createdAt
    }

    PlatformEvent {
        string id PK "cuid"
        string event "allowlisted event name"
        string userId "optional"
        json meta "optional payload"
        datetime createdAt
    }
```

---

## 4. User Flows

### 4.1 Registration & Login

```mermaid
sequenceDiagram
    actor U as User
    participant P as /register page
    participant API as POST /api/auth/register
    participant AS as AuthService
    participant DB as PostgreSQL

    U->>P: Fill email + password
    P->>API: POST { email, password }
    API->>API: Zod validate (registerSchema)
    API->>AS: register(email, password)
    AS->>AS: bcrypt.hash(password)
    AS->>DB: INSERT user
    AS->>AS: sign JWT (jose, HS256)
    AS-->>API: { accessToken, user }
    API->>API: setAuthCookie(httpOnly)
    API-->>P: 201 Created
    P->>P: redirect to /dashboard
```

Login follows the same flow but verifies the password instead of creating a user. Logout (`POST /api/auth/logout`) revokes the session's token server-side, then clears the session and site-view cookies (see §9).

### 4.2 Project Creation

1. User clicks **"New Project"** on the dashboard.
2. Fills in: project name, repository URL (GitHub or GitLab), framework type, and optionally a branch (defaults to `main`).
   - If a Git provider is connected: **"Pick from GitHub"** / **"Pick from GitLab"** buttons open the repo picker — a searchable modal that fills the form automatically.
   - Source (`GITHUB` / `GITLAB`) is auto-detected from the URL. Manual URL input is always available as fallback.
3. `POST /api/projects` validates input with Zod (`createProjectSchema`).
4. `ProjectService.create()` generates a unique slug and inserts a `Project` row.
5. Dashboard refreshes to show the new project tile.

### 4.3 Git Provider Connection (OAuth)

Users connect their GitHub and/or GitLab accounts once from **Settings → Git Connections** or during project creation.

```mermaid
sequenceDiagram
    actor U as User
    participant UI as Browser
    participant API as /api/auth/github/connect
    participant CB as /api/auth/github/callback
    participant GH as GitHub OAuth
    participant DB as PostgreSQL

    U->>UI: Click "Connect GitHub"
    UI->>API: GET (link navigation)
    API->>API: Generate nonce, store in Redis (10min TTL)
    API-->>UI: 302 → GitHub OAuth
    UI->>GH: Authorize app
    GH-->>CB: code + state
    CB->>CB: Verify JWT state + Redis nonce (one-time use)
    CB->>GH: Exchange code for token
    CB->>GH: Fetch user profile
    CB->>CB: AES-256-GCM encrypt token
    CB->>DB: Upsert GitProvider record
    CB-->>UI: 302 → /dashboard?connected=github
```

GitLab additionally stores a refresh token and expiry — `GitProviderService.getTokenForDeployment()` auto-refreshes expired tokens transparently before each deploy.

### 4.4 Project Detail Page

The project detail page has **four tabs**:

| Tab | Contents |
|-----|----------|
| **Overview** | Deployment status, live URL, deployment history |
| **Analytics** | Traffic metrics: total visits, visits this week, 14-day visit chart, device breakdown (mobile/desktop/bot) |
| **Publish** | Publish the project to the public Explore page (short description, an optional "How you built it" story, skills, links) |
| **Settings** | Edit name, description, framework type, deploy branch, or delete the project |
| **Advanced** | Interactive terminal |

### 4.5 Public Explore Page

`/explore` lists all published project showcases. Each card links to `/explore/[slug]`, which renders the project's full showcase with:
- SEO metadata via Next.js `generateMetadata()`
- JSON-LD structured data (`SoftwareApplication` schema) for search engine indexing
- View count incremented on each page load (via `showcaseService.getPublicBySlug()`)

The page is indexed by search engines via the dynamic `/sitemap.xml` (Next.js `sitemap.ts`). `/robots.txt` allows `/` and `/explore` while blocking `/api/`, `/dashboard/`, and auth routes.

### 4.6 Batches: adding students

Students join a batch with its join link, or an admin or a mentor of the batch adds them by email (Admin → Batches → a batch, or the mentor's batch page; up to 100 emails a request, 20 requests an hour). Each mentor may also invite at most 200 people a day, whether or not email is on, which also caps the accounts they create: invite emails share the platform's daily email quota (Admin → Email) with password resets and admin invites, so one mentor must not be able to use it up. Only people actually invited count, not existing accounts or invalid entries; a request is refused only once the 200 are used up, so one request can go over by up to 99. Admins have no such limit.

- **No account:** an invited account is created and added as a student, in one transaction. Admins always get the invite links; mentors get them only while email is off, because whoever opens a link first sets the password. When email is on, the invites are also emailed after the response.
- **Existing account:** admins add it (or bring back an ended membership). Mentors cannot: they would read that person's future projects, so the reply says to send the join link (while joining is open) or ask an admin.
- **Skipped:** invalid emails, current students and mentors of the batch, and (admins) suspended accounts. An account that someone else registers or changes while the request runs is skipped too; only real changes are listed as added. Archived batches refuse the whole request.

Mentors also see the join link while joining is open, and their students, marked "Hasn't set a password" until they accept their invite or replace a password an admin set. Every add is in the audit log as `COHORT_STUDENTS_ADDED`, with emails only.

### 4.7 Batches: moving a project

On a batch's admin page, each project has **Move to batch…**: pick one of the other live batches its owner is a current student in (listed by `GET /api/admin/cohorts/:cohortId/projects/:projectId`; the move is `PATCH` on the same path with `{ toCohortId }`, admins only). Only the project's batch changes; deployments and the site are untouched, and the old batch's mentors lose access on their next request. The owner must already be a current student in the target batch, otherwise the move is refused with 409 ("Add the student to that batch first"). An archived target and the batch the project is already in are refused with 409 too (moving to the same batch is never a silent no-op). Moves work while batches are switched off, like removing a project, and are in the audit log as `COHORT_PROJECT_MOVED` with `from` and `to` batch ids.

---

## 5. Deployment Pipeline

This is the core of DropDeploy. When a user clicks **"Deploy"**, the following pipeline executes. Static types (STATIC, REACT, VUE, SVELTE) follow a different path after the Docker build — files are extracted to disk and the container is destroyed. Dynamic types (NODEJS, NEXTJS, DJANGO, FASTAPI, FLASK, GO, RUST, JAVA) run a persistent container as before.

```mermaid
flowchart TB
    T["User clicks Deploy"] --> S1

    subgraph API["API Layer (synchronous)"]
        S1["Step 1: POST /api/projects/:id/deploy"]
        S1 --> S2["Step 2: Create deployment record (QUEUED) + enqueue job"]
    end

    S2 -->|async via Redis| S3

    subgraph WK["Worker Process (asynchronous)"]
        S3["Step 3: Worker picks up job"]
        S3 --> S4["Step 4: Clone or update repo"]
        S4 --> S5["Step 5: Select Dockerfile template"]
        S5 --> S6["Step 6: Build Docker image"]
        S6 --> BRANCH{Static type?}
        BRANCH -->|Yes| S7A["Step 7A: Extract /usr/share/nginx/html to STATIC_SERVE_DIR/slug/"]
        S7A --> S7B["Destroy container + image"]
        S7B --> S8A["Finalize: servingMethod=STATIC_FILES"]
        BRANCH -->|No| S7["Step 7: Run container (persistent)"]
        S7 --> S8["Finalize: servingMethod=CONTAINER"]
    end

    S8A --> LIVE_S["Served by in-app proxy from disk"]
    S8 --> S9["Nginx routes traffic to container"]
    S9 --> LIVE["Live at my-app.domain.in"]

    style T fill:#e0f2fe
    style LIVE fill:#dcfce7
    style LIVE_S fill:#dcfce7
```

### Step 1: Trigger deploy

**File:** `src/app/api/projects/[id]/deploy/route.ts`

- Extracts user session from JWT cookie via `getSession(req)`.
- Calls `deploymentService.createDeployment(projectId, userId)`.

### Step 2: Create record & enqueue

**File:** `src/services/deployment/deployment.service.ts` -- `createDeployment()`

1. Looks up the project via `projectRepository.findById()`.
2. Authorizes -- confirms `project.userId === userId`.
3. Inserts a `Deployment` row with `status: QUEUED`.
4. Pushes a job onto the BullMQ `deployments` queue:
   ```json
   { "deploymentId": "clxyz...", "projectId": "clxyz..." }
   ```
5. **Queue settings:** 1 attempt (a failed build almost always fails the same way again), keeps the newest 100 completed and the newest 100 failed jobs.
6. **Graceful degradation:** If Redis is down, the deployment record is still created and can be retried later.

### Step 3: Worker picks up the job

**File:** `src/workers/deployment.worker.ts`

- Runs as a **separate process** via `npm run worker`.
- BullMQ `Worker` listens on the `deployments` queue.
- **Concurrency: 2** -- up to 2 builds run simultaneously (`BULLMQ_CONCURRENCY`); the rest wait in the queue.
- Calls `deploymentService.buildAndDeploy(deploymentId)`.

### Step 4: Clone or update repo

**File:** `src/services/git/git.service.ts` -- `ensureRepo()`

Before cloning, `DeploymentService` calls `GitProviderService.getTokenForDeployment()` to fetch a decrypted OAuth token for private repositories. The authenticated clone URL embeds the token (`x-access-token:<token>@github.com/...` for GitHub; `oauth2:<token>@gitlab.com/...` for GitLab). After clone, the remote origin is immediately scrubbed back to the clean URL so the token is never persisted in `.git/config`.

```mermaid
flowchart TD
    A[Fetch OAuth token if provider connected] --> B{Repo exists locally?}
    B -->|No| C[git clone authUrl -b branch]
    C --> D[Scrub token from .git/config remote]
    B -->|Yes| E[git fetch origin]
    E --> F[Update refspec for full branch discovery]
    F --> G{Shallow clone?}
    G -->|Yes| H[git fetch --unshallow]
    G -->|No| I[git checkout branch]
    H --> I
    I --> J[git reset --hard origin/branch]
    D --> K[Repo ready]
    J --> K
```

- **First deploy:** Clones into `PROJECTS_DIR/<slug>/` (default: `~/.dropdeploy/projects/`).
- **Subsequent deploys:** Fetches latest, switches branch if needed, hard-resets to `origin/<branch>`.
- Repos persist across deployments for faster subsequent builds.
- If git refuses a stored token (`Authentication failed`, `could not read Username`, HTTP 401), the failure reason is the reconnect sentence: _"Your GitHub connection has expired or was revoked. Reconnect GitHub in account Settings → Git Connections to continue."_ If git accepts the token but cannot read the repo (HTTP 403 or repo not found), it says the connected account cannot read it and that an organization owner may need to approve the app. Without a stored token, it says to connect the account there if the repository is private.

### Step 5: Select Dockerfile template

**File:** `src/services/docker/dockerfile.templates.ts`

Updates `buildStep` to `BUILDING_IMAGE`. Based on `project.type`, one of the following templates is used:

| Type | Base Image | Internal Port | Strategy |
|------|-----------|--------------|----------|
| **STATIC** | `nginx:alpine` | 80 | Copy files into Nginx html dir; container destroyed after extraction |
| **REACT** | `node:18-alpine` | — | Vite/CRA build + Nginx static serving; container destroyed after extraction |
| **VUE** | `node:18-alpine` | — | Vite build + Nginx static serving; container destroyed after extraction |
| **SVELTE** | `node:18-alpine` | — | Vite/SvelteKit build + Nginx; container destroyed after extraction |
| **NODEJS** | `node:18-alpine` | 3000 | `npm install --omit=dev` + `npm start` (persistent container) |
| **NEXTJS** | `node:18-alpine` | 3000 | Multi-stage build (builder + runner) (persistent container) |
| **DJANGO** | `python:3.12-slim` | 8000 | `pip install -r requirements.txt` + `collectstatic` + `gunicorn` with WhiteNoise for static files (persistent container) |
| **FASTAPI** | `python:3.12-slim` | 8000 | `pip install -r requirements.txt` + `uvicorn` (persistent container) |
| **FLASK** | `python:3.12-slim` | 8000 | `pip install -r requirements.txt` + `flask run` (persistent container) |

> **Note:** `nextjs-config-patcher.ts` adjusts Next.js config for standalone output when needed.

### Step 6: Build Docker image

**File:** `src/services/docker/docker.service.ts` -- `buildImage()`

1. Writes the Dockerfile into the cloned repo directory.
2. Builds via `dockerode` with tag `dropdeploy/<slug>:latest`.
3. Follows the build stream and checks for errors in each output chunk.
4. Verifies the image exists via `docker.getImage(tag).inspect()`.

### Step 7A: Static file extraction (STATIC / REACT / VUE / SVELTE only)

**File:** `src/services/deployment/deployment.service.ts` -- `buildAndDeploy()`

For projects with `servingMethod: STATIC_FILES`:

1. Creates a throwaway container from the built image.
2. Uses `tar-stream` to extract `/usr/share/nginx/html` from the container into `STATIC_SERVE_DIR/<slug>/` on the host.
3. Immediately stops and removes the container.
4. Removes the Docker image (`dropdeploy/<slug>:latest`).

No container remains running. RAM usage drops from ~128 MB to ~0 MB per static project. There is no port assignment.

### Step 7: Run container (NODEJS / NEXTJS / DJANGO / FASTAPI / FLASK / GO / RUST / JAVA)

**File:** `src/services/docker/docker.service.ts` -- `runContainer()`

Updates `buildStep` to `STARTING`.

1. Selects the internal container port based on project type (80 / 3000 / 8000).
2. Picks a random **host port** in range **4000--9999** (6,000-slot pool).
3. Creates the container with resource limits:
   - **Memory:** 512 MB hard limit
   - **CPU:** 1024 shares (default weight)
   - Port binding: container port → random host port
4. Starts the container.

### Step 8: Finalize deployment

Back in `buildAndDeploy()`, which now returns `{ slug, servingMethod, containerPort, commitHash, projectType }`:

1. Clears stale subdomains (previous deployment's subdomain set to `null` due to unique constraint).
2. Updates the deployment record:
   - `status: DEPLOYED`
   - `servingMethod: CONTAINER | STATIC_FILES`
   - `containerPort: <assigned port>` (null for static)
   - `subdomain: <project-slug>`
   - `completedAt: <timestamp>`
   - `buildStep: null` (cleared)
3. Worker logs serving method, type, and commit hash on completion.

### Step 9: Traffic routing

```mermaid
graph LR
    U["User Browser"] -->|"my-app.domain.in"| NG["Nginx Reverse Proxy"]
    NG -->|"/api/proxy/slug/..."| PROXY["In-App Proxy Route"]
    PROXY -->|"servingMethod=STATIC_FILES"| FS["Disk: STATIC_SERVE_DIR/slug/"]
    PROXY -->|"servingMethod=CONTAINER"| C["Docker Container (localhost:PORT)"]

    style U fill:#e0f2fe
    style FS fill:#dcfce7
    style C fill:#dcfce7
```

All subdomain traffic is routed through the in-app proxy at `/api/proxy/[slug]/[[...path]]`. The proxy checks `deployment.servingMethod`:

- **`STATIC_FILES`:** Reads files directly from `STATIC_SERVE_DIR/<slug>/` on disk. Serves correct MIME types, sets `Cache-Control: immutable` for hashed assets and `no-cache` for HTML. Unknown paths fall back to `index.html` (SPA support). Response is instant — no container boot. Behind the Caddy edge (which sends the shared `INTERNAL_EDGE_TOKEN` in `X-Entrify-Static-Edge`), the route still picks the file and runs the private gate, then returns an empty 200 naming it in `X-Entrify-Static-File`, and Caddy's `file_server` sends it with `Content-Length`, Range and 304s (see `infra/caddy/Caddyfile`).
- **`CONTAINER`:** Forwards the request to the container's host port on `localhost`.

---

## 6. Build Progress Tracking

Deployments track granular progress via the `buildStep` field:

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> CLONING: Worker picks up job
    CLONING --> BUILDING_IMAGE: Repo ready
    BUILDING_IMAGE --> STARTING: Image built
    STARTING --> DEPLOYED: Container running
    CLONING --> FAILED: Clone error
    BUILDING_IMAGE --> FAILED: Build error
    STARTING --> FAILED: Container error
    FAILED --> [*]
    DEPLOYED --> [*]
```

A successful deploy clears `buildStep`; a failed one keeps the step it stopped at (the progress UI only renders while `BUILDING`, and admin analytics groups failures by it). A retry resets it.

**Frontend indicators:**
- Completed steps: checkmark
- Active step: spinner
- Pending steps: empty circle

**Duration tracking:**
- `startedAt` set when worker begins processing
- `completedAt` set on success or failure
- UI shows elapsed time during builds, total duration after completion

---

## 7. Interactive Terminal

After deployment, users can execute commands inside the container from the **Advanced** tab.

```mermaid
sequenceDiagram
    actor U as User
    participant T as Terminal UI
    participant API as POST /terminal
    participant DTS as DockerTerminalService
    participant D as Docker Engine

    U->>T: Type command
    T->>API: { command: "ls -la" }
    API->>DTS: executeCommand(projectId, "ls -la")
    DTS->>DTS: Validate against allowlist
    DTS->>D: docker exec (create + start)
    D-->>DTS: Multiplexed stream
    DTS->>DTS: Demux stdout/stderr
    DTS-->>API: { stdout, stderr, exitCode }
    API-->>T: Display output
```

### Slash Commands

| Command | Description |
|---------|-------------|
| `/show-logs` | Last 500 lines of container logs |
| `/tail-logs` | Last 100 lines of container logs |
| `/env` | Environment variables |
| `/files` | List working directory contents |
| `/help` | Command reference |

### Safety

- Commands validated against an **allowlist** (ls, cat, pwd, echo, env, npm, node, python, curl, etc.).
- User commands are parsed into argv arrays and executed directly (no shell). Metacharacters (`;`, `|`, `&`, `` ` ``) are blocked to prevent command injection.
- Slash commands that require shell pipes (e.g., `env | sort`) are server-controlled and run via `/bin/sh -c` — not user input.
- **30-second timeout** per command.
- Docker's multiplexed stdout/stderr stream is properly demuxed.

### Terminal UI Features

- Robbyrussell-style prompt (green/red arrow based on last exit code)
- Command history navigation (arrow keys)
- Slash command autocomplete dropdown
- Resizable terminal height (150--700px drag handle)
- Copy-to-clipboard for commands

---

## 8. Error Handling & Retries

### Deployment Failures

If any pipeline step fails (clone, build, or run):

1. Status set to `FAILED`, `completedAt` recorded.
2. Error message stored in the `logs` column.
3. Common Docker errors **normalized** to user-friendly messages (e.g., "no such image" becomes guidance about adding a `start` script).

### Site health

Once a minute the deployment worker checks every live container site (`src/services/health`): it inspects `dropdeploy-<slug>` and, if it runs and publishes the deployment's port, sends `GET /` to `127.0.0.1:<port>` (User-Agent `Entrify-HealthCheck`, 10 s timeout, any status counts, the same meaning of "up" as the deploy readiness gate). Three failed checks in a row of the same deployment (about 3 minutes; a redeploy starts the count again) set `Project.unhealthySince` and `healthReason`, and the dashboard, the project page and Admin → Projects show **Down** (Stopped wins over Down). The owner gets one email per incident, at most one per site per day; none when 5 or more sites go down in one sweep (that is logged as a possible platform outage). The first answer, or a new deployment going live, clears it. Sites an admin stopped and static sites are not checked. A Docker error aborts the sweep without marking anything.

### Retrying Failed Builds

- Each build job gets **1 attempt**; BullMQ never retries it on its own.
- The `FAILED` Deployment row is the lasting record: it keeps the step, the redacted reason and the build log. BullMQ keeps only the newest 100 failed jobs, since its copy holds raw build output.
- The owner retries with **Retry** on the failed deployment.
- An admin opens **Projects → Failed (N)** (the System tab links to it) and uses **Redeploy**, per row or for the ticked rows. That creates a new deployment, so the failed one stays in the history. Uploads cannot be redeployed this way; the owner uploads a new version.

### Redis Unavailability

- Deployment record is still written to PostgreSQL (status: `QUEUED`).
- Job is **not** enqueued — a warning is logged.
- Can be retried when Redis recovers.

---

## 9. Authentication & Authorization

### Authentication Flow

```mermaid
flowchart LR
    subgraph Registration
        R1[Email + Password] --> R2[Zod Validate]
        R2 --> R3[bcrypt Hash]
        R3 --> R4[Store in DB]
        R4 --> R5[Sign JWT]
        R5 --> R6[Set httpOnly Cookie]
    end

    subgraph "Every Request"
        E1[Cookie sent] --> E2[Middleware extracts JWT]
        E2 --> E3[jose.verify]
        E3 -->|Valid| E4["getSession() → { userId }"]
        E3 -->|Invalid| E5[Redirect to /login]
    end
```

- **JWT-based** using `jose` (HS256 algorithm).
- The dashboard session lives in `__Host-auth-token` (httpOnly, Secure, host-only, `Path=/`, `SameSite=Lax`). Browsers refuse a `__Host-` cookie from any other host, so a tenant page on `{slug}.BASE_DOMAIN` cannot plant a session for the dashboard. In development (plain http) it is `auth-token`, host-only and not Secure.
- Private sites are gated by a second cookie, `site-view`, shared across `.BASE_DOMAIN` and holding a JWT signed with a key derived from `JWT_SECRET` (HMAC-SHA256 of `"entrify-site-view"`). It names the same user as the session and is set and cleared with it; it never passes as a session or Bearer token, and a session never passes as it. The gate re-checks it like `verifySession` (user exists, `tokenVersion`, not suspended, no pending reset) and calls `canView`. The decision, like the slug lookup, is memoised for at most `PROXY_CACHE_TTL_MS` (2 s, `src/lib/proxy-cache.ts`): every change in the web process that affects routing or access calls `clearProxyCache()` (a new one must too, with a case in `src/__tests__/proxy-cache-invalidation.test.ts`), and changes made by the worker show within the TTL. Private sites on custom domains do not get this cookie, so they always deny.
- The old parent-domain `auth-token` is no longer read, is expired on every sign-in and logout, and is stripped, with both cookies above, from requests forwarded to tenant apps; a tenant's `Set-Cookie` for any of them is dropped (each header line split the way Next splits it on the way out, and a nameless `=site-view=…` counted as `site-view`). A tenant's `Clear-Site-Data` header is stripped, since `"cookies"` would wipe the dashboard session along with every other tenant's cookies.
- Private sites, static or container, are served `Cache-Control: private, no-cache`, overriding the tenant's own caching headers. Every load revalidates through the gate, which runs before any 304, so nothing is served from a cache past it, and unchanged files are still not downloaded again.
- **Middleware** (`src/middleware.ts`) protects `/dashboard/*` routes.
- Session endpoint: `GET /api/auth/session`.
- Logout: `POST /api/auth/logout` revokes this session and clears the cookies. Every session JWT carries a random `jti` (the site-view token copies it). Logout, and leaving "view as user", put that `jti` in Redis (`revoked-session:<jti>`) until the token would expire; `verifySession` and `verifySiteSession` reject it. The user's other sessions stay signed in. Logging out while viewing as a user also revokes the admin's own session from the `admin-session` cookie. If Redis is reconnecting, or does not answer within 500 ms, the check fails open (accepts the token) and logs an error. Tokens issued before the `jti` existed can't be revoked this way and work until they expire.

### Authorization

- Every API route calls `getSession(req)` to extract `userId`.
- Services verify **ownership**: `resource.userId === session.userId`.
- Unauthorized access returns **404** (not 403) to avoid leaking resource existence.

---

## 10. API Reference

### User-facing routes

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/auth/register` | Create account |
| `POST` | `/api/auth/login` | Login (sets httpOnly cookie) |
| `POST` | `/api/auth/token` | CLI login — returns JWT in response body (no cookie) |
| `POST` | `/api/auth/logout` | Logout (revoke this session's token, clear cookies) |
| `GET` | `/api/auth/session` | Validate current session |
| `GET` | `/api/auth/github/connect` | Start GitHub OAuth flow |
| `GET` | `/api/auth/github/callback` | GitHub OAuth callback |
| `GET` | `/api/auth/gitlab/connect` | Start GitLab OAuth flow |
| `GET` | `/api/auth/gitlab/callback` | GitLab OAuth callback |
| `POST` | `/api/auth/invite/accept` | Public: set a password from an invite link (`{ token, password }`); an unknown, expired or used link answers 400 `INVALID_LINK`, and the invite page checks the link on load so it can offer a new one first |
| `POST` | `/api/auth/impersonation/exit` | End "view as user" and restore the admin's own session |
| `GET` | `/api/git-providers` | List connected providers (username + avatar) |
| `DELETE` | `/api/git-providers/:provider` | Disconnect a provider |
| `GET` | `/api/git-providers/:provider/repos` | Search repos (`?q=&page=&refresh=`) |
| `GET` | `/api/projects` | List user's projects |
| `POST` | `/api/projects` | Create project |
| `GET` | `/api/projects/:id` | Get project details |
| `PATCH` | `/api/projects/:id` | Update project |
| `DELETE` | `/api/projects/:id` | Delete project |
| `POST` | `/api/projects/:id/deploy` | Trigger deployment |
| `POST` | `/api/projects/:id/terminal` | Execute container command |
| `GET` | `/api/projects/:id/analytics` | Project traffic analytics (14-day hits, device breakdown) |
| `GET` | `/api/projects/:id/showcase` | Get showcase config |
| `POST` | `/api/projects/:id/showcase` | Create / update showcase |
| `GET` | `/api/cohorts/:cohortId` | Mentors of the batch and admins: the batch, its join link while open, and its students |
| `POST` | `/api/cohorts/:cohortId/students` | Mentors of the batch and admins: add students by email (`{ emails }`, up to 100); see 4.6 |
| `POST` | `/api/analytics/event` | Fire-and-forget platform event (signup, deploy_triggered, etc.) |
| `GET` | `/api/onboarding/tour` | Whether the dashboard tour was already offered and answered |
| `POST` | `/api/onboarding/tour` | Record how the tour ended (saves "seen"); 10/min per user |
| `GET` | `/api/onboarding/welcome` | Whether the welcome modal was already closed, and the email it greets |
| `POST` | `/api/onboarding/welcome` | Record that the welcome modal was closed (saves "seen", once) |
| `GET` | `/api/proxy/:slug/[...path]` | Reverse proxy to deployed container (records ProxyHit) |
| `GET` | `/api/health` | Health check |

### Admin-only routes (contributor role required)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/admin/users` | List all users; with `?page=`, `?pageSize=` or `?q=` (email or name) one page of them |
| `POST` | `/api/admin/users` | Invite a user; returns a one-time invite link path (7 days, single use; any password change revokes unused links) |
| `POST` | `/api/admin/users/bulk` | Invite many users, each with their own one-time link |
| `GET` | `/api/admin/users/:userId` | Get user details |
| `PATCH` | `/api/admin/users/:userId/role` | Change user role |
| `PATCH` | `/api/admin/users/:userId/reset-password` | Reset user password (`{ newPassword }`, or `{ generate: true }` to get one back once) |
| `POST` | `/api/admin/users/:userId/invite` | New one-time invite link for a user who has not chosen a password yet; earlier unused links stop working |
| `DELETE` | `/api/admin/users/:userId` | Delete user |
| `POST` | `/api/admin/users/:userId/impersonate` | View the dashboard as a non-admin user: read-only, 30 minutes, recorded as a `PlatformEvent` |
| `GET` | `/api/admin/projects` | One page of all users' projects (`?page=&pageSize=&q=`, `q` matches name, slug or owner email; `?status=failed` keeps projects whose latest deploy failed); `meta.failedCount` counts those platform-wide |
| `GET` | `/api/admin/projects/:projectId` | Get project details (any user) |
| `POST` | `/api/admin/projects/:projectId/deploy` | Force-deploy any project; refuses uploads and projects with no repository URL (400) |
| `POST` | `/api/admin/projects/redeploy-all` | Rebuild every matching repository project (`{ type?, source?, dryRun, confirm: "redeploy all", projectIds }`; a confirmed run must send the previewed `projectIds` and queues only those); skips uploads, never-deployed projects, sites an admin stopped and ones already queued or building; the worker's `BULLMQ_CONCURRENCY` caps how many build at once |
| `POST` | `/api/admin/projects/:projectId/restart` | Restart container |
| `POST` | `/api/admin/projects/:projectId/stop` | Stop container |
| `GET` | `/api/admin/projects/:projectId/container` | Container status |
| `POST` | `/api/admin/projects/:projectId/transfer` | Transfer project to another user |
| `GET` | `/api/admin/analytics` | Platform-wide analytics (users, deployments, traffic, showcase, events); `?days=7\|14\|30\|90`, default 14 |
| `GET` | `/api/admin/stats` | User and project totals for the admin overview |
| `GET` | `/api/admin/users/export` | All users as CSV (no password hashes or tokens), with their current batches; `?cohortId=` for one batch's members |
| `GET` | `/api/admin/projects/export` | All projects as CSV (no env values or secrets), with their batch; `?cohortId=` for one batch |

### View as user

An admin can open the dashboard as a non-admin user to see what they see. The session is a 30-minute JWT for the user carrying `imp` (the admin's id) and `itv` (the admin's `tokenVersion`); the admin's own token waits in the `admin-session` cookie (httpOnly, host-only, path `/api/auth`). Exit revokes the view token; logout while viewing revokes both.

- **Read-only:** `getSession` — which every authenticated API route calls — refuses anything but GET/HEAD, plus `/api/admin/*`, the GitHub/GitLab OAuth routes and repo listing even for GET. The proxy keeps the session off `/dashboard/admin`.
- **Ends early** when the admin is demoted or signed out everywhere, or the user becomes an admin (`verifySession` re-checks both users).
- **Never** for another admin or yourself.
- **Exit** restores the saved session only if it is a live admin session and the current view is still valid and belongs to that admin; otherwise the admin is signed out, the saved session is revoked, and they sign in again. A tenant site can plant or evict parent-domain cookies but not the host-only session, so the view is what vouches for the restore cookie.
- Start and exit set the `site-view` cookie with the session, so private sites are always viewed as the same user the dashboard shows.
- Start and exit are recorded as `admin.impersonate.start` / `admin.impersonate.exit` platform events.

---

## 11. SEO & Analytics

### SEO

| File | Purpose |
|------|---------|
| `src/app/sitemap.ts` | Dynamic sitemap — homepage (1.0), /explore (0.9, daily), per-slug showcase pages (0.7, weekly) |
| `src/app/robots.ts` | Allows `/` and `/explore`; disallows `/api/`, `/dashboard/`, auth routes |
| `src/app/explore/[slug]/page.tsx` | `generateMetadata()` for Open Graph tags; JSON-LD `SoftwareApplication` schema injected via `<script type="application/ld+json">` |

JSON-LD is XSS-safe: serialized with `.replace(/</g, '\\u003c')`. Metadata is fetched directly from `showcaseRepository.findBySlug()` (not the service) to avoid double-incrementing `viewCount`.

### Traffic Analytics (per project)

Every page request through `/api/proxy/:slug/[...path]` records a `ProxyHit` row. Hits are held in memory and written with one `createMany` every 5 s or per 500 hits (`src/lib/proxy-hits.ts`), so no response waits on the database. Only GET page loads count: static assets (`/_next/*`, scripts, styles, images, fonts, media), fetch/XHR calls, preflights and Next.js RSC requests do not, so the numbers are page views.

```
ProxyHit fields: projectId, path, referer, device (mobile | desktop | bot | unknown),
  status (the app's status, 502 unreachable, 504 no headers in 60 s, 499 when the visitor left first: not an error),
  durationMs (until the response headers; null with status on rows from before they were recorded)
Visit counts (project Analytics tab, admin traffic, top pages/referrers, the funnel) leave out 499, 502 and 504:
  those loads never reached the visitor as a page and are counted only by site health (`VISITS` / `visitsOnly()`
  in src/repositories/proxy-hit.repository.ts)
Device detection: UA string regex — no external library
```

The project **Analytics tab** shows:
- Total visits (all time)
- Visits this week
- 14-day daily visit bar chart
- Device breakdown as horizontal progress bars (mobile / desktop / bot / unknown)

### Platform Events

`POST /api/analytics/event` accepts fire-and-forget event pings from the frontend. Allowlisted events:

| Event | Triggered when |
|-------|---------------|
| `signup` | User completes registration |
| `deploy_triggered` | Deploy button clicked |
| `deploy_succeeded` | Worker marks deployment DEPLOYED |
| `deploy_failed` | Worker marks deployment FAILED |
| `explore_view` | Explore listing page loaded |
| `explore_click_live` | User clicks live link on a showcase |
| `publish_flow_start` | Publish tab opened |
| `publish_flow_done` | Showcase published |

Events are stored in `PlatformEvent` with optional `userId` and `meta` JSON. The endpoint always returns 200 regardless of DB result (non-blocking).

### Admin Analytics Dashboard

`/dashboard/admin/analytics` is a contributor-only page showing platform-wide metrics sourced from `GET /api/admin/analytics`. A range picker (7 / 14 / 30 / 90 days, whitelisted server-side) sets the window for the per-day charts and the range-only stats; totals stay all-time. The user, project, deploy and traffic cards also show the change from the range before (traffic only while that range is inside the proxy-hit retention).

| Section | Metrics |
|---------|---------|
| **Users** | Total users, new this week, 14-day signups chart |
| **Projects** | Total projects, new this week, framework distribution, 14-day new-projects chart |
| **Deployments** | Total, succeeded, failed, success rate, deploys this week, per-day frequency chart (total / success / failed), build time p50/p95 (successful builds, rollbacks and uploads excluded), failed deploys grouped by `buildStep`, the last 10 failed deploys in the range with step and `failureReason` (click opens the project drawer), build success rate per project type in the range |
| **Traffic** | Total proxy hits, hits this week, per-day hits chart, device breakdown, top 10 projects by hits in the range, top 10 referrer hosts (a site's own subdomain and custom domains left out; no referrer shows as Direct), top 10 site + path pairs, and today's bytes per site against the daily cap (read from the Redis `bw:` counters; hidden while `SITE_BANDWIDTH_GB_PER_DAY=0`) |
| **Site health** | Of the range's page loads with a recorded status: the share that got a 5xx (including 502/504 when the app could not be reached) and the p95 wait for response headers, overall and for the 10 worst sites (most errors, then slowest); plus how many projects the worker's health sweep marks down now (`unhealthySince`) and the 20 down longest |
| **Showcase** | Total showcases, published count, total views, top 5 by view count |
| **Activation** | Of the users who signed up in the range: how many created a project, had a deploy go live, and got a visit to a site; plus how many owners deployed in the range. Read from the tables, not `PlatformEvent` |

---

## 12. Running Locally

### Prerequisites

- Node.js 18+
- PostgreSQL
- Redis
- Docker daemon running

### Setup

```bash
# Install dependencies
npm install

# Configure environment
cp .env.example .env
# Edit .env with your database URL, Redis host, JWT secret, etc.

# Set up the database
npm run db:push        # Apply schema
npm run db:generate    # Generate Prisma client

# Start the app (two terminals)
npm run dev            # Terminal 1: Next.js dev server
npm run worker         # Terminal 2: BullMQ deployment worker
```

### Environment Variables

| Variable | Example | Purpose |
|----------|---------|---------|
| `DATABASE_URL` | `postgresql://user:pass@localhost:5432/dropdeploy` | PostgreSQL connection |
| `JWT_SECRET` | 32+ character string | JWT signing key |
| `REDIS_HOST` | `localhost` | Redis host for BullMQ |
| `REDIS_PORT` | `6379` | Redis port |
| `BASE_DOMAIN` | `domain.in` | Subdomain base for deployed apps |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Docker daemon socket |
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3000` | Frontend URL |
| `PROJECTS_DIR` | `~/.dropdeploy/projects` | Cloned repo storage (default) |
| `DOCKER_DATA_DIR` | `~/.dropdeploy/docker` | Docker data storage (default) |
| `STATIC_SERVE_DIR` | `~/.dropdeploy/static-sites` | Extracted static site files served by the in-app proxy (default) |
| `APP_URL` | `https://yourdomain.com` | Base URL for OAuth callback URIs |
| `GITHUB_CLIENT_ID` | `Ov23li...` | GitHub OAuth App client ID (optional) |
| `GITHUB_CLIENT_SECRET` | `...` | GitHub OAuth App client secret (optional) |
| `GITLAB_CLIENT_ID` | `...` | GitLab OAuth Application ID (optional) |
| `GITLAB_CLIENT_SECRET` | `...` | GitLab OAuth Application secret (optional) |
| `SES_REGION` | `ap-south-1` | AWS region of the Amazon SES account that emails invite and password-reset links from `noreply@entrify.site`; credentials come from the server's IAM role (optional) |

> GitHub/GitLab OAuth variables are optional — private repo support is disabled if they are absent.

> Email is optional too: without `SES_REGION` and `NEXT_PUBLIC_APP_URL` (links in emails are built from it, so set it to the public URL) nothing is emailed, "Forgot password?" answers that reset by email is not available, and admins copy invite and reset links by hand. Emails come from `noreply@entrify.site` through the SES API. No keys are stored: the AWS SDK uses the EC2 instance's IAM role, which needs `ses:SendEmail`, and `entrify.site` must be a verified identity in that region. A new SES account is in the sandbox and can only email verified addresses, so request production access before going live. Admin → Email shows the SES account read live (production access, reputation, its rolling 24-hour quota; the IAM role also needs `ses:GetAccount`), what Entrify sent today and this month (UTC), recent failures and a test-email button. It also sets Entrify's own quotas: emails a day (1,000 by default), a month (20,000) and forgot-password emails a day (200; also at most 5 a day to one address). Once one is reached nothing more is emailed until the next UTC day or month. Every send attempt is stored in `email_logs` for 90 days, so after deploying this run `npm run db:push`.

---

## 13. CLI (entrify-deploy)

`entrify-deploy` is a standalone npm package in `plugin/` that exposes an `entrify` binary (and the older `dropdeploy` name).

```bash
npm install -g entrify-deploy
```

Commands: `deploy [--create]`, `status`, `logs [--follow]`, `env list|set|push|unset`, `rollback`, `cancel`, `projects`, `auth login|status|logout`. With `--json` every command prints one JSON object, and exit codes are 0 ok, 1 failed, 2 needs input, 3 not logged in. That is the contract the Claude Code skill relies on.

The Claude Code plugin lives beside the CLI. `plugin/.claude-plugin/marketplace.json` lists it, and `plugin/plugins/entrify/skills/deploy/SKILL.md` is the skill. Users install it with `/plugin install entrify --marketplace kpndevrootentri/entrify-cli`.

### Authentication flow

```mermaid
sequenceDiagram
    participant CLI as dropdeploy CLI
    participant API as POST /api/auth/token
    participant FS as ~/.dropdeploy/credentials.json

    CLI->>CLI: Prompt email + password (hidden input)
    CLI->>API: { email, password }
    API->>API: authService.login() — same as /api/auth/login
    API-->>CLI: { token, userId, email }
    CLI->>FS: Write credentials atomically
    CLI-->>User: ✓ Logged in as user@example.com
```

`/api/auth/token` is identical to `/api/auth/login` except it returns the JWT in the response body instead of setting a cookie — so the CLI can store and reuse it as a Bearer token.

### Deploy flow

1. Read `~/.dropdeploy/credentials.json` (or `DROPDEPLOY_TOKEN` env var in CI)
2. Run `getGitInfo(dir)` — extracts remote URL, branch, dirty state via `git` CLI
3. Run `validateLocal(dir, gitInfo)` — warns on uncommitted changes, no remote, etc.
4. Call `api.detectType(remoteUrl, branch)` — server-side framework detection
5. Call `api.listProjects()` and auto-match by git remote URL; prompt if ambiguous
6. Call `api.triggerDeploy(projectId)` → `POST /api/projects/:id/deploy`
7. Stream SSE logs from `GET /api/projects/:id/deployments/:deploymentId/logs`
8. Poll `api.getDeploymentStatus()` with exponential backoff until DEPLOYED / FAILED
9. Print live URL on success; print last 20 log lines + probable cause on failure

### Commands

| Command | Description |
|---------|-------------|
| `dropdeploy auth login [--email]` | Interactive login; stores credentials locally |
| `dropdeploy auth status` | Show current login |
| `dropdeploy auth logout` | Clear stored credentials |
| `dropdeploy deploy [--project-id] [--dir]` | Trigger deploy with live log stream |
| `dropdeploy projects` | List all projects with status and live URL |
| `dropdeploy help` | Command reference |
| `dropdeploy --version` | Print installed version |

### CI / automation

Skip interactive login by setting environment variables:

```bash
export DROPDEPLOY_TOKEN=your-jwt-token
export DROPDEPLOY_URL=https://entrify.site

dropdeploy deploy --project-id my-app
```

### Error diagnosis

On failure the CLI scans the last 40 lines of the build log against a set of patterns (missing module, blocked package, TypeScript error, npm error, etc.) and prints a **probable cause** and **suggested fix**.

---

## 14. In-App Documentation

`src/app/docs/` provides user-facing documentation accessible from the dashboard nav. It is rendered with a sidebar layout (`docs/layout.tsx`) and covers:

| Page | Content |
|------|---------|
| `getting-started` | Project creation, first deployment |
| `git-setup` | Connecting GitHub / GitLab, private repos |
| `local-dev` | Running builds locally, environment setup |
| `frameworks/[slug]` | Per-framework guides (Next.js, React, Vue, Svelte, Django, FastAPI, Flask, Node.js, Static) |
| `claude-code` | Using the Claude Code `/deploy` command |

The Claude Code `/deploy` skill is also served as a raw Markdown file at `public/deploy.md`, for people who save it to `~/.claude/commands/` instead of installing the plugin. It must stay identical to the plugin's `SKILL.md`; `deploy-skill-sync.test.ts` fails when they differ.

---

## 15. Tech Stack

| Layer | Technology |
|-------|------------|
| Frontend | Next.js 16 (App Router), React 18, Tailwind CSS, shadcn/ui |
| Backend | Next.js API Routes, Prisma ORM |
| Auth | bcryptjs, jose (JWT HS256) |
| Queue | BullMQ + Redis |
| Containers | dockerode, Nginx reverse proxy |
| Database | PostgreSQL |
| Git | simple-git |
| Validation | Zod, TypeScript strict mode |
| CLI | Node.js ESM, entrify-deploy (npm) |
