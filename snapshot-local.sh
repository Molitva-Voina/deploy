#!/usr/bin/env bash
# Build an independent Git tree, including new sources but no developer metadata.
set -Eeuo pipefail
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
dest=${1:?specify a NEW output directory}
mkdir -m 700 -- "$dest"
dest=$(cd "$dest" && pwd)
tmp=$(mktemp -d)
trap 'find -P "$tmp" -depth -delete' EXIT
unset GIT_INDEX_FILE GIT_WORK_TREE GIT_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
git init -q --bare "$tmp/objects.git"
snapshot() { git --git-dir="$tmp/objects.git" --work-tree="$tmp/source" -c core.autocrlf=false --literal-pathspecs "$@"; }
repos=(deploy identity content community prayer notifications monitoring pray_rep nginx event-bus site)
for repo in "${repos[@]}"; do
  git -C "$repo" rev-parse --verify HEAD > "$tmp/$repo.base"
  git -C "$repo" ls-files -z --cached --others --exclude-standard -- . \
    ':!.idea' ':!.codebase-memory' ':!PRODUCTION_E2E_*REPORT*.md' > "$tmp/files"
  while IFS= read -r -d '' path; do
    if [[ -f "$repo/$path" || -L "$repo/$path" ]]; then printf '%s\0' "$repo/$path"; fi
  done < "$tmp/files" >> "$tmp/paths"
done
find parity/{README.md,legacy-php.Dockerfile,.nvmrc,package.json,pnpm-lock.yaml,src,tests} -type f -print0 >> "$tmp/paths"
while IFS= read -r -d '' path; do
  case "/$path" in
    */.env.example|*/.env.prod.example|*/.env.production.example|*/secrets/README.md) ;;
    */.env|*/.env.*|*.key|*.pem|*.pfx|*/secrets/*|*/node_modules/*|*/.ssh/*|*/state/*)
      echo "Unsafe release input $path" >&2; exit 1 ;;
  esac
  [[ ! -L "$path" ]] || { echo "Unexpected symlink $path" >&2; exit 1; }
done < "$tmp/paths"
mkdir "$tmp/source"
tar --no-recursion -cf - --null -T "$tmp/paths" | tar -xf - -C "$tmp/source"
cd "$tmp/source"
snapshot add -f -- .
cd "$root"
tree=$(snapshot write-tree)
printf '# component source_HEAD snapshot_tree\n' > "$dest/manifest.txt"
for repo in "${repos[@]}" parity; do
  base=-
  if [[ "$repo" != parity ]]; then
    base=$(cat "$tmp/$repo.base")
    [[ $(git -C "$repo" rev-parse HEAD) == "$base" ]] || exit 1
  fi
  sub=$(snapshot rev-parse --verify "$tree:$repo")
  printf '%s %s %s\n' "$repo" "$base" "$sub" >> "$dest/manifest.txt"
done
# Embed source IDs after computing the per-component trees to avoid self-reference.
cp "$dest/manifest.txt" "$tmp/source/deploy/release-manifest.txt"
(cd "$tmp/source" && snapshot add -f -- deploy/release-manifest.txt)
tree=$(snapshot write-tree)
snapshot archive --format=tar --mtime=2000-01-01T00:00:00Z "$tree" | gzip -n > "$dest/$tree.tar.gz"
cd "$dest"
sha256sum "$tree.tar.gz" manifest.txt > SHA256SUMS
sha256sum -c SHA256SUMS
mkdir bundle
tar -xzf "$tree.tar.gz" -C bundle
printf 'Git tree %s\n' "$tree"
