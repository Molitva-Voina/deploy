#!/usr/bin/env bash
# Exercise only disposable dependencies on random loopback ports.
set -Eeuo pipefail
root=$(cd "${1:-$(dirname "$0")/..}" && pwd)
tmp=$(mktemp -d)
containers=()
cleanup() {
  for id in "${containers[@]}"; do docker rm -fv "$id" >/dev/null || true; done
  find "$tmp" -depth -delete
}
trap cleanup EXIT
start() {
  local id
  id=$(docker run -d "$@")
  containers+=("$id")
  last=$id
}
port() { docker port "$1" "$2/tcp" | awk -F: 'NR==1 {print $NF}'; }
start -e POSTGRES_PASSWORD=test -p 127.0.0.1::5432 postgres:17.5-alpine
pg=$last
start -p 127.0.0.1::6379 redis:7-alpine
export TEST_REDIS_URL="redis://127.0.0.1:$(port "$last" 6379)"
start -p 127.0.0.1::1025 axllent/mailpit:v1.27.8 --smtp-disable-rdns
export SMTP_HOST=127.0.0.1 SMTP_PORT="$(port "$last" 1025)" NODE_ENV=test
for attempt in {1..60}; do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
for service in identity community prayer content notifications; do
  docker exec "$pg" createdb -U postgres "$service"
  (
    cd "$root/$service"
    export DATABASE_URL="postgresql://postgres:test@127.0.0.1:$(port "$pg" 5432)/$service?schema=$service&connection_limit=8"
    export TEST_DATABASE_URL="$DATABASE_URL"
    pnpm exec prisma migrate deploy
    target=src/api/models
    if [[ "$service" == notifications ]]; then target=prisma/schema.prisma; fi
    pnpm exec prisma migrate diff --from-schema-datasource "$target" --to-schema-datamodel "$target" --exit-code
    case "$service" in
      identity) node --test --test-concurrency=1 tests/integration/{jobs,admin-flow,auth-flow,v2-flow,redis-store}.test.js ;;
      community)
        RUN_INTEGRATION_TESTS=true node --test tests/integration.test.js
        bash "$root/deploy/verify-community-events.sh"
        node "$root/deploy/verify-schedules.mjs"
        ;;
      notifications) pnpm test:integration && pnpm test:e2e ;;
      *) pnpm test:integration ;;
    esac
  )
done
(
  cd "$root/pray_rep"
  python3 -m venv "$tmp/venv"
  "$tmp/venv/bin/python" -m pip install -r requirements.txt
  "$tmp/venv/bin/python" -m unittest discover -s tests
)
if [[ -f "$root/parity/package.json" ]]; then
  docker exec "$pg" createdb -U postgres pages
  (
    export DATABASE_URL="postgresql://postgres:test@127.0.0.1:$(port "$pg" 5432)/pages?schema=content"
    export TEST_DATABASE_URL="$DATABASE_URL" PARITY_SYNTHETIC=1
    export TEST_IDENTITY_DATABASE_URL="postgresql://postgres:test@127.0.0.1:$(port "$pg" 5432)/identity?schema=identity"
    (cd "$root/content"; pnpm exec prisma migrate deploy)
    cd "$root/parity"
    pnpm install --frozen-lockfile
    node --test tests/upload-verification.test.js tests/integration/*.test.js tests/integration/*.test.cjs
  )
fi
if [[ -f "$root/site/package.json" ]]; then
  cmp "$root/content/tests/catalog-example.json" "$root/site/tests/catalog-example.json"
  (cd "$root/site"; unset NODE_ENV; pnpm install --frozen-lockfile; pnpm test; node --test tests/browser/refresh.mjs; pnpm typecheck; pnpm build; node --test --test-concurrency=1 tests/integration/*.test.mjs)
fi
node --test "$root/deploy/merge-production-env.test.mjs" "$root/deploy/release-state.test.mjs"
node "$root/deploy/rehearse-release.mjs"
rules=$(docker create --entrypoint promtool -w /rules prom/prometheus:v3.13.2 test rules alerts.test.yml)
containers+=("$rules")
mkdir "$tmp/rules"
cp "$root"/monitoring/prometheus/alerts{,.test}.yml "$tmp/rules/"
chmod 755 "$tmp/rules"
chmod 644 "$tmp/rules/"*.yml
docker cp "$tmp/rules/." "$rules:/rules"
docker start -a "$rules"
[[ $(docker inspect --format '{{.State.ExitCode}}' "$rules") == 0 ]]
python3 "$root/monitoring/scripts/test-delivery.py"
