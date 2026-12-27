#!/bin/sh
# Runs the real app against a disposable database and a stand-in diagnostic
# service. See SKILL.md. Every value here is local and made up for the run.
set -eu
DB=answerloops-verify-db
DB_PORT=5597
PORT=3210
STUB_PORT=3211
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$HERE/../../.."

case "${1:-start}" in
  stop) docker rm -f "$DB" >/dev/null 2>&1 || true; echo "Database removed."; exit 0 ;;
  reset) docker exec "$DB" psql -qU community community_verify -c 'DELETE FROM rate_limit_buckets'; echo "Limits cleared."; exit 0 ;;
  start) ;;
  *) echo "Usage: start.sh [start|stop|reset]" >&2; exit 2 ;;
esac

if ! docker ps --format '{{.Names}}' | grep -qx "$DB"; then
  docker rm -f "$DB" >/dev/null 2>&1 || true
  docker run -d --name "$DB" -p "127.0.0.1:$DB_PORT:5432" \
    -e POSTGRES_USER=community -e POSTGRES_PASSWORD=community -e POSTGRES_DB=community_verify \
    pgvector/pgvector:pg16 >/dev/null
fi
# The image restarts once while it sets up, so wait for a real query over TCP.
tries=0
until docker exec "$DB" psql -h 127.0.0.1 -qU community community_verify -c 'SELECT 1' >/dev/null 2>&1; do
  tries=$((tries + 1)); [ "$tries" -lt 60 ] || { echo "Database did not start." >&2; exit 1; }
  sleep 1
done

random() { node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"; }
# Set every value the app would otherwise take from a developer's .env, so a
# real database, key or inbox can never be used by a verification run.
export DATABASE_URL="postgres://community:community@127.0.0.1:$DB_PORT/community_verify"
export DIRECT_DATABASE_URL="$DATABASE_URL"
export DEPLOYMENT_MODE=cloud MOCK_EXTERNALS=1
AUTH_SECRET=$(random); BOT_SECRET=$(random)
COMMUNITY_DIAGNOSTIC_SERVICE_TOKEN=${VERIFY_SERVICE_TOKEN:-$(random)}
export AUTH_SECRET BOT_SECRET COMMUNITY_DIAGNOSTIC_SERVICE_TOKEN
export AUTH_URL="http://localhost:$PORT" ORIGIN_VERIFY_SECRET=
export OPENAI_API_KEY= ANTHROPIC_API_KEY= RESEND_API_KEY= STRIPE_SECRET_KEY= STRIPE_WEBHOOK_SECRET=
export COMMUNITY_DIAGNOSTIC_ENABLED="${COMMUNITY_DIAGNOSTIC_ENABLED:-true}" COMMUNITY_DIAGNOSTIC_FOLLOWUP_ENABLED="${COMMUNITY_DIAGNOSTIC_FOLLOWUP_ENABLED:-true}"
# VERIFY_SERVICE_URL and VERIFY_SERVICE_TOKEN point at a real local service
# instead of the stand-in. That can cost money: get approval first.
export COMMUNITY_DIAGNOSTIC_SERVICE_URL="${VERIFY_SERVICE_URL:-http://127.0.0.1:$STUB_PORT}"

pnpm db:migrate
if [ -z "${VERIFY_SERVICE_URL:-}" ]; then
  STUB_PORT=$STUB_PORT node --watch "$HERE/diagnostic-stub.mjs" &
  STUB=$!
  trap 'kill "$STUB" 2>/dev/null || true' EXIT INT TERM
fi
pnpm exec next dev --webpack -H localhost -p "$PORT"
