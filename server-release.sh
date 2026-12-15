#!/usr/bin/env bash
set -Eeuo pipefail

release_id="${1:?release id is required}"
deploy_root="${2:-/opt/molitva}"
mode="${3:-all}"

[[ "$release_id" =~ ^[0-9]+-[0-9]+$ ]] || {
  echo "Invalid release id: $release_id" >&2
  exit 2
}
[[ "$deploy_root" =~ ^/[A-Za-z0-9._/-]+$ && "$deploy_root" != *..* ]] || {
  echo "Invalid deployment root: $deploy_root" >&2
  exit 2
}
[[ "$mode" == "all" || "$mode" == "core" ]] || {
  echo "Mode must be all or core" >&2
  exit 2
}

for command in bash docker node sha256sum tar flock grep stat readlink; do
  command -v "$command" >/dev/null 2>&1 || {
    echo "Required command is not installed: $command" >&2
    exit 1
  }
done
docker compose version >/dev/null
compose_version="$(docker compose version --short)"
if ! node -e '
  const value = process.argv[1].replace(/^v/, "").split(/[.-]/).map(Number);
  process.exit(value[0] > 2 || (value[0] === 2 && value[1] >= 24) ? 0 : 1);
' "$compose_version"; then
  echo "Docker Compose 2.24 or newer is required; found $compose_version" >&2
  exit 1
fi
node_major="$(node -p "process.versions.node.split('.')[0]")"
node_minor="$(node -p "process.versions.node.split('.')[1]")"
if (( node_major < 22 || (node_major == 22 && node_minor < 14) )); then
  echo "Node.js 22.14 or newer is required; found $(node --version)" >&2
  exit 1
fi

staging_dir="$deploy_root/staging"
releases_dir="$deploy_root/releases"
config_dir="$deploy_root/config"
state_dir="$deploy_root/state"
archive_name="molitva-$release_id.tar.gz"
checksum_name="$archive_name.sha256"
archive="$staging_dir/$archive_name"
checksum="$staging_dir/$checksum_name"
release_dir="$releases_dir/$release_id"
env_file="$config_dir/.env.prod"

mkdir -p "$staging_dir" "$releases_dir" "$config_dir" "$state_dir"
exec 9>"$state_dir/deploy.lock"
if ! flock -n 9; then
  echo "Another deployment is currently running" >&2
  exit 1
fi

cleanup() {
  local status=$?
  rm -f "$archive" "$checksum" "$staging_dir/server-release-$release_id.sh"
  if (( status != 0 )) && [[ "${created_release:-}" == yes ]]; then
    if [[ -f "$RELEASE_INVENTORY/before.json" ]]; then
      node "$release_dir/deploy/release-state.mjs" "$RELEASE_INVENTORY" failed all "$inventory_mode" || echo "Cannot finish inventory" >&2
    fi
    printf 'failed (exit %s)\n' "$status" > "$release_dir/DEPLOYMENT_STATUS"
  fi
  return "$status"
}
trap cleanup EXIT

[[ -f "$archive" && -f "$checksum" ]] || {
  echo "Release archive or checksum is missing in $staging_dir" >&2
  exit 1
}

(
  cd "$staging_dir"
  sha256sum --strict --check "$checksum_name"
)

if tar -tzf "$archive" | grep -E '(^/|(^|/)\.\.(/|$))' >/dev/null; then
  echo "Release archive contains an unsafe path" >&2
  exit 1
fi
if [[ -e "$release_dir" ]]; then
  echo "Release directory already exists: $release_dir" >&2
  exit 1
fi

mkdir "$release_dir"
created_release=yes
export RELEASE_INVENTORY="$state_dir/release-$release_id"
inventory_mode=all
if [[ "$mode" == "core" ]]; then inventory_mode=--core; fi
tar --no-same-owner --no-same-permissions -xzf "$archive" -C "$release_dir"

for required in deploy/deploy.sh deploy/preflight.mjs deploy/smoke-test.mjs deploy/release-state.mjs deploy/release-manifest.txt; do
  [[ -f "$release_dir/$required" ]] || {
    echo "Extracted release is missing $required" >&2
    exit 1
  }
done
[[ -f "$env_file" ]] || {
  echo "Server configuration is missing: $env_file" >&2
  echo "Create it from deploy/.env.prod.example before the first deployment." >&2
  exit 1
}

env_mode="$(stat -c '%a' "$env_file")"
env_permissions=$((8#$env_mode))
if (( env_permissions & 0037 )); then
  echo "$env_file permissions are too broad ($env_mode); use chmod 600 or 640" >&2
  exit 1
fi

printf 'deploying\n' > "$release_dir/DEPLOYMENT_STATUS"
deploy_args=("$env_file")
smoke_args=("$env_file")
if [[ "$mode" == "core" ]]; then
  deploy_args+=(--core)
  smoke_args+=(--core)
fi

echo "Deploying release $release_id in $mode mode"
bash "$release_dir/deploy/deploy.sh" "${deploy_args[@]}"
node "$release_dir/deploy/smoke-test.mjs" "${smoke_args[@]}"

node "$release_dir/deploy/release-state.mjs" "$RELEASE_INVENTORY" verified all "$inventory_mode"
previous_target=""
if [[ -L "$deploy_root/current" ]]; then
  previous_target="$(readlink -f "$deploy_root/current")"
fi
if [[ -n "$previous_target" && "$previous_target" != "$release_dir" ]]; then
  previous_link="$deploy_root/.previous-$release_id"
  ln -s "$previous_target" "$previous_link"
  mv -Tf "$previous_link" "$deploy_root/previous"
fi

current_link="$deploy_root/.current-$release_id"
ln -s "$release_dir" "$current_link"
mv -Tf "$current_link" "$deploy_root/current"
printf 'active\n' > "$release_dir/DEPLOYMENT_STATUS"

echo "Release $release_id is active"
cat "$release_dir/deploy/release-manifest.txt"
