#!/usr/bin/env bash
# Sourced by the per-service release under deploy.lock, after staging its checkout.
inventory="$deploy_root/state/$service-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
inventory_tool="$deploy_root/state/release-state.mjs"
snapshot_service() {
  node "$inventory_tool" "$inventory" "$1" "$service" --single
}
service_exit() {
  local status=$?
  trap - EXIT
  if (( status != 0 )); then
    snapshot_service failed || echo "Incomplete release inventory at $inventory" >&2
    if declare -F service_failure >/dev/null; then service_failure "$status" || true; fi
  fi
  exit "$status"
}
snapshot_service before
trap service_exit EXIT
