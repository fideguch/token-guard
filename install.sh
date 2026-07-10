#!/usr/bin/env bash
# token-guard installer.
#
# Does nothing by default. `--apply` is the only thing that writes, and even then it takes a
# timestamped backup first and writes through any symlink rather than replacing it (this user's
# settings.json is a symlink into a dotfiles repo; `mv` would silently break it).
#
#   ./install.sh              preview the merged settings.json
#   ./install.sh --apply      back up, merge hooks, symlink the skill
#   ./install.sh --skill-only symlink the skill, register no hooks
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
SETTINGS="$CLAUDE_DIR/settings.json"
SKILL_LINK="$CLAUDE_DIR/skills/token-guard"

APPLY=0
SKILL_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    --skill-only) SKILL_ONLY=1; APPLY=1 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done

for dep in jq node; do
  command -v "$dep" >/dev/null 2>&1 || { echo "error: $dep is required" >&2; exit 1; }
done

link_skill() {
  mkdir -p "$CLAUDE_DIR/skills"
  if [ -L "$SKILL_LINK" ] && [ "$(readlink "$SKILL_LINK")" = "$ROOT" ]; then
    echo "skill: already linked → $SKILL_LINK"
  elif [ -e "$SKILL_LINK" ]; then
    echo "skill: $SKILL_LINK already exists and is not our symlink — leaving it alone" >&2
  else
    ln -s "$ROOT" "$SKILL_LINK"
    echo "skill: linked $SKILL_LINK → $ROOT"
  fi
}

# Idempotent: drop any previous token-guard hook entries, then append the current ones.
merge_settings() {
  local base="$1"
  local additions
  additions="$(sed "s#__TG_ROOT__#$ROOT#g" "$ROOT/config/settings.hooks.json")"

  jq -n --argjson base "$base" --argjson add "$additions" '
    def is_tg: (.command // "") | test("token-guard|tg-(record|stop-audit|prompt-gate|session-start)");
    def strip_tg:
      with_entries(
        .value |= ( map(.hooks |= map(select(is_tg | not)))
                  | map(select((.hooks | length) > 0)) )
      ) | with_entries(select((.value | length) > 0));

    ($base.hooks // {} | strip_tg) as $clean
    | $base
    | .hooks = ( reduce ($add.hooks | to_entries[]) as $e
                   ($clean; .[$e.key] = ((.[$e.key] // []) + $e.value)) )
  '
}

if [ ! -f "$SETTINGS" ]; then
  echo "settings.json not found at $SETTINGS — creating a minimal one." >&2
  BASE='{}'
else
  BASE="$(cat "$SETTINGS")"
  jq -e . >/dev/null 2>&1 <<<"$BASE" || { echo "error: $SETTINGS is not valid JSON" >&2; exit 1; }
fi

if [ "$SKILL_ONLY" = 1 ]; then
  link_skill
  echo
  echo "hooks was not registered. Run './install.sh --apply' when you want the audit hooks."
  exit 0
fi

MERGED="$(merge_settings "$BASE")"

if [ "$APPLY" = 0 ]; then
  echo "=== DRY RUN — nothing was written ==="
  echo "target: $SETTINGS"
  echo
  echo "hooks that would be registered:"
  jq -r '.hooks | to_entries[] | .key as $e | .value[] | .hooks[] | select((.command//"") | test("tg-")) | "  \($e)  \(.command)"' <<<"$MERGED"
  echo
  echo "existing hook count: $(jq '[.hooks[]?[]?.hooks[]?] | length' <<<"$BASE")  →  after merge: $(jq '[.hooks[]?[]?.hooks[]?] | length' <<<"$MERGED")"
  echo
  echo "Run './install.sh --apply' to write. A timestamped backup is taken first."
  exit 0
fi

# Resolve symlinks so we edit the real file in place and keep the link intact.
REAL="$SETTINGS"
if [ -L "$SETTINGS" ]; then
  REAL="$(cd "$(dirname "$SETTINGS")" && cd "$(dirname "$(readlink "$SETTINGS")")" && pwd)/$(basename "$(readlink "$SETTINGS")")"
  echo "note: $SETTINGS is a symlink → $REAL (writing through it)"
fi

BACKUP="$REAL.token-guard-backup.$(date +%Y%m%d%H%M%S)"
if [ -f "$REAL" ]; then
  cp "$REAL" "$BACKUP"
  echo "backup: $BACKUP"
fi

mkdir -p "$(dirname "$REAL")"
printf '%s\n' "$MERGED" > "$REAL.tmp"
jq -e . >/dev/null <"$REAL.tmp" || { echo "error: refusing to write invalid JSON" >&2; rm -f "$REAL.tmp"; exit 1; }
cat "$REAL.tmp" > "$REAL"   # not `mv` — preserves the symlink target and its inode
rm -f "$REAL.tmp"
echo "settings: hooks registered in $REAL"

link_skill

echo
echo "done. verify with:"
echo "  node $ROOT/bin/tg doctor"
echo
echo "mode is 'warn' (report only). To make the Stop hook block on fabrication:"
echo "  echo '{\"mode\":\"enforce\"}' > $CLAUDE_DIR/token-guard/config.json"
