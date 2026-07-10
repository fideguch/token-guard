#!/usr/bin/env bash
# Remove token-guard's hooks from settings.json and drop the skill symlink.
# State under ~/.claude/token-guard/ is left in place; delete it by hand if you want it gone.
set -euo pipefail

CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
SETTINGS="$CLAUDE_DIR/settings.json"
SKILL_LINK="$CLAUDE_DIR/skills/token-guard"

command -v jq >/dev/null 2>&1 || { echo "error: jq is required" >&2; exit 1; }
[ -f "$SETTINGS" ] || { echo "no settings.json at $SETTINGS"; exit 0; }

REAL="$SETTINGS"
[ -L "$SETTINGS" ] && REAL="$(cd "$(dirname "$SETTINGS")" && cd "$(dirname "$(readlink "$SETTINGS")")" && pwd)/$(basename "$(readlink "$SETTINGS")")"

BACKUP="$REAL.token-guard-backup.$(date +%Y%m%d%H%M%S)"
cp "$REAL" "$BACKUP"
echo "backup: $BACKUP"

jq '
  def is_tg: (.command // "") | test("token-guard|tg-(record|stop-audit|prompt-gate|session-start)");
  .hooks |= ( with_entries(
      .value |= ( map(.hooks |= map(select(is_tg | not)))
                | map(select((.hooks | length) > 0)) )
    ) | with_entries(select((.value | length) > 0)) )
' "$REAL" > "$REAL.tmp"

jq -e . >/dev/null <"$REAL.tmp" || { echo "error: refusing to write invalid JSON" >&2; rm -f "$REAL.tmp"; exit 1; }
cat "$REAL.tmp" > "$REAL"
rm -f "$REAL.tmp"
echo "settings: token-guard hooks removed from $REAL"

if [ -L "$SKILL_LINK" ]; then
  rm "$SKILL_LINK"
  echo "skill: removed $SKILL_LINK"
fi
