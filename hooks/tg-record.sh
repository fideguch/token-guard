#!/usr/bin/env bash
# token-guard PreToolUse recorder — matcher: Agent|Task|Skill
#
# Appends one line per dispatch to an independent ledger. This runs on the hot path of every
# agent and skill call, so it does nothing else: no validation, no blocking, no stdout.
# PreToolUse treats stdout as a JSON control message, so printing anything here would be a bug.
#
# The Stop audit treats the transcript as authoritative and this ledger as a cross-check, which
# is what catches the case where the transcript has not been flushed for the final turn.
set -uo pipefail

command -v jq >/dev/null 2>&1 || exit 0

input=$(cat 2>/dev/null) || exit 0
[ -n "$input" ] || exit 0

[ "${TOKEN_GUARD_MODE:-warn}" = "off" ] && exit 0

TG_HOME="${TOKEN_GUARD_HOME:-$HOME/.claude/token-guard}"
session=$(printf '%s' "$input" | jq -r '.session_id // "unknown"' 2>/dev/null) || exit 0
tool=$(printf '%s' "$input" | jq -r '.tool_name // ""' 2>/dev/null) || exit 0
[ -n "$tool" ] || exit 0

skill=$(printf '%s' "$input" | jq -r '.tool_input.skill // ""' 2>/dev/null)
agent_type=$(printf '%s' "$input" | jq -r '.tool_input.subagent_type // ""' 2>/dev/null)

mkdir -p "$TG_HOME/sessions" 2>/dev/null || exit 0
jq -nc --arg tool "$tool" --arg skill "$skill" --arg at "$agent_type" \
  '{ts: now|floor, tool: $tool, skill: $skill, agent_type: $at}' \
  >> "$TG_HOME/sessions/$session.jsonl" 2>/dev/null

exit 0
