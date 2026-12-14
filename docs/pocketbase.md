# PocketBase (per-user databases)

One shared PocketBase instance, run by the platform at `db.entrify.site`, gives
every Entrify user their own database space. A user picks a handle once; their
collections are named `<handle>_<name>` and their app's end users sign up in the
auth collection `<handle>_users`. Only Entrify holds the PocketBase superuser
login. Students manage collections through the Entrify dashboard and never see
the PocketBase admin UI, which the edge does not serve publicly.

Pieces:

| Path | What |
|------|------|
| `infra/pocketbase/Dockerfile` | Alpine image, non-root, checksum-pinned PocketBase download |
| `infra/pocketbase/docker-compose.pocketbase.yml` | Container `dropdeploy-pocketbase` on `127.0.0.1:8090`, data in the `pocketbase_data` volume |
| `infra/caddy/sites/pocketbase.caddy` | `db.<BASE_DOMAIN>` → `127.0.0.1:8090`, straight from Caddy (platform infrastructure, not a tenant site) |
| `scripts/pocketbase-setup.ts` | Removes the default `users` collection, sets rate limits, trusted proxy header and daily backups |
| `scripts/pocketbase-isolation-check.ts` | Proves one tenant cannot read another's data |

`db` and `pocketbase` are reserved project slugs, so no tenant can take the
hostname or the container name.

## Environment

App (`.env` of the web app). All optional: with any of them unset the feature is
off, the dashboard says databases are not set up, and the API answers 503.

| Variable | Example | Purpose |
|----------|---------|---------|
| `POCKETBASE_URL` | `http://127.0.0.1:8090` | Admin API base the app (and the scripts) call, over loopback |
| `POCKETBASE_PUBLIC_URL` | `https://db.entrify.site` | URL shown to students for their apps |
| `POCKETBASE_SUPERUSER_EMAIL` | | Superuser login |
| `POCKETBASE_SUPERUSER_PASSWORD` | | Superuser password (long and random) |
| `POCKETBASE_ALLOWED_EMAILS` | | Optional. Comma-separated emails that may use databases; unset lets every user in |

Compose (`infra/pocketbase/.env`, never committed). The entrypoint refuses to
start if either is empty, and creates or updates the superuser on every start.

| Variable | Purpose |
|----------|---------|
| `PB_SUPERUSER_EMAIL` | Same value as `POCKETBASE_SUPERUSER_EMAIL` |
| `PB_SUPERUSER_PASSWORD` | Same value as `POCKETBASE_SUPERUSER_PASSWORD` |

## First-time setup

```bash
# 1. Start PocketBase
install -m 600 /dev/null infra/pocketbase/.env   # then fill in PB_SUPERUSER_*
docker compose -f infra/pocketbase/docker-compose.pocketbase.yml up -d --build
curl -fsS http://127.0.0.1:8090/api/health

# 2. Serve db.<BASE_DOMAIN>: pocketbase.caddy must be in the sites folder mounted at
#    /etc/caddy/sites (infra/caddy/sites in this repo). Reload Caddy in place, no restart:
docker exec dropdeploy-caddy caddy reload --config /etc/caddy/Caddyfile

# 3. Configure PocketBase (safe to re-run), then prove isolation
npx tsx scripts/pocketbase-setup.ts
npx tsx scripts/pocketbase-isolation-check.ts

# 4. Set the POCKETBASE_* vars in the app's .env and restart the web app
```

DNS needs nothing new: `db.entrify.site` is covered by the wildcard record and
certificate.

## Upgrading PocketBase

1. Read the release notes between the current and target version, especially
   anything about API rules, filters, expand or realtime.
2. Run `npx tsx scripts/pocketbase-isolation-check.ts` on the current version; it
   must pass.
3. Back up: `POST /api/backups` with a superuser token (lands in the volume's
   `pb_backups`), or stop the container and copy the volume.
4. In `infra/pocketbase/Dockerfile`, bump `PB_VERSION` and both `PB_SHA256_*`
   values from the release's `checksums.txt`. The build fails if a checksum does
   not match.
5. `docker compose -f infra/pocketbase/docker-compose.pocketbase.yml up -d --build`
6. Run the isolation check again. If it reports a leak, roll back to the previous
   image and restore the backup.

## Security model

PocketBase isolates nothing by itself: every collection lives in one database,
and an API rule can reference any collection. A rule written by tenant A that
mentions tenant B's collection answers yes/no questions about B's data. The
isolation check demonstrates this as an "expected leak". Entrify closes it by
never letting users write rules:

- **Presets only.** Access rules come from four presets that Entrify generates
  (`public-cms`, `public-read`, `app-users`, `owner`), all scoped to
  `@request.auth.collectionName = "<handle>_users"`.
- **Handles have no underscores** (`^[a-z0-9]{3,20}$`), so `<handle>_` is an
  unambiguous ownership prefix: `ab_c` can never be inside handle `ab`'s space.
- **Relations only to the user's own collections**, checked by the app.
- **Size caps** on text and json fields, and at most 10 collections per user.
- Deleting an Entrify user deletes all their collections.
- The superuser login and admin UI are not served on `db.entrify.site`; the app
  uses them over loopback only.

Known gap: suspending an Entrify user does not yet lock their PocketBase
collections.
