# Docker Deployment (PostgreSQL + MinIO)

Two deployment modes coexist in this repository. Pick one; do not mix their env files.

| | `development` branch | `deploy/postgres-minio` branch |
|---|---|---|
| Database | Supabase, self-hosted | PostgreSQL 16 container (`postgres:16-alpine`) |
| Storage | Supabase Storage | MinIO (`minio/minio`) |
| Auth | Supabase Auth (`NEXT_PUBLIC_SUPABASE_*`) | App session secret (`AUTH_SESSION_SECRET`) |
| Runtime | PM2 on the host + n8n compose | Full Docker Compose stack, see `docker-compose.yml` |
| Runbook | `DEPLOYMENT_HANDOFF.md` | this file |

This document covers the `deploy/postgres-minio` stack: PostgreSQL 16, MinIO, the Next.js app
(standalone build) and n8n, all in one Compose project.

## Files

| File | Purpose |
|---|---|
| `Dockerfile` | Multi-stage build: `deps` → `builder` → `runner` (standalone output only) |
| `docker/entrypoint.sh` | Runs `db/migrate.mjs` when present + `DATABASE_URL` set, then `node server.js` |
| `docker-compose.yml` | `postgres`, `minio`, `minio-init`, `app`, `n8n` + `pgdata`/`miniodata`/`n8ndata` |
| `.env.docker.example` | Env contract; copy to `.env.docker` |
| `.dockerignore` | Keeps `node_modules`, `.next`, secrets and repo-only folders out of the context |

## Prerequisites

- Docker Engine 24+ with Compose v2 (`docker compose version`).
- ~2 GB RAM for the build plus app/n8n runtime.
- Open ports: `3000` (app), `5678` (n8n), `9000`/`9001` (MinIO API/console) — or put a reverse
  proxy in front and later unbind `9000`/`9001`.

## 1. Configure the environment

```bash
cp .env.docker.example .env.docker
chmod 600 .env.docker
```

Replace every secret. Generate values with `openssl rand -hex 32`.
`POSTGRES_PASSWORD`, `AUTH_SESSION_SECRET`, `MINIO_SECRET_KEY` and
`INTERNAL_ASSESSMENT_TOKEN` are mandatory; Compose refuses to start without them.

Notes:

- `MINIO_SECRET_KEY` must be at least 8 characters.
- `POSTGRES_PASSWORD` is interpolated into `DATABASE_URL`; avoid `@ : / ? # %` or URL-encode them.
- `MINIO_PUBLIC_ENDPOINT` is the URL the browser uses for presigned uploads. `localhost:9000`
  works for a local test; in production set the public MinIO host (behind TLS).
- `INTERNAL_ASSESSMENT_TOKEN` feeds both the app (`INTERNAL_ASSESSMENT_TOKEN`) and n8n
  (`XASS_ASSESSMENT_SECRET`), so the automatic-assessment workflow authenticates without a
  second value to keep in sync.
- `.env.docker` is not covered by this branch's `.gitignore`; keep it out of version control.

## 2. Build and start

```bash
docker compose --env-file .env.docker up -d --build
```

Order enforced by healthchecks: `postgres` and `minio` become healthy → `minio-init` creates the
bucket and exits → `app` starts (running migrations first if the branch ships `db/migrate.mjs`) →
`n8n` starts and calls the app at `http://app:3000`.

## 3. Verify

```bash
docker compose --env-file .env.docker ps
docker compose --env-file .env.docker logs -f app minio-init
```

Expected:

- `postgres` and `minio` show `healthy`; `minio-init` shows `exited (0)`.
- `app` logs `Ready` / `started server on 0.0.0.0:3000`.
- `curl -I http://localhost:3000` returns `200` (or `307` to the login page).
- `curl -f http://localhost:9000/minio/health/live` returns `200`.
- n8n UI: `http://localhost:5678`.

Config-only check (no containers started):

```bash
docker compose --env-file .env.docker config --quiet
```

## 4. Migrations

The entrypoint runs `node /app/db/migrate.mjs` once per container start, and only when the file
exists in the image and `DATABASE_URL` is set. This branch has no `db/` folder, so the step is a
no-op; when `deploy/postgres-minio` adds it, rebuilding the image is all that is required.

## 5. Backups

```bash
# Database
docker compose --env-file .env.docker exec -T postgres \
  pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > "xass-$(date +%F).sql.gz"

# Minimal object storage (bucket name defaults to project-evidence)
docker compose --env-file .env.docker run --rm --entrypoint /bin/sh minio-init -c \
  'mc alias set local http://minio:9000 "$MINIO_ACCESS_KEY" "$MINIO_SECRET_KEY" && mc mirror "local/$MINIO_BUCKET" /backup'
```

For a real MinIO backup, mount a host directory or run `mc mirror --preserve` to a second MinIO
target; the one-liner above only proves the commands. Restore with `gunzip -c file.sql.gz | docker
compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"`.

Named volumes: `pgdata`, `miniodata`, `n8ndata`. Never run `docker compose down -v` on a live
stack.

## 6. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `POSTGRES_PASSWORD is required` | Env file missing or not passed: use `--env-file .env.docker`. |
| `app` restarts with `ECONNREFUSED postgres` | Postgres not yet healthy; `depends_on` healthchecks handle it — check `docker compose ps` and `logs postgres`. |
| `app` starts but uploads fail with 403/404 | Bucket missing: check `logs minio-init`; verify `MINIO_BUCKET` and `MINIO_SECRET_KEY` match the app env. |
| Presigned URLs point at `minio:9000` | Set `MINIO_PUBLIC_ENDPOINT` to the browser-reachable host. |
| `server.js` not found in the runner | `output: "standalone"` missing from `next.config.ts`, or the build was cached; rebuild with `--no-cache`. |
| `db/migrate.mjs` fails on start | Migration ran before Postgres was ready or `DATABASE_URL` is malformed; check the container log, fix the URL, restart `app`. |
| n8n assessment webhook 401 | `INTERNAL_ASSESSMENT_TOKEN` differs between app and workflow, or the workflow sends a stale header. |
| n8n loses credentials after recreate | `N8N_ENCRYPTION_KEY` changed; restore the previous key — the `n8ndata` volume still holds the encrypted credentials. |
| Build is slow / context is huge | Confirm `.dockerignore` is in place; `docker build --target deps .` only installs dependencies. |

## 7. Known limits of the app image

- The runner is `node:22-alpine` plus the traced Node dependencies. Image/scanned-PDF OCR
  (`worker/ocr/ppocr.py`, ONNX Runtime) needs Python and `worker/ocr/requirements.txt`, neither of
  which is installed; text PDF/DOCX/XLSX/PPTX/CSV parsing is unaffected. Extend the runner stage
  (or run OCR in a sidecar) before relying on scanned evidence in this stack.
- `worker/` is copied into the build context on purpose: `src/app/api/workers/parse-document/route.ts`
  imports `worker/src/**` and Next traces `worker/ocr/ppocr.py` into the standalone output.

## 8. Production hardening

- Terminate TLS in a reverse proxy; bind `3000`, `5678`, `9000`, `9001` to `127.0.0.1` and route
  only HTTPS.
- Set `MINIO_PUBLIC_ENDPOINT` to the public MinIO URL and `N8N_SECURE_COOKIE=true` behind HTTPS.
- Keep `N8N_ENCRYPTION_KEY` and the `n8ndata` volume stable; rotate other secrets only with a
  rollout plan.
- n8n uses the image-default SQLite store inside `n8ndata`; move it to PostgreSQL (a separate
  database on the same server) if you need more than one n8n instance.
