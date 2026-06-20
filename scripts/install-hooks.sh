#!/usr/bin/env bash
# install-hooks.sh — OPTIONAL real-time capture top-up.
#
# Capture's primary mechanism is the reflog scanner (scripts/scan-git.mjs), run by the
# daily consolidation. It needs NO hooks and touches nothing in your repos. These hooks
# only make capture *immediate* instead of next-scan.
#
# IMPORTANT — husky-safe: many repos set core.hooksPath to a VERSION-CONTROLLED dir
# (e.g. .husky). We must NOT write there (it would be committed) and .git/hooks would not
# fire anyway. This script therefore installs ONLY into repos that still use the default
# .git/hooks path, and SKIPS the rest with a notice (the daily scan still covers them).
#
# Usage:
#   scripts/install-hooks.sh          # install into eligible watched repos
#   scripts/install-hooks.sh --remove # uninstall the brain's hooks
set -euo pipefail

VAULT="$(cd "$(dirname "$0")/.." && pwd)"
REMOVE="${1:-}"
MARK="# >>> second-brain hook >>>"

# Ask the resolver (Node) for the list of git source paths.
mapfile -t REPOS < <(node --input-type=module -e '
  import { resolveGitSources } from "'"$VAULT"'/scripts/lib/config.mjs";
  for (const s of resolveGitSources()) console.log(s.path);
')

install_one() {
  local repo="$1" hook="$2"
  local dir="$repo/.git/hooks"
  mkdir -p "$dir"
  local f="$dir/$hook"
  if [ -f "$f" ] && ! grep -q "$MARK" "$f"; then
    # respect a pre-existing hook: append our block, keep theirs
    printf '\n%s\n%s\n%s\n' "$MARK" \
      "node \"$VAULT/scripts/scan-git.mjs\" --only \"$repo\" --quiet >/dev/null 2>&1 || true" \
      "# <<< second-brain hook <<<" >> "$f"
  elif [ ! -f "$f" ]; then
    printf '#!/usr/bin/env bash\n%s\nnode "%s/scripts/scan-git.mjs" --only "%s" --quiet >/dev/null 2>&1 || true\n# <<< second-brain hook <<<\n' \
      "$MARK" "$VAULT" "$repo" > "$f"
    chmod +x "$f"
  fi
}

remove_one() {
  local repo="$1" hook="$2"
  local f="$repo/.git/hooks/$hook"
  [ -f "$f" ] || return 0
  # delete from the marker to end-marker (portable: rewrite without our block)
  if grep -q "$MARK" "$f"; then
    awk 'BEGIN{skip=0} /# >>> second-brain hook >>>/{skip=1} skip==0{print} /# <<< second-brain hook <<</{skip=0}' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  fi
}

eligible=0; skipped=0
for repo in "${REPOS[@]}"; do
  hp="$(git -C "$repo" config core.hooksPath 2>/dev/null || true)"
  if [ -n "$hp" ]; then
    echo "skip  $repo  (core.hooksPath=$hp — likely husky/tracked; daily scan covers it)"
    skipped=$((skipped+1)); continue
  fi
  for hook in post-commit post-merge post-checkout; do
    if [ "$REMOVE" = "--remove" ]; then remove_one "$repo" "$hook"; else install_one "$repo" "$hook"; fi
  done
  if [ "$REMOVE" = "--remove" ]; then echo "removed hooks: $repo"; else echo "installed: $repo"; fi
  eligible=$((eligible+1))
done

echo
echo "done — ${eligible} repo(s) processed, ${skipped} skipped (covered by the daily reflog scan)."
