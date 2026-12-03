# Production Deployment Guide (VPS)

> Step-by-step guide to deploy DropDeploy on a fresh Ubuntu/Debian VPS.
> For infrastructure sizing, see [estimate.md](./estimate.md).

---

## Prerequisites

| Requirement | Version | Notes |
|---|---|---|
| Ubuntu/Debian VPS | 22.04 LTS recommended | See [estimate.md](./estimate.md) for sizing |
| Node.js | 22.x | Via NodeSource |
| Docker Engine | 26+ | Not Docker Desktop |
| PostgreSQL | 15+ | Can be managed or self-hosted |
| Redis | 7+ | Can be managed or self-hosted |
| Nginx | Latest stable | Reverse proxy + subdomain routing |
| Domain | Any | Wildcard DNS required: `*.yourdomain.com` |

---

## Step 1 — Initial Server Setup

```bash
# Update packages
sudo apt update && sudo apt upgrade -y

# Create a non-root deploy user
sudo adduser deploy
sudo usermod -aG sudo deploy
sudo usermod -aG docker deploy   # added after Docker install below

# Switch to deploy user for the rest of this guide
su - deploy
```

---

## Step 2 — Install Node.js 22

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

# Verify
node -v   # v22.x.x
npm -v
```

---

## Step 3 — Install Docker Engine

```bash
# Install dependencies
sudo apt install -y ca-certificates curl gnupg

# Add Docker's official GPG key
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | \
  sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg

# Add Docker repo
echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] \
  https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

# Install Docker Engine
sudo apt update
sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin

# Add deploy user to docker group (no sudo needed for docker commands)
sudo usermod -aG docker deploy
newgrp docker

# Verify
docker --version
docker run --rm hello-world
```

---

## Step 4 — Install PostgreSQL

```bash
sudo apt install -y postgresql postgresql-contrib

# Start and enable on boot
sudo systemctl enable --now postgresql

# Create database and user
sudo -u postgres psql <<'EOF'
CREATE USER dropdeploy WITH PASSWORD 'your_strong_password_here';
CREATE DATABASE dropdeploy OWNER dropdeploy;
GRANT ALL PRIVILEGES ON DATABASE dropdeploy TO dropdeploy;
EOF
```

Test the connection:
```bash
psql postgresql://dropdeploy:your_strong_password_here@localhost:5432/dropdeploy -c "\l"
```

---

## Step 5 — Install Redis

```bash
sudo apt install -y redis-server

# Bind to localhost only (security)
sudo sed -i 's/^bind .*/bind 127.0.0.1/' /etc/redis/redis.conf

# Require a password, and put the same value in .env as REDIS_PASSWORD
REDIS_PASSWORD=$(openssl rand -hex 32)
echo "requirepass $REDIS_PASSWORD" | sudo tee -a /etc/redis/redis.conf >/dev/null
echo "REDIS_PASSWORD=$REDIS_PASSWORD"   # copy into .env

# Enable and start
sudo systemctl enable --now redis-server

# Verify
redis-cli -a "$REDIS_PASSWORD" --no-auth-warning ping   # PONG
```

---

## Step 6 — Install Nginx

```bash
sudo apt install -y nginx
sudo systemctl enable --now nginx
```

---

## Step 7 — DNS Configuration

In your domain registrar / DNS provider, add:

| Type | Name | Value |
|---|---|---|
| `A` | `@` | `<your-vps-ip>` |
| `A` | `*` | `<your-vps-ip>` |
| `CNAME` | `www` | `@` |

The wildcard `*` record is required for subdomain routing (`myapp.yourdomain.com`).

> Wait for DNS propagation (up to 24 hours) before setting up SSL.

---

## Step 8 — Clone and Configure the App

```bash
# Clone the repository
git clone https://github.com/your-username/dropDeploy.git /home/ubuntu/dropdeploy
cd /home/ubuntu/dropdeploy

# Install dependencies (production only)
npm ci --omit=dev

# Copy and edit the environment file
cp .env.example .env
nano .env
```

Fill in `.env`:

```env
# Database
DATABASE_URL="postgresql://dropdeploy:your_strong_password_here@localhost:5432/dropdeploy"

# Redis
REDIS_HOST="127.0.0.1"
REDIS_PORT="6379"
REDIS_PASSWORD="<the requirepass value from Step 5>"

# Auth — generate with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
JWT_SECRET="<64-char-hex-string>"
JWT_EXPIRES_IN="7d"

# Encryption — generate with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
ENV_ENCRYPTION_KEY="<64-char-hex-string>"

# Docker
DOCKER_SOCKET="/var/run/docker.sock"

# Storage — use absolute paths in production
PROJECTS_DIR="/home/ubuntu/.dropdeploy/projects"
DOCKER_DATA_DIR="/home/ubuntu/.dropdeploy/docker"
STATIC_SERVE_DIR="/home/ubuntu/.dropdeploy/static-sites"
UPLOADS_DIR="/home/ubuntu/.dropdeploy/uploads"

# App URL — use your actual domain
NEXT_PUBLIC_APP_URL="https://app.yourdomain.com"

# Deployment
BASE_DOMAIN="yourdomain.com"
NGINX_CONFIG_PATH="/etc/nginx/sites-enabled"

# Worker tuning (optional — defaults shown). Keep comments on their own line:
# systemd's EnvironmentFile (the Step 13 web unit) keeps a trailing "# ..." in the value.
# Max simultaneous builds (1–20); each may use BUILD_CPUS and BUILD_MEMORY_MB
BULLMQ_CONCURRENCY="2"
# Per-job timeout in ms (default: 15 min)
BULLMQ_JOB_TIMEOUT_MS="900000"
# Email the admins (at most once a day) when the disk under STATIC_SERVE_DIR, the
# app or Docker's data directory has this percent of its space or inodes used (1–100).
# The worker checks every 10 minutes; restart dropdeploy-worker after a change.
DISK_ALERT_PERCENT="85"

# Database pool and query limits (optional — defaults shown, see Step 9)
# Pooled connections per process
DB_CONNECTION_LIMIT="10"
# Wait for a free connection, then fail (0 = wait forever)
DB_POOL_TIMEOUT_SECONDS="10"
# Postgres cancels any longer statement (0 = no limit)
DB_STATEMENT_TIMEOUT_MS="30000"

# Daily bandwidth per tenant site, in whole GB per UTC day (optional — default shown).
# A site over it answers 429 until midnight UTC (0 = no cap)
SITE_BANDWIDTH_GB_PER_DAY="5"

# Admin / contributor account (used by seed script)
# Set these to auto-provision the first CONTRIBUTOR account on startup
CONTRIBUTOR_EMAIL="admin@yourdomain.com"
CONTRIBUTOR_PASSWORD="<strong-password>"

# Security — comma-separated list of additional blocked packages (npm/pip)
# Merged with the built-in blocklist and the admin Packages page; this wins
# BLOCKED_PACKAGES="my-bad-pkg,another-evil-lib"

# Logging level: error | warn | info | http | verbose | debug | silly
LOG_LEVEL="info"
```

Create storage directories:

```bash
mkdir -p /home/ubuntu/.dropdeploy/projects
mkdir -p /home/ubuntu/.dropdeploy/docker
mkdir -p /home/ubuntu/.dropdeploy/static-sites
```

---

## Step 8b — Seed the Contributor (Admin) Account

The seed script creates the initial CONTRIBUTOR (admin) account. Run it once after the database is set up. If `CONTRIBUTOR_EMAIL` / `CONTRIBUTOR_PASSWORD` are set in `.env`, those values are used; otherwise pass them inline:

```bash
cd /home/ubuntu/dropdeploy

# Option A — use values from .env
npm run db:seed

# Option B — pass inline
CONTRIBUTOR_EMAIL="admin@yourdomain.com" \
CONTRIBUTOR_PASSWORD="<strong-password>" \
npx tsx scripts/seed-contributor.ts
```

> The account is created with `mustResetPassword: true`, so the admin must set a new password on first login. If the account already exists, the script is a no-op.

---

## Step 9 — Database Setup

```bash
cd /home/ubuntu/dropdeploy

# Generate Prisma client
npm run db:generate

# Push schema to database (creates all tables)
npm run db:push
```

Verify tables were created:
```bash
psql postgresql://dropdeploy:your_strong_password_here@localhost:5432/dropdeploy \
  -c "\dt"
```

### Connection pool and statement timeout

The web app (`dropdeploy-app` in PM2, or `dropdeploy-web` under systemd after the Step 13 split) and each worker (`dropdeploy-worker`, `dropdeploy-domains`) open their own Prisma connection pool. `src/lib/prisma.ts` adds three parameters to `DATABASE_URL`, each only when the URL doesn't set it already:

| Variable | URL parameter | Default | Why |
|---|---|---|---|
| `DB_CONNECTION_LIMIT` | `connection_limit` | 10 | Prisma's own default is 2 × CPUs + 1, so it grows with the host. 10 per process is far more than the app needs at once (its queries take milliseconds), and three processes stay at 30 of Postgres's default `max_connections` of 100, leaving room for `psql`, backups and `prisma db push`. |
| `DB_POOL_TIMEOUT_SECONDS` | `pool_timeout` | 10 | Prisma's default, made explicit: with every connection busy, a query waits up to 10 s for one, then fails (P2024) rather than piling up behind a stuck pool. |
| `DB_STATEMENT_TIMEOUT_MS` | `options=-c statement_timeout=…` | 30000 | Postgres cancels a statement after 30 s, so a runaway query can't hold a pooled connection forever. The limit is per statement, not per request: an admin page or export that runs many queries is never cut off as a whole. The heaviest single statements are admin analytics over `proxy_hits` and the proxy-hit prune (daily in the worker and from admin Maintenance, deleting 5,000 rows per statement); both have plenty of room at 30 s. A cancelled query fails with `canceling statement due to statement timeout` (SQLSTATE 57014), and a cancelled write is rolled back. |

If a prune of a large backlog is ever cancelled, prune with a longer retention first.

Only the app's client adds these. `prisma db push` and `prisma migrate` connect with `DATABASE_URL` as written, so as long as `DATABASE_URL` itself has no `statement_timeout`, schema changes are not cut off. Keep the timeout in `DB_STATEMENT_TIMEOUT_MS` where you can. Two cases put it in the URL: `DATABASE_URL` already has an `options` parameter (the builder then adds no timeout, so you'd write `-c statement_timeout=30000` into `options` yourself), or you set one there to override the env var. Either way the Prisma CLI applies that timeout too, and a long index build in `db push` is cancelled with SQLSTATE 57014. Run schema changes with the timeout off for that one command, using the same URL with `-c statement_timeout=0` in `options` (environment variables take precedence over `.env`):

```bash
DATABASE_URL='postgresql://…?schema=public&options=-c%20statement_timeout%3D0' npm run db:push
```

After changing any of these, restart the web app (`sudo systemctl restart dropdeploy-web` after the split, `pm2 restart dropdeploy-app` before it) and both workers (`pm2 restart dropdeploy-worker dropdeploy-domains`).

---

## Step 10 — Build the Next.js App

```bash
cd /home/ubuntu/dropdeploy
npm run build
```

> **Known issue:** Build may fail with Turbopack + ssh2/dockerode ESM incompatibility.
> If it does, the app still runs fine via `npm start` — this is a pre-existing dev toolchain issue, not a runtime problem.

---

## Step 11 — Configure Nginx

### 11a — Main app (dashboard)

Create `/etc/nginx/sites-available/dropdeploy-app`:

```nginx
server {
    listen 80;
    server_name app.yourdomain.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```

### 11b — Wildcard subdomain proxy (deployed projects)

Create `/etc/nginx/sites-available/dropdeploy-projects`:

```nginx
# Map subdomain to container port — populated dynamically by DropDeploy
# Each deployed project gets an entry added here by the deployment service.

server {
    listen 80;
    server_name ~^(?<subdomain>.+)\.yourdomain\.com$;

    # This config is a catch-all; per-project port routing is done by
    # the deployment service writing individual server blocks below.
    return 404;
}
```

> **Note:** The current version requires manual Nginx config updates after each deployment.
> Production has since moved the edge to Caddy: see [nginx-to-caddy-cutover.md](./nginx-to-caddy-cutover.md).

### Per-project routing (add after each successful deployment)

Each time a project deploys, add a server block to `/etc/nginx/sites-enabled/`:

```nginx
# /etc/nginx/sites-enabled/dropdeploy-my-next-app
server {
    listen 80;
    server_name my-next-app.domain.in;

    location / {
        proxy_pass http://127.0.0.1:8739;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```

Then reload Nginx: `sudo nginx -s reload`

### Enable sites and test

```bash
sudo ln -s /etc/nginx/sites-available/dropdeploy-app \
           /etc/nginx/sites-enabled/dropdeploy-app

# Remove default site if present
sudo rm -f /etc/nginx/sites-enabled/default

sudo nginx -t        # Test config
sudo nginx -s reload
```

---

## Step 12 — SSL with Let's Encrypt

```bash
sudo apt install -y certbot python3-certbot-nginx

# Issue cert for the main app domain + wildcard subdomains
# Wildcard requires DNS challenge (not HTTP challenge)
sudo certbot certonly \
  --manual \
  --preferred-challenges dns \
  -d "yourdomain.com" \
  -d "*.yourdomain.com"

# Follow the prompts — add the TXT record to your DNS, then press Enter.
# Cert files will be at /etc/letsencrypt/live/yourdomain.com/

# Auto-renewal
sudo systemctl enable --now certbot.timer
```

After cert is issued, update your Nginx server blocks to use SSL:

```nginx
server {
    listen 443 ssl;
    server_name app.yourdomain.com;

    ssl_certificate     /etc/letsencrypt/live/yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/yourdomain.com/privkey.pem;

    # ... rest of location block same as above
}

# HTTP → HTTPS redirect
server {
    listen 80;
    server_name app.yourdomain.com;
    return 301 https://$host$request_uri;
}
```

---

## Step 13 — Process Management with PM2

PM2 keeps the Next.js app and the background workers running, restarts them on crash, and starts them on reboot.

```bash
# Install PM2 globally
npm install -g pm2
```

The repo's `ecosystem.config.js` defines the three processes: `dropdeploy-app` (`next start -H 127.0.0.1`, so the app listens on loopback only), `dropdeploy-worker` and `dropdeploy-domains` (both run with `tsx`). Each reads `.env` from the app directory itself, so the file holds no secrets. Logs go to `~/logs/<name>.log` and `~/logs/<name>-error.log` (`app`, `worker`, `domains`). Start them from that file rather than by hand, so a restart or reboot always brings the app back on 127.0.0.1.

Upgrading from an older version of this guide: a hand-made `ecosystem.config.js` in the checkout makes `git pull` refuse. Move it aside first (`mv ecosystem.config.js ~/ecosystem.config.js.old`), pull, `pm2 delete` the three processes, then start them from the repo's file as below.

```bash
cd /home/ubuntu/dropdeploy
mkdir -p ~/logs

# Start every process in the file
pm2 start ecosystem.config.js

# Save process list for reboot persistence
pm2 save

# Generate and install startup script
pm2 startup
# Run the command it outputs (starts with sudo env PATH=...)

# Verify they are all running
pm2 status
pm2 logs --lines 50
```

### Run the web app without Docker access

`dropdeploy-app` parses every request from the internet and proxies every tenant site. Running as the deploy user — a member of the `docker` group — any remote-code bug in it is root on the host. It doesn't need the socket: every Docker operation it makes (terminal, container info/stop/restart, project cleanup) is executed by the worker over the `docker-ops` queue (`src/lib/docker-ops.ts`), and the worker accepts those only for `dropdeploy-*` containers.

Move the web app to its own user, outside the `docker` group, under systemd:

```bash
sudo apt install -y acl
# sudo resets PATH; node and pm2 come from nvm, so hand yours on
sudo env "PATH=$PATH" scripts/split-web-user.sh install
```

The script creates `dropdeploy-web`, gives it read-only access to the checkout (so it can never change code the worker runs), read/write on the static-sites and uploads folders (`STATIC_SERVE_DIR` and `UPLOADS_DIR` from `.env`) and `.next/cache`, installs `dropdeploy-web.service` with the Docker socket made inaccessible, removes `dropdeploy-app` from PM2, and verifies all of it. The worker and domain worker stay in PM2.

Rollback: `sudo systemctl disable --now dropdeploy-web`, then `pm2 start ecosystem.config.js --only dropdeploy-app && pm2 save`. While the split is in place, start only the workers from the file (`--only dropdeploy-worker,dropdeploy-domains`): its `dropdeploy-app` would compete with the systemd unit for port 3000.

---

## Step 13b — Supported Project Types

DropDeploy auto-selects a Dockerfile template based on the `type` set on the project. Static types (STATIC, REACT, VUE, SVELTE) extract built files to disk after the Docker build and run no persistent container. Dynamic types run a persistent container on a random host port in the 4000–9999 range.

| Type | Base Image | Serving | Notes |
|------|-----------|---------|-------|
| `STATIC` | `nginx:alpine` | Static files on disk | Extracted to `STATIC_SERVE_DIR/<slug>/`; container destroyed |
| `REACT` | `node:18-alpine` | Static files on disk | Vite/CRA build; extracted to `STATIC_SERVE_DIR/<slug>/`; container destroyed |
| `VUE` | `node:18-alpine` | Static files on disk | Vite build; extracted to `STATIC_SERVE_DIR/<slug>/`; container destroyed |
| `SVELTE` | `node:18-alpine` | Static files on disk | Vite/SvelteKit build; extracted to `STATIC_SERVE_DIR/<slug>/`; container destroyed |
| `NODEJS` | `node:18-alpine` | Container (port 4000–9999) | `npm install --omit=dev` + `npm start` |
| `NEXTJS` | `node:18-alpine` | Container (port 4000–9999) | Multi-stage build (builder + runner) |
| `DJANGO` | `python:3.12-slim` | Container (port 4000–9999) | `pip install -r requirements.txt` + `collectstatic` + `gunicorn` with WhiteNoise for static files |
| `FASTAPI` | `python:3.12-slim` | Container (port 4000–9999) | `pip install -r requirements.txt` + `uvicorn` |
| `FLASK` | `python:3.12-slim` | Container (port 4000–9999) | `pip install -r requirements.txt` + `flask run` |

No additional configuration is needed on the server — templates are built into the application.

> **Static sites** require `STATIC_SERVE_DIR` to be set (or use the default `~/.dropdeploy/static-sites`). Ensure the directory is readable by the app process. Add it to `.env` alongside `PROJECTS_DIR`.

---

## Step 13c — Package Security Scanning

Before each build, DropDeploy scans `package.json`, `package-lock.json`, `requirements.txt`, and `pyproject.toml` against a built-in blocklist of known-malicious packages (typosquats, cryptominers, credential stealers, etc.), plus torrent clients and crypto miners that the Acceptable Use Policy forbids. Any match aborts the deployment with a `FAILED` status.

**Admins edit the list on the admin Packages page** (`/dashboard/admin/packages`): block any npm or PyPI name, or allow a built-in one that is listed only because an old version was compromised (such as `colors`). Each change is recorded in the Audit log. Changes apply from the next build; running sites are not affected.

**Whoever runs the server can also set** `BLOCKED_PACKAGES` and `ALLOWED_PACKAGES` in `.env` (comma-separated). The page shows them read-only, and they win over it:

```env
BLOCKED_PACKAGES="internal-secret-pkg,legacy-bad-lib"
ALLOWED_PACKAGES="colors"
```

The effective list is `((built-in − admin allows) ∪ admin blocks ∪ BLOCKED_PACKAGES) − ALLOWED_PACKAGES`. Names are compared lower-cased with runs of `-`, `_` and `.` treated as one `-` (PEP 503 rules). Built-in compromised, typosquat and malicious names are checked only in their own ecosystem (npm names against `package.json` and `package-lock.json`, PyPI names against `requirements.txt` and `pyproject.toml`), so PyPI's `crypt` does not block npm's `md5`. Built-in torrent clients, crypto miners, credential stealers and botnet tools, and names added on the page or in `.env`, are checked in both. An admin can block a name that is built in for only one ecosystem, such as `faker`, to refuse it in the other too.

---

## Step 14 — Firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'    # ports 80 and 443
sudo ufw enable
sudo ufw status

# Verify app ports are NOT exposed externally
# 3000 (Next.js), 5432 (Postgres), 6379 (Redis) should be blocked
```

ufw does **not** filter traffic from containers — Docker installs its own iptables rules ahead of it. Two things close that gap:

- Tenant containers publish their ports on `127.0.0.1` only, and the app binds to `127.0.0.1:3000` (`next start -H 127.0.0.1`, see Step 13), so neither is reachable from outside the host.
- Containers must not reach the cloud metadata service, which hands out the instance role's AWS credentials. Block it with:

```bash
sudo scripts/harden-host.sh   # DOCKER-USER drop rule for 169.254.169.254, persisted via systemd

# Verify: must time out
docker run --rm curlimages/curl -m 3 http://169.254.169.254/
```

Then require IMDSv2 with a hop limit of 1 (the script prints the `aws ec2 modify-instance-metadata-options` command).

The same script installs a second, separate unit, `dropdeploy-tenant-egress.service`, which limits what running sites can reach. Containers on the `dropdeploy-tenants` network may connect out only to DNS (UDP/TCP 53), HTTP(S) (TCP 80, 443) and the usual hosted-database ports: Postgres 5432 (Neon, Supabase's session pooler), Supabase's transaction pooler 6543, MySQL 3306, MongoDB Atlas 27015–27017 (27016 for sharded clusters) and Redis 6379. Everything else is rejected with a TCP reset or ICMP port-unreachable, so apps fail fast instead of hanging. That stops torrents, port scans, mining pools, flood tools and SMTP spam from using the host's IP. SMTP is blocked on every port: sites send mail through an HTTPS email API. A database on any other port (some Redis Cloud plans, self-hosted servers) is refused.

The unit runs `/usr/local/sbin/dropdeploy-tenant-egress` (a root-owned copy of `scripts/tenant-egress.sh`) after Docker starts. It creates `dropdeploy-tenants` if it is missing, resolves its bridge interface, and rebuilds a `DROPDEPLOY-EGRESS` chain jumped to from `DOCKER-USER` right below the metadata DROP; it mirrors the rules for IPv6 when ip6tables has `DOCKER-USER`. Re-running it adds no duplicates. The app's loopback proxy into containers, and Caddy (host network), are unaffected.

```bash
# Verify: metadata DROP first, then the jump; the chain's rules all name the tenant bridge (-i br-...)
sudo iptables -S DOCKER-USER
sudo iptables -S DROPDEPLOY-EGRESS

# HTTPS and the database ports work; any other port is refused at once
docker run --rm --network dropdeploy-tenants alpine wget -qO /dev/null https://example.com && echo ok
docker run --rm --network dropdeploy-tenants alpine nc -w 5 -z portquiz.net 27017; echo "exit $?"  # exit 0
docker run --rm --network dropdeploy-tenants alpine nc -w 5 -z portquiz.net 587; echo "exit $?"   # exit 1, immediately

# Undo (open egress again), without touching the metadata block
sudo systemctl disable --now dropdeploy-tenant-egress.service
sudo /usr/local/sbin/dropdeploy-tenant-egress --remove
```

Build containers (classic and BuildKit) run on the default bridge and are not limited by this unit — installs need package registries. Limiting builds is a separate follow-up.

---

## Step 15 — Verify the Deployment

```bash
# Check both processes are up
pm2 status

# Check app responds
curl -I https://app.yourdomain.com

# Check logs for errors
pm2 logs dropdeploy-app --lines 100
pm2 logs dropdeploy-worker --lines 100
pm2 logs dropdeploy-domains --lines 100

# Check Docker daemon is accessible
docker ps

# Check database is reachable
psql postgresql://dropdeploy:your_strong_password_here@localhost:5432/dropdeploy \
  -c "SELECT COUNT(*) FROM users;"

# Check Redis
redis-cli ping
```

---

## Updating to a New Version

```bash
cd /home/ubuntu/dropdeploy

# Pull latest code
git pull origin main

# Install any new dependencies
npm ci --omit=dev

# Run any new migrations
npm run db:push

# Rebuild
npm run build

# Restart processes. After the web/worker split (see Step 13) the web app
# is a systemd service; `after-build` re-grants .next/cache and restarts it.
sudo env "PATH=$PATH" scripts/split-web-user.sh after-build   # before the split: pm2 reload dropdeploy-app
pm2 restart dropdeploy-worker
pm2 restart dropdeploy-domains

pm2 status
```

---

## Static files through the Caddy edge

With Caddy as the edge (`infra/caddy/`, see [nginx-to-caddy-cutover.md](./nginx-to-caddy-cutover.md)), Caddy sends the bytes of static tenant files. The app still resolves the path, runs the private-site gate and sets `Cache-Control`, then returns an empty 200 that names the file in `X-Entrify-Static-File`. Caddy's `file_server` sends the file with `Content-Length`, Range (206) and its own ETag and 304s, which a Next route handler cannot do. The app only hands a file off when `X-Entrify-Static-Edge` equals its `INTERNAL_EDGE_TOKEN`, the shared secret the edge already holds for the TLS ask. Caddy sets that header on every request, and the app never forwards it to a container. With no token configured, or any other value, the app streams the file itself as before. Deploy the app before the edge.

To enable it:

1. Work in the edge's own directory, the one with the live `.env`, `Caddyfile`, `docker-compose.caddy.yml` and `sites/` ([§2 of the cutover doc](./nginx-to-caddy-cutover.md#2-configure)), not in the repo's `infra/caddy/`. Add `STATIC_SITES_DIR` to its `.env`: the absolute path of the app's `STATIC_SERVE_DIR` (read it from the app's `.env`). `docker compose` refuses to start without it.
2. Rehearse in a separate container, never with `docker compose`: the compose file pins `container_name: dropdeploy-caddy`, so `up` would replace the live edge with the rehearsal and `down` would remove it. Copy the new `infra/caddy/Caddyfile` there as `Caddyfile.rehearsal`. In the copy, add `http_port 8080`, `https_port 8443` and `admin off` to the global options block, and change the `:443 {` and `:80 {` site addresses to `:8443 {` and `:8080 {`. Miss none of them: Caddy opens its ports with `SO_REUSEPORT`, so a second Caddy on the host network that keeps `:443`, `:80` or the admin port `2019` shares it with the live edge and silently takes part of its traffic. Then:

   ```bash
   docker run --rm -d --name caddy-rehearsal --network host --env-file .env \
     -v "$PWD/Caddyfile.rehearsal:/etc/caddy/Caddyfile:ro" -v "$PWD/sites:/etc/caddy/sites:ro" \
     -v /etc/letsencrypt:/etc/letsencrypt:ro -v "<STATIC_SITES_DIR>:/srv/static-sites:ro" \
     caddy:2-alpine
   curl -skI --resolve <static-slug>.<BASE_DOMAIN>:8443:127.0.0.1 https://<static-slug>.<BASE_DOMAIN>:8443/<image>
   docker rm -f caddy-rehearsal
   ```

   The curl should show `Content-Length`, `Accept-Ranges` and an `ETag`. The rehearsal has no `caddy_data` volume, so it never touches the live certificates or ACME account. `docker run --env-file` reads values literally: the `.env` needs unquoted values and every variable the compose file would default (`APP_UPSTREAM`, `WILDCARD_CERT`, `WILDCARD_KEY`).
3. Copy the new `Caddyfile` and `docker-compose.caddy.yml` from `infra/caddy/` into the edge's directory (keep its `sites/`), then recreate the container there: `docker compose -f docker-compose.caddy.yml up -d --force-recreate`. A new volume needs a recreate, so `caddy reload` is not enough. Every site and the dashboard drop for a few seconds; certificates stay in `caddy_data`.
4. Check:
   - `docker exec dropdeploy-caddy ls /srv/static-sites` lists the site folders. A wrong path turns every static file into an empty 404.
   - `curl -sI https://<static-slug>.<BASE_DOMAIN>/<image>` shows `Content-Length`, `Accept-Ranges` and `ETag`. `curl -r 0-99` gives 206, and repeating the request with `If-None-Match: <etag>` gives 304.
   - A private static site without the site-view cookie gives the 401 page.
   - A static site on a custom domain loads. An SPA deep link gives `index.html` with 200. A missing page on a site with a `404.html` gives that page with 404.
   - A container site is unchanged.

   Run these checks again after every Next upgrade. Jest calls the route directly, so it would not notice if Next changed how it sends custom headers or empty bodies.

Rollback: remove the `header_up X-Entrify-Static-Edge {$INTERNAL_EDGE_TOKEN}` line from the Caddyfile and recreate the container. The app goes back to streaming every file.

Limits: responses that Caddy's `encode` compresses (HTML, CSS, JS, JSON, SVG, and also TTF fonts and `.ico` icons) still stream without `Content-Length` unless they are only a few KB compressed. Other images, video, WOFF/WOFF2 fonts, PDFs and archives always get it. ETags change format, so each browser downloads each file once more after the switch.

---

## Maintenance

### Docker cleanup (run weekly via cron)

```bash
# Add to crontab: crontab -e
0 3 * * 0 docker image prune -f >> /home/ubuntu/logs/docker-prune.log 2>&1
0 3 * * 0 docker container prune -f >> /home/ubuntu/logs/docker-prune.log 2>&1
```

### Traffic data retention (automatic)

The build worker deletes proxy hits older than Admin → Settings → Traffic data (default 90 days, never under 7) when it starts and then once a day, 5,000 rows per statement, and logs `Pruned old proxy hits` with the number deleted. Raise the setting before the worker starts if you want to keep more. All-time traffic totals drop by the number deleted. The Maintenance page's "Old proxy hits" action runs the same delete on demand.

### BuildKit builds (off by default)

The build worker uses Docker's classic builder for every project unless `BUILDKIT_PROJECTS` names it: comma-separated project slugs, or `*` for all. A BuildKit build reuses unchanged layers and keeps the project's npm and pip downloads in cache mounts keyed by the project's id, so no project reads another's. After each BuildKit build the worker trims the build cache to `BUILD_CACHE_MAX_MB` (default 4096), least recently used first; the admin System page shows its size. Its deploy log starts with "Building with BuildKit". If the daemon refuses a BuildKit build before it starts, the worker builds it with the classic builder and logs "BuildKit is unavailable; building with the classic builder". It then uses the classic builder for every project until it restarts: dockerode leaves a refused build's session connection open (about 10 s on Docker 29.7.2), so the worker does not ask again on every build.

Limits, checked on Docker 29.7.2 (moby's source is the same in 27.5):

- `BUILD_MEMORY_MB` and `BUILD_CPUS` apply to the classic builder only. The daemon runs BuildKit's RUN steps in its own BuildKit cgroup, next to the tenant containers, and ignores a per-build cgroup parent. Keep `BUILDKIT_PROJECTS` to platform-owned canary projects until BuildKit builds have a memory and CPU limit.
- BuildKit looks up each base image tag (`node:22-alpine`, `python:3.13-slim`, …) on Docker Hub at every build, and pulls the image again when the tag has moved. Pulled layers count as build cache, so leave room for them in `BUILD_CACHE_MAX_MB`, and watch for Docker Hub rate limits.
- The cache records of an aborted (timed-out) build were still not reclaimable more than 2 hours later. Neither the trim nor any prune frees them, `docker builder prune -af` included. Check `docker buildx du` after a build times out.

Rollout:

1. Free disk with the admin Maintenance action "remove superseded images". Don't run `docker image prune -a` (it deletes the images rollbacks use) or `docker system prune` (it also wipes the build cache). Note `df -h /` and `docker system df`.
2. Set `BUILDKIT_PROJECTS` to one platform-owned project per template family (Node.js, Next.js container and static export, React/Vite, Django, Flask or FastAPI, WordPress). Restart only `pm2 restart dropdeploy-worker`, while no build runs: a restart marks in-flight builds failed.
3. Deploy each canary twice. The log shows "Building with BuildKit" and no fallback line, the second build shows `CACHED` steps, the site serves, and `docker system df` shows the build cache under the cap.
4. Make one canary build time out (lower `BULLMQ_JOB_TIMEOUT_MS` while only that build runs), then note what `docker buildx du` keeps for it and whether only a dockerd restart frees that.
5. Before deleting a canary project, take its slug out of `BUILDKIT_PROJECTS` and restart `dropdeploy-worker`. Slugs are reused, so a new project under that name would otherwise get BuildKit builds, which have no memory or CPU limit.

Rollback: unset `BUILDKIT_PROJECTS` and restart `dropdeploy-worker`. Images don't depend on the builder that made them, so rolling back to an earlier deployment keeps working. `docker builder prune -af` gives back the build cache's disk, except what aborted builds still hold.

### Backups (run nightly)

`scripts/backup.sh` backs up the database, uploaded/static sites and every project's persistent `/data` volume, keeps 14 days locally, and optionally copies each run to S3 (`BACKUP_S3_URI`). Restore commands are at the bottom of the script.

```bash
mkdir -p /home/ubuntu/backups /home/ubuntu/logs
# crontab -e
15 3 * * * /home/ubuntu/ShipEntri/scripts/backup.sh >> /home/ubuntu/logs/backup.log 2>&1
```

Env var values in the database are encrypted with `ENV_ENCRYPTION_KEY`, which the backup does not contain. Keep a copy of `.env` somewhere separate and safe; without it those values cannot be restored.

### Log rotation

PM2 log rotation:
```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 50M
pm2 set pm2-logrotate:retain 7
```

---

## Troubleshooting

| Symptom | Check |
|---|---|
| App not loading | `pm2 logs dropdeploy-app` — check for port/env errors |
| Deployments stuck in BUILDING | Worker crashed — `pm2 restart dropdeploy-worker` |
| Custom domain stuck in PENDING_DNS / never re-checks | Domain worker not running — `pm2 status`, then `pm2 restart dropdeploy-domains`. Confirm the user's TXT record actually resolves: `dig +short TXT _dropdeploy-verify.<their-domain>` |
| Custom domain went ACTIVE → FAILED | Five consecutive DNS re-checks failed, so it is no longer served. Check the user still publishes the TXT record; `pm2 logs dropdeploy-domains` names the reason |
| A site shows Down | Its container has not answered `GET /` for about 3 minutes; the badge's tooltip and the project page say why. Check the app's logs (Advanced → Terminal or Admin → Projects). Redeploying clears it. Many sites Down at once: look for `Possible platform outage` in `pm2 logs dropdeploy-worker` and check `docker info` |
| Docker build fails | `docker info` — verify daemon is running and accessible |
| Database connection refused | `sudo systemctl status postgresql` |
| Redis connection refused | `sudo systemctl status redis-server` |
| Subdomain not routing | Check Nginx config for the project, `sudo nginx -t`, `sudo nginx -s reload` |
| SSL cert expired | `sudo certbot renew --dry-run` to test; `sudo certbot renew` to renew |
| Out of disk space | Run `docker image prune -f && docker container prune -f` |
| Deployment fails with "blocked package" | A dependency matched the security blocklist — check deployment logs for the package name; remove it from `package.json` / `requirements.txt` or add a legitimate override with care |
| Admin dashboard not accessible | Verify the session JWT contains `role: CONTRIBUTOR`; re-run the seed script if needed |
| Too many concurrent builds overloading server | Lower `BULLMQ_CONCURRENCY` in `.env` and restart the worker |
| Build times out | Increase `BULLMQ_JOB_TIMEOUT_MS` (default 15 min); large images may need more |
| A site answers 429 "daily bandwidth limit" | It served `SITE_BANDWIDTH_GB_PER_DAY` GB (default 5) today and comes back at midnight UTC. `pm2 logs dropdeploy-app` shows `Site reached its daily bandwidth limit` with its project id. Raise the limit (or set 0 for no cap) and restart `dropdeploy-app`; the day's count stays in Redis under `bw:<projectId>:<yyyymmdd>` |
| Log output missing / too verbose | Adjust `LOG_LEVEL` in `.env` (`info` recommended for production, `debug` for troubleshooting) |

---

## Process Overview

```
VPS
├── Nginx (80/443)
│   └── app.yourdomain.com  → 127.0.0.1:3000  (all traffic, including subdomains via in-app proxy)
│
├── PM2
│   ├── dropdeploy-app     (Next.js,  port 3000)
│   ├── dropdeploy-worker  (BullMQ deployment worker)
│   └── dropdeploy-domains (custom-domain DNS re-check sweep)
│
├── PostgreSQL  (localhost:5432)
├── Redis       (localhost:6379)
├── Docker Engine (/var/run/docker.sock)
│   ├── container: nodejs-proj  → host port 4042  (dynamic types only)
│   └── container: nextjs-proj  → host port 4107  (dynamic types only)
└── ~/.dropdeploy/static-sites/
    ├── react-proj/   (STATIC_FILES — served directly from disk)
    └── vue-proj/     (STATIC_FILES — served directly from disk)
```

In-app proxy (`/api/proxy/[slug]/[[...path]]`) routes requests: static types are served from `~/.dropdeploy/static-sites/<slug>/`; dynamic types are forwarded to `localhost:<containerPort>`.

---

## Related Docs

- [estimate.md](./estimate.md) — VPS sizing for 50–100 active projects
- [HOW-IT-WORKS.md](./HOW-IT-WORKS.md) — end-to-end runtime behavior
- [TODO.md](./TODO.md) — planned improvements
