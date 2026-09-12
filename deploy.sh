#!/usr/bin/env bash
set -Eeuo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="${1:-$root_dir/deploy/.env.prod}"
mode="${2:-all}"
if [[ "$mode" != "all" && "$mode" != "--core" ]]; then
  echo "Usage: $0 [env-file] [--core]" >&2
  exit 2
fi

for command in node docker; do
  command -v "$command" >/dev/null 2>&1 || {
    echo "Required command is not installed: $command" >&2
    exit 1
  }
done
docker compose version >/dev/null

preflight_args=("$env_file")
if [[ "$mode" == "--core" ]]; then
  preflight_args+=(--skip-monitoring)
fi
node "$root_dir/deploy/preflight.mjs" "${preflight_args[@]}"
docker network inspect molitva-backend >/dev/null 2>&1 || docker network create molitva-backend
docker network inspect molitva-admin >/dev/null 2>&1 || docker network create --subnet 172.30.0.0/24 molitva-admin

compose_up() {
  local directory="$1"
  shift
  docker compose --env-file "$env_file" --project-directory "$root_dir/$directory" "$@" up -d --build --remove-orphans
}

event_bus=(
  docker compose --env-file "$env_file"
  --project-directory "$root_dir/event-bus"
  -f "$root_dir/event-bus/docker-compose.production.example.yml"
)
"${event_bus[@]}" up -d --wait --wait-timeout 180 rabbitmq
"${event_bus[@]}" run --rm rabbitmq-bootstrap
compose_up identity -f "$root_dir/identity/docker-compose.yml" -f "$root_dir/identity/docker-compose.production.yml"
compose_up content -f "$root_dir/content/docker-compose.yml" -f "$root_dir/content/docker-compose.production.yml"
compose_up community -f "$root_dir/community/docker-compose.yml" -f "$root_dir/community/docker-compose.production.yml"
compose_up notifications -f "$root_dir/notifications/docker-compose.yml" -f "$root_dir/notifications/docker-compose.production.yml"
compose_up prayer -f "$root_dir/prayer/docker-compose.yml" -f "$root_dir/prayer/docker-compose.production.yml"
compose_up pray_rep -f "$root_dir/pray_rep/docker-compose.yml" -f "$root_dir/pray_rep/docker-compose.production.yml"
if [[ "$mode" != "--core" ]]; then
  compose_up monitoring -f "$root_dir/monitoring/docker-compose.yml" -f "$root_dir/monitoring/docker-compose.production.yml"
fi
compose_up nginx -f "$root_dir/nginx/docker-compose.yml" -f "$root_dir/nginx/docker-compose.production.yml"

docker compose --env-file "$env_file" --project-directory "$root_dir/nginx" \
  -f "$root_dir/nginx/docker-compose.yml" -f "$root_dir/nginx/docker-compose.production.yml" ps
