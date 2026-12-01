# Improvement Roadmap

> Actionable improvements organized by priority. Each item includes context on why it matters.
>
> Last checked against the code and the production host on 2026-11-27 (main `a653c24`). Newly found work is under [2026-11 review](#2026-11-review).

---

## Priority Overview

```mermaid
graph TD
    subgraph Critical["Critical — System Reliability"]
        C2[Worker Resilience]
        C4[Auth Hardening]
    end

    subgraph High["High — Core Features"]
        H1[Deployment Rollback]
        H2[Environment Variables]
        H3[Rate Limiting]
        H4[Concurrency Control]
        H5[Health Monitoring]
    end

    subgraph Medium["Medium — Platform Growth"]
        M1[Auto-Detection]
        M2[Build Performance]
        M3[Custom Domains]
        M4[Nginx Dynamic Routing]
    end

    C2 -.->|enables| H4
    M4 -.->|enables| M3

    style Critical fill:#fee2e2
    style High fill:#fef3c7
    style Medium fill:#e0f2fe
```

---

## Critical

### Worker Resilience

- [x] Add dead-letter queue UI for manually retrying permanently failed jobs (owners already have a Retry button on FAILED deployments; admins have no view of failed BullMQ jobs) — done as Admin → Projects → Failed (N) with Redeploy; BullMQ keeps the newest 100 failed jobs

> If the worker crashes mid-build, deployments stay in `BUILDING` forever.

### Auth Hardening

- [ ] Implement refresh token rotation (short-lived access + long-lived refresh)
- [x] Revoke the session on logout. `tokenVersion` revocation exists, but logout only clears the cookies, so a stolen JWT works until it expires. (Each session JWT now has a `jti`; logout and leaving "view as user" put it on a Redis denylist until the token would expire. Other sessions stay signed in.)
- [x] `httpOnly` and `secure` set consistently. The dashboard session is a host-only `__Host-auth-token` (#50). SameSite stays `Lax` on purpose, so links from email arrive signed in.
- [x] Tenant sites can't read, plant or clear the dashboard session (#50). Private sites use a separately keyed `site-view` cookie.

### Documentation

---

## High

### Deployment Rollback

- [x] Track `previousDeploymentId` on each deployment (as `rollbackOfId`, plus `imageTag` for the image each deployment ran)
- [x] Add `POST /api/projects/:id/rollback/:deploymentId` endpoint (at `POST /api/projects/:id/deployments/:deploymentId/rollback`)
- [x] Keep previous container available (tagged with version) until rollback window expires (images tagged `d-<deploymentId>`, last 3 kept)
- [x] Add rollback button in project detail UI

### WordPress Hosting

- [x] Relay app redirects (with their cookies) instead of following them in the proxy; move `127.0.0.1` locations onto the visitor's host
- [x] Raise the tenant request body limit to 64 MB (`experimental.proxyClientMaxBodySize`)
- [x] `WORDPRESS` project type: detection (`wp-content/`), UI, docs
- [x] Image: pinned WordPress core + repo `wp-content`, SQLite on the `/data` volume, Apache as `www-data` on 8080, 256 MB cap
- [x] New WordPress projects start private so nobody else can claim the install wizard
- [x] Consistent SQLite snapshot in `scripts/backup.sh`
- [ ] Sleep idle containers and wake them on the next request (all project types)
- [ ] Opt-in shared MariaDB for plugins that need MySQL

## AI

- [ ] Implement an AI code review with project code
- [ ] Implement an AI security check with project code (today only the blocked-package scanner in `package-scanner.ts` runs)

### Environment Variables

- [x] Support `.env` file upload or paste (the panel adds one variable at a time). The panel imports a pasted or picked .env file with a preview, saved in one transaction by `POST /api/projects/:id/env-vars/bulk`. A project holds at most 500 variables

### Rate Limiting & Resource Quotas

- [x] Per-user deployment rate limit (e.g., 10/hour). `src/lib/rate-limit.ts` exists, but `/deploy` doesn't use it. Done: deploy, retry and git rollback share 20/hour/user (admins exempt); GitHub pushes 30/hour/project and 60/hour/owner across all their projects (admins exempt). In-memory per process.
- [x] Limit 1 active deployment per project (queue subsequent triggers)
- [ ] Per-user container limit (e.g., 5 running containers). Today it's only capped indirectly by `projectQuota`, at one container per project.
- [x] Auto-cleanup of deployments older than 30 days. Old images are pruned, but deployment rows and logs are never deleted. Done: build logs older than 30 days are cleared; rows are kept. The worker clears them at startup and daily, measured from when the deployment finished, and always keeps the live deployment, rollback targets and each project's newest 10.

### Deployment Concurrency Control

- [x] Cancel queued deployment UI

### Container Health Monitoring

- [x] Add health check to generated Dockerfiles (replaced by a host probe from the build worker)
- [x] Poll container health status and expose in UI (only the admin drawer shows container state) (a Down badge on the dashboard, project page and Admin → Projects)
- [x] Alert user when container is unhealthy or stopped (one email per incident, at most one per site per day)

---

## Medium

### Build Performance

- [x] Enable Docker BuildKit (`DOCKER_BUILDKIT=1`) for layer caching. Ships off by default: `BUILDKIT_PROJECTS` turns it on per project (see docs/deployment.md).
- [x] Cache `node_modules` and `pip` packages across builds via Docker volumes. BuildKit cache mounts per project (npm and pip downloads), off by default behind `BUILDKIT_PROJECTS`.
- [ ] Support custom Dockerfile (user-provided in repo root). Today the generated Dockerfile overwrites the repo's own. A tenant Dockerfile must be refused if it uses `--mount` or a `# syntax` line: cache mounts are keyed by project ids, which are not secret.

### Custom Domains

- [x] Add `CustomDomain` model with DNS validation state
- [x] Verification endpoint (TXT record, not CNAME)
- [x] Auto-provision SSL (Caddy `on_demand_tls` instead of certbot)
- [x] Generate Nginx config per custom domain (no longer needed: Caddy replaced Nginx)
- [x] Domain management UI with status indicators

### Database Resilience

- [x] Connection pooling (PgBouncer or Prisma pool settings): bounded Prisma pool per process, `DB_CONNECTION_LIMIT` / `DB_POOL_TIMEOUT_SECONDS` (see docs/deployment.md, Step 9)
- [x] Query timeout configuration: Postgres `statement_timeout` on every app connection, `DB_STATEMENT_TIMEOUT_MS`
- [x] Automated daily backups (`scripts/backup.sh` + cron, see docs/deployment.md). Check that the cron runs on the production host: see [2026-11 review](#2026-11-review).

### Deployment History UI

- [x] Paginated deployment history per project
- [x] Diff view between deployments. Done as a "Compare" link: each Git deployment in the history opens the GitHub or GitLab compare page against the previous successful deployment.

---

## Low

### Testing

- [x] Unit tests for services (auth, deployment, docker, git). Docker: `docker-service` (container hardening, ports and limits, port retry, tenant network, build options and errors, readiness, promotion, static extraction, image cleanup), `dockerfile-templates`, `nextjs-config-patcher`, `docker-terminal`. Git: `git-service` (real git on local repos: shallow clone, redeploy reset and clean, branch switch, re-clone on a new origin, filtered env, credentials as a header), `git-provider-service` (encrypted tokens, GitLab refresh).
- [ ] Integration tests for API routes (partial)
- [ ] E2E test for full deploy flow (create → deploy → verify URL)
- [x] CI pipeline (GitHub Actions) with test + type-check (`.github/workflows/ci.yml`: type-check, lint and tests, plus the CLI package's typecheck and tests, on every PR and push to main)
- [x] Test coverage tracking (CI uploads the jest coverage report and shows totals in the job summary; baseline 31% of lines, no threshold yet)

### Team & Collaboration

- [ ] `Team` model with member roles (admin, developer, viewer)
- [ ] Project sharing with role-based permissions (partial: `ProjectAccess` grants viewing private sites only)
- [ ] Deployment approval workflow for production projects
- [ ] Activity feed showing team actions (partial: admin audit page only)

### Developer Experience

- [x] `docker-compose.yml` for local dev (PostgreSQL + Redis) (PostgreSQL 17 + Redis 7 on 127.0.0.1:54329/63799)
- [x] Pre-commit hooks (lint + type-check) (opt-in: `npm run hooks:install`)
- [x] `.devcontainer.json` for VS Code dev containers (`.devcontainer/devcontainer.json`, Node 24 + the compose services)

### API & Integrations

- [x] Webhook notifications for deployment events (per project, Settings > Notifications; signed, retried, sent by the worker)
- [x] GitHub webhook for auto-deploy on push
- [x] GitLab auto-deploy on push. Done with a webhook the student adds in GitLab by hand: Settings shows the URL and a one-time secret.
- [x] Slack/Discord notification integration (formatted by the webhook URL's host)

### UI Polish

- [x] Onboarding wizard for first-time users
- [ ] Mobile responsiveness improvements
- [x] Global error boundary with retry

### Performance

- [ ] Redis caching for project list and detail queries
- [ ] HTTP cache headers (ETag, Cache-Control) on API responses (only static tenant files have them)
- [ ] Pagination on all list endpoints (`/api/projects` is not paginated)
- [x] Lazy-load deployment history and build logs

- [x] Show quota availability for users
- [ ] Monitoring architecture with Grafana etc. (today only the admin System page)
- [x] Plan the feature: drag and drop a project folder, zip file or single HTML file to deploy instantly

---

## 2026-11 review

Found on 2026-11-26 by checking `main` and the production host.

### Security: host settings (no code change)

- [ ] Review the production host against `scripts/harden-host.sh`, `scripts/split-web-user.sh` and `docs/deployment.md`, then redeploy all projects (`scripts/redeploy-all.ts`) so every container runs with the current limits. The details are tracked privately, not in this public repo.
- [x] Make tenant sites work under `next start -H 127.0.0.1` (`npm start` passes that flag). Every tenant host answered 404 because the rewrite lost the Host header, and behind the TLS edge (`X-Forwarded-Proto: https`) Next's replay of the rewrite would have failed with 500.
- [ ] Bind the production Next process to 127.0.0.1 (ops step, now that the item above has landed).

### Reliability and operations

- [ ] Check that the daily backup cron runs on the production host, and keep a copy off the server
- [x] Retire `en3.wtf`: remove `sites/legacy-domain.caddy` and the CLI fallback in `plugin/src/auth.ts`. Done 2026-12-01: the edge no longer answers for `en3.wtf`, its certificate is deleted, and the CLI no longer remaps saved `app.en3.wtf` logins.
- [ ] Remove unused Docker images (about 10 GB reclaimable)
- [ ] Mount the static-sites folder into the Caddy container and enable the static hand-off (see docs/deployment.md)
- [ ] Roll out BuildKit on production: canary projects, then all (see docs/deployment.md)

### Email

- [ ] Request SES production access. In the sandbox only `@entrify.site`/`@entri.me` recipients get mail, at 1 per second. Until then, slow bulk invites (`SEND_GAP_MS` is 100 ms).

### Dependencies

- [x] Upgrade `next` to 16.4.6 and `zod` to 4.6.7 for the security advisories (#49)
- [x] Static tenant files lost `Content-Length` on Next 16.4.5+. Serve static sites from Caddy `file_server` if file sizes matter. (The app still picks and gates the file, then Caddy sends it with `Content-Length`, Range and 304s. Compressed HTML/CSS/JS over a few KB still stream without a length. Inert until the ops step under Reliability and operations.)

### Deploys and running sites

- [x] Run Django on gunicorn instead of `manage.py runserver` (Flask already uses gunicorn). Static files are collected at build and again at every container start, and served by WhiteNoise; a project whose manage.py doesn't name a settings module importable from the repo root, or changes sys.path, keeps runserver.
- [x] Flask: install `'gunicorn>=21'` like the Django template. A requirements.txt pinning gunicorn 20.x satisfies the current `gunicorn` extra, and 20.x crashes on python:3.13-slim (no `pkg_resources`).
- [x] Show students and mentors why a build failed (`buildStep`, or a short reason field). The step it stopped at plus a capped, env-redacted `failureReason`, on the project page, the mentor batch page and admin Projects.
- [x] Make redeploy-all skip sites an admin stopped. `stoppedAt` now exists; see the `ponytail:` comment in `redeploy-plan.ts`. (Done: the preview lists them as "Stopped by an admin; restart it first".)
- [ ] WebSocket support through the proxy (it strips `Upgrade`)

### Students and batches

- [x] Filter `/explore` by batch, and add a batch column to the CSV exports (admins see every batch, mentors their own; `?cohortId=` on both exports)
- [x] Move a project between batches (admin batch page → Move to batch…; owner must be a current student there)

---

## Quick Wins

High impact, achievable in a single session:

| # | Item | What to do |
|---|------|-----------|
| 1 | ~~**Docker BuildKit**~~ (done, off by default) | Set `BUILDKIT_PROJECTS` for the worker; see docs/deployment.md |
| 2 | ~~**Django on gunicorn**~~ (done) | Copy the Flask template's gunicorn setup into the Django template |
| 3 | **Skip stopped sites in redeploy-all** | Add `stoppedAt` to `RedeployCandidate` and skip it in `redeploy-plan.ts` |
| 4 | **Backup cron** | Check the daily cron for `scripts/backup.sh` on the production host |
