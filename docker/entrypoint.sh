#!/usr/bin/env bash
set -euo pipefail

export DATA_DIR="${DATA_DIR:-/data}"
export PB_ADMIN_EMAIL="${PB_ADMIN_EMAIL:-admin@clover.local}"

mkdir -p "$DATA_DIR/pb_data" "$DATA_DIR/workspaces" "$DATA_DIR/previews" "$DATA_DIR/fonts" "$DATA_DIR/runtime"

if [ -z "${PB_ADMIN_PASSWORD:-}" ]; then
  if [ -f "$DATA_DIR/.pb_admin_password" ]; then
    PB_ADMIN_PASSWORD="$(cat "$DATA_DIR/.pb_admin_password")"
  else
    PB_ADMIN_PASSWORD="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32)"
    umask 077
    printf '%s' "$PB_ADMIN_PASSWORD" > "$DATA_DIR/.pb_admin_password"
  fi
fi
export PB_ADMIN_PASSWORD

echo "[entrypoint] Running PocketBase migrations..."
pocketbase migrate up \
  --dir="$DATA_DIR/pb_data" \
  --migrationsDir=/app/pb_migrations

echo "[entrypoint] Ensuring internal PocketBase superuser..."
pocketbase superuser upsert "$PB_ADMIN_EMAIL" "$PB_ADMIN_PASSWORD" \
  --dir="$DATA_DIR/pb_data"

PB_HTTP="127.0.0.1:8090"
if [ "${EXPOSE_POCKETBASE:-0}" = "1" ]; then
  PB_HTTP="0.0.0.0:8090"
fi

echo "[entrypoint] Starting PocketBase on $PB_HTTP..."
pocketbase serve \
  --http="$PB_HTTP" \
  --dir="$DATA_DIR/pb_data" \
  --migrationsDir=/app/pb_migrations &
PB_PID=$!

NODE_PID=""
cleanup() {
  echo "[entrypoint] Shutting down..."
  if [ -n "$NODE_PID" ] && kill -0 "$NODE_PID" 2>/dev/null; then
    kill -TERM "$NODE_PID" 2>/dev/null || true
    wait "$NODE_PID" 2>/dev/null || true
  fi
  if kill -0 "$PB_PID" 2>/dev/null; then
    kill -TERM "$PB_PID" 2>/dev/null || true
    wait "$PB_PID" 2>/dev/null || true
  fi
}
trap cleanup SIGTERM SIGINT

echo "[entrypoint] Starting Clover server on port ${PORT:-3000}..."
node /app/server/dist/index.js &
NODE_PID=$!

# Exit if either process dies unexpectedly
wait -n "$PB_PID" "$NODE_PID"
EXIT_CODE=$?
cleanup
exit "$EXIT_CODE"
