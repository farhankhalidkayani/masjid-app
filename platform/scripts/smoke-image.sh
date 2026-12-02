#!/bin/sh
# Starts the production compose stack from an image on a throwaway database, runs the smoke checks against it, and removes everything.
#   IMAGE=platform:test sh scripts/smoke-image.sh
set -eu
cd "$(dirname "$0")/.."
IMAGE="${IMAGE:-platform:latest}"; export IMAGE
PORT="${SMOKE_PORT:-3490}"
PROJECT="platform-smoke-$$"
ENVF="$(mktemp)"
cat > "$ENVF" <<ENV
POSTGRES_PASSWORD=smoke-postgres-password
APP_DB_PASSWORD=smoke-app-password
AUTH_SECRET_KEY=$(openssl rand -hex 32)
PUBLIC_URL=http://localhost:$PORT
NODE_ENV=development
TRUST_PROXY=false
HOST_PORT=$PORT
ENV
dc() { docker compose -p "$PROJECT" -f compose.prod.yaml --env-file "$ENVF" "$@"; }
cleanup() { dc logs --no-color app 2>/dev/null | tail -20 || true; dc down -v >/dev/null 2>&1 || true; rm -f "$ENVF"; }
trap cleanup EXIT
dc up -d --wait --no-build
node e2e/smoke.mjs "http://localhost:$PORT"
[ -n "${SMOKE_BROWSER:-}" ] && node e2e/smoke-browser.mjs "http://localhost:$PORT"
exit 0
