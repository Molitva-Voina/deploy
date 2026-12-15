#!/usr/bin/env bash
# Local P1 regression suite. Requires installed project dependencies, Node 22.14+
# and PostgreSQL 17 (initdb and pg_ctl on PATH). Never uses a supplied database.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
for binary in node initdb pg_ctl tar; do
  command -v "$binary" >/dev/null || { echo "Missing $binary on PATH" >&2; exit 2; }
done
services=(community content identity notifications prayer site parity)
for service in "${services[@]}"; do
  test -d "$root/$service/node_modules" || { echo "Install dependencies in $service first" >&2; exit 2; }
done
test -r "$root/../SQL/dump.sql" || { echo "Missing ../SQL/dump.sql" >&2; exit 2; }

work=$(mktemp -d /tmp/molitva-p1.XXXXXXXX)
cleanup() {
  if [[ -f "$work/pg/postmaster.pid" ]]; then
    pg_ctl -D "$work/pg" -m fast -w stop >/dev/null || return 1
  fi
  # The scratch tree contains symlinks to installed dependencies and the dump.
  [[ "$work" == /tmp/molitva-p1.???????? && ! -L "$work" ]] && find -P "$work" -xdev -depth -delete
}
trap cleanup EXIT
trap 'exit 130' INT TERM
mkdir "$work/backend" "$work/SQL"
ln -s "$root/../SQL/dump.sql" "$work/SQL/dump.sql"
cd "$work/backend"
for service in "${services[@]}"; do
  mkdir "$service"
  tar -C "$root/$service" --exclude=.git --exclude=node_modules --exclude=.nuxt --exclude=.output \
    --exclude=.idea --exclude=dist --exclude=.codebase-memory --exclude='.env*' --exclude=artifacts \
    -cf - . | tar -xf - -C "$service"
  ln -s "$root/$service/node_modules" "$service/node_modules"
done

# Use a private socket inside the mode-0700 directory. No TCP listener.
initdb -D "$work/pg" -U p1 --locale=C --encoding=UTF8 --auth=trust >"$work/init.log"
pg_ctl -D "$work/pg" -l "$work/pg.log" -o "-h '' -p 56432 -k $work" -w start >/dev/null
run() {
  env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test NUXT_TELEMETRY_DISABLED=1 "$@"
}
create_database() {
  (cd parity && run node - "$work" "$@" <<'JS'
const { Client } = require('pg')
const [host, db, template] = process.argv.slice(2)
const client = new Client({ host, user: 'p1', port: 56432, database: 'postgres' })
;(async () => {
  await client.connect()
  await client.query('CREATE DATABASE ' + client.escapeIdentifier(db)
    + (template ? ' TEMPLATE ' + client.escapeIdentifier(template) : ''))
})().finally(() => client.end())
JS
  )
}
database_url() {
  echo "postgresql://p1@localhost:56432/$1?host=$work&schema=${2:-$1}"
}
for service in community content identity notifications prayer; do
  create_database "$service"
  (cd "$service" && run DATABASE_URL="$(database_url "$service")" node_modules/.bin/prisma migrate deploy) \
    >"$work/migrate.log" 2>&1 || { cat "$work/migrate.log"; exit 1; }
done
create_database pages content

# A missing test file, skipped cases or an empty selection must fail the check.
total=0
suite() {
  local name=$1 minimum=$2 log="$work/tests.log" passed
  shift 2
  if ! run "$@" >"$log" 2>&1; then cat "$log"; return 1; fi
  passed=$(awk '/^# pass / {print $3}' "$log")
  if [[ ! "$passed" =~ ^[0-9]+$ ]] || (( passed < minimum )) || grep -Eq '^# (skipped|cancelled|todo|fail) [1-9]' "$log"; then
    cat "$log"
    echo "Incomplete suite $name (expected at least $minimum passes)" >&2
    return 1
  fi
  total=$((total + passed))
  echo "$name  $passed passed"
}
test_cmd=(node --test --test-reporter=tap --test-concurrency=1 --test-timeout=30000)
cd "$work/backend/content"
suite C01-C03 11 TEST_DATABASE_URL="$(database_url content)" "${test_cmd[@]}" tests/catalog.integration.test.js
cd ../community
suite G01-G02 7 DATABASE_URL="$(database_url community)" RUN_INTEGRATION_TESTS=true "${test_cmd[@]}" tests/integration.test.js
cd ../prayer
suite P01-P03 15 DATABASE_URL="$(database_url prayer)" RUN_POSTGRES_TESTS=1 "${test_cmd[@]}" tests/integration/commands.test.js
cd ../identity
suite I01 3 TEST_DATABASE_URL="$(database_url identity)" "${test_cmd[@]}" tests/unit/background-jobs.test.js tests/integration/jobs.test.js
cd ../notifications
run node_modules/.bin/tsc -p tsconfig.json
engine=()
if [[ -n "${P1_NOTIFICATIONS_ENGINE:-}" ]]; then engine=("PRISMA_QUERY_ENGINE_LIBRARY=$P1_NOTIFICATIONS_ENGINE"); fi
suite N01 15 DATABASE_URL="$(database_url notifications)" "${engine[@]}" "${test_cmd[@]}" dist/tests/{core,integration}.test.js
cd ../parity
suite L01 4 "${test_cmd[@]}" tests/{landing-document,golden-business-results}.test.js
suite L01-import 1 TEST_DATABASE_URL="$(database_url pages content)" "${test_cmd[@]}" tests/integration/landing-import.test.js
cd ../site
suite W01-W03 8 node --experimental-strip-types --test --test-reporter=tap --test-timeout=30000 tests/async-regressions.test.mjs
run NODE_ENV=production node_modules/.bin/nuxt typecheck
run NODE_ENV=production node_modules/.bin/nuxt build >"$work/build.log" 2>&1 || { tail -80 "$work/build.log"; exit 1; }
suite W01-Nitro 1 "${test_cmd[@]}" tests/integration/nitro-proxy.test.mjs
echo "P1 complete. $total tests passed."
