#!/usr/bin/env bash
set -Eeuo pipefail

bundle_dir="$(cd "${1:?bundle directory is required}" && pwd)"
run_tests="${2:-true}"

if [[ "$run_tests" != "true" && "$run_tests" != "false" ]]; then
  echo "run_tests must be true or false" >&2
  exit 2
fi

required_files=(
  deploy/deploy.sh
  deploy/preflight.mjs
  deploy/smoke-test.mjs
  deploy/server-release.sh
  deploy/.env.prod.example
  identity/docker-compose.yml
  identity/docker-compose.production.yml
  content/docker-compose.yml
  content/docker-compose.production.yml
  community/docker-compose.yml
  community/docker-compose.production.yml
  prayer/docker-compose.yml
  prayer/docker-compose.production.yml
  pray_rep/docker-compose.yml
  pray_rep/docker-compose.production.yml
  pray_rep/Dockerfile
  pray_rep/requirements.txt
  notifications/docker-compose.yml
  notifications/docker-compose.production.yml
  event-bus/docker-compose.production.example.yml
  monitoring/docker-compose.yml
  monitoring/docker-compose.production.yml
  nginx/docker-compose.yml
  nginx/docker-compose.production.yml
)

for file in "${required_files[@]}"; do
  if [[ ! -f "$bundle_dir/$file" ]]; then
    echo "Release bundle is missing $file" >&2
    exit 1
  fi
done

sensitive_file="$(
  find "$bundle_dir" \
    \( -name .git -o -name .codebase-memory -o -name node_modules \) -prune -o \
    -type f \( -name '.env.prod' -o -name '*.key' \) -print -quit
)"
if [[ -n "$sensitive_file" ]]; then
  echo "Release bundle contains a production environment or private-key file" >&2
  echo "$sensitive_file" >&2
  exit 1
fi

while IFS= read -r -d '' script; do
  bash -n "$script"
done < <(
  find "$bundle_dir/deploy" "$bundle_dir/event-bus/scripts" \
    \( -name .codebase-memory -o -name .git \) -prune -o \
    -type f -name '*.sh' -print0
)

node --check "$bundle_dir/deploy/preflight.mjs"
node --check "$bundle_dir/deploy/smoke-test.mjs"
docker compose version

env_file="$bundle_dir/deploy/.env.prod.example"
compose_config() {
  local directory="$1"
  shift
  docker compose --env-file "$env_file" --project-directory "$bundle_dir/$directory" "$@" config --quiet
}

compose_config event-bus -f "$bundle_dir/event-bus/docker-compose.production.example.yml"
compose_config identity -f "$bundle_dir/identity/docker-compose.yml" -f "$bundle_dir/identity/docker-compose.production.yml"
compose_config content -f "$bundle_dir/content/docker-compose.yml" -f "$bundle_dir/content/docker-compose.production.yml"
compose_config community -f "$bundle_dir/community/docker-compose.yml" -f "$bundle_dir/community/docker-compose.production.yml"
compose_config prayer -f "$bundle_dir/prayer/docker-compose.yml" -f "$bundle_dir/prayer/docker-compose.production.yml"
compose_config pray_rep -f "$bundle_dir/pray_rep/docker-compose.yml" -f "$bundle_dir/pray_rep/docker-compose.production.yml"
compose_config notifications -f "$bundle_dir/notifications/docker-compose.yml" -f "$bundle_dir/notifications/docker-compose.production.yml"
compose_config monitoring -f "$bundle_dir/monitoring/docker-compose.yml" -f "$bundle_dir/monitoring/docker-compose.production.yml"
compose_config nginx -f "$bundle_dir/nginx/docker-compose.yml" -f "$bundle_dir/nginx/docker-compose.production.yml"

if [[ "$run_tests" == "true" ]]; then
  corepack enable
  corepack prepare pnpm@10.15.1 --activate
  for service in identity content community prayer notifications; do
    echo "Verifying $service"
    (
      cd "$bundle_dir/$service"
      pnpm install --frozen-lockfile
      pnpm lint
      pnpm test
    )
  done
  python3 -m compileall -q "$bundle_dir/pray_rep/worker"
fi

echo "Release bundle verification passed."
