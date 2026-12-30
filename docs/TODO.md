# Improvement Roadmap

> Planned improvements organized by priority, then a short list of what is already built.
>
> Last checked against the code on 2026-12-02 (main `ba3ec11`).

---

## Priority Overview

```mermaid
graph TD
    subgraph High["High — Hosting Features"]
        H1[Idle Sleep and Wake]
        H2[Shared MariaDB]
        H3[AI Code Checks]
    end

    subgraph Medium["Medium — Running Sites"]
        M1[WebSocket Support]
        M2[Site Status Hooks]
    end

    subgraph Low["Low — Quality and Polish"]
        L1[Testing]
        L2[Teams]
        L3[Performance]
        L4[Mobile UI]
    end

    style High fill:#fef3c7
    style Medium fill:#e0f2fe
    style Low fill:#f1f5f9
```

---

## High

### Hosting

- [ ] Sleep idle containers and wake them on the next request (all project types)
- [ ] Opt-in shared MariaDB for WordPress plugins that need MySQL

### AI

- [ ] AI code review of a project's code
- [ ] AI security check of a project's code

---

## Medium

### Deploys and Running Sites

- [ ] WebSocket support through the proxy (it strips `Upgrade` today)

### Batches

- [x] Mentor batch dashboard: fix the layout and improve it (scope the issues first)

---

## Low

### Testing

- [ ] Integration tests for API routes (partial)
- [ ] E2E test for the full deploy flow (create → deploy → verify URL)

### Team & Collaboration

- [ ] `Team` model with member roles (admin, developer, viewer)
- [ ] Project sharing with role-based permissions (partial: `ProjectAccess` grants viewing private sites only)
- [ ] Deployment approval workflow for production projects
- [ ] Activity feed showing team actions (partial: admin audit page only)

### UI Polish

- [ ] Mobile responsiveness improvements

### Performance

- [ ] Redis caching for project list and detail queries
- [ ] HTTP cache headers (ETag, Cache-Control) on API responses (only static tenant files have them)
- [ ] Pagination on all list endpoints (`/api/projects` is not paginated)

---

## Done

- [x] **Deploys:** rollback to one of the last 3 builds, cancel a queued deploy, one active deploy per project, per-user deploy limits, paginated history with a Compare link, the failed step and reason shown to students and mentors, Django and Flask on gunicorn, WordPress hosting
- [x] **Running sites:** custom domains with automatic TLS, a Down badge and an owner email when a site stops answering (and `site.down` / `site.recovered` events to notification hooks), `.env` paste and import, an opt-in BuildKit build cache per project, build logs cleared after 30 days
- [x] **Integrations:** GitHub and GitLab auto-deploy on push, signed deployment webhooks (formatted for Slack and Discord), the `entrify-deploy` CLI, Claude Code plugin and Claude Desktop with API tokens, drag-and-drop folder, zip or HTML upload
- [x] **Batches and admin:** batches with mentors, adding students by email, `/explore` filter and CSV exports by batch, moving a project between batches, invites and bulk import, audit log, failed-deploys view with Redeploy, view as user, quota display
- [x] **Accounts:** logout revokes the session, the dashboard cookie is host-only, email invites and password reset
- [x] **Engineering:** CI (type-check, lint, tests, coverage), unit tests for the services, `docker-compose.yml` and a dev container for local work, opt-in pre-commit hooks, a bounded database pool with query timeouts, `scripts/backup.sh`
