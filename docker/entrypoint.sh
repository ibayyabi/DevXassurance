#!/bin/sh
set -e

# Apply migrations when this branch ships them; no-op otherwise.
if [ -n "${DATABASE_URL:-}" ] && [ -f /app/db/migrate.mjs ]; then
  echo "[entrypoint] running db/migrate.mjs"
  node /app/db/migrate.mjs
fi

exec node server.js
