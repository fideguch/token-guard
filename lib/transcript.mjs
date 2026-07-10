import fs from 'node:fs';
import path from 'node:path';

/**
 * Claude Code writes one JSON object per line to ~/.claude/projects/<slug>/<sessionId>.jsonl.
 * Verified against live transcripts (CC 2.1.x):
 *   - assistant lines: {type:"assistant", isSidechain:false, message:{content:[...]}}
 *   - message.content is ALWAYS an array for assistant turns
 *   - the subagent tool is named "Agent" (older builds: "Task")
 *   - skill invocations are {type:"tool_use", name:"Skill", input:{skill, args}}
 *   - a "user" line carrying a tool_result block is a tool response, not a human turn
 * Non-message lines (summaries, file-history snapshots) have no `isSidechain` key at all,
 * so never test it with `//` — jq and JS both treat `false` as absent under that operator.
 */

export const AGENT_TOOL_NAMES = new Set(['Agent', 'Task']);
export const EDIT_TOOL_NAMES = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);

/** Parse tolerantly: a live transcript's final line may be half-written. */
export function readTranscript(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const entries = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // truncated or corrupt line — skip it rather than fail the whole audit
    }
  }
  return entries;
}

const isMainChainAssistant = (e) => e?.type === 'assistant' && e.isSidechain !== true;

/** Every message line carries the project cwd. The Stop hook gets it on stdin; the CLI does not. */
export function sessionCwd(entries) {
  for (const e of entries) {
    if (typeof e?.cwd === 'string' && e.cwd) return e.cwd;
  }
  return null;
}

function* toolUses(entries) {
  for (const e of entries) {
    if (!isMainChainAssistant(e)) continue;
    const content = e.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'tool_use') yield block;
    }
  }
}

/**
 * A human turn is a `user` line whose content is not purely tool results.
 * Without this filter every tool call inflates the turn count ~10x and
 * paste-theater detection fires on healthy sessions.
 */
export function countUserTurns(entries) {
  let n = 0;
  for (const e of entries) {
    if (e?.type !== 'user' || e.isSidechain === true) continue;
    const content = e.message?.content;
    if (Array.isArray(content) && content.every((b) => b?.type === 'tool_result')) continue;
    if (Array.isArray(content) && content.length === 0) continue;
    n++;
  }
  return n;
}

export function assistantText(entries) {
  const out = [];
  for (const e of entries) {
    if (!isMainChainAssistant(e)) continue;
    const content = e.message?.content;
    // Assistant content is an array in every transcript observed, but a bare string is legal in
    // the Anthropic message schema. Dropping it would silently blind the audit to a claim.
    if (typeof content === 'string') {
      out.push(content);
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string') out.push(block.text);
    }
  }
  return out;
}

/**
 * Every agent that actually ran leaves an `agent-<id>.jsonl` beside the transcript, under
 * `<transcript-dir>/<sessionId>/subagents/`. This is the only reliable total: the Workflow tool
 * spawns agents that never appear as an `Agent` tool_use in the main chain. Verified against
 * sessions where Agent tool_use == subagent files (3/3, 4/4) and where Workflow ran (0 tool_use,
 * 268 files).
 *
 * @returns {number|null} null when the directory does not exist — meaning "unverifiable", not "zero".
 */
const MAX_DEPTH = 8;
const MAX_ENTRIES = 100_000;

export function countSubagentRuns(transcriptPath) {
  if (!transcriptPath) return null;
  const root = path.join(
    path.dirname(transcriptPath),
    path.basename(transcriptPath, '.jsonl'),
    'subagents',
  );
  if (!fs.existsSync(root)) return null;

  // Iterative, depth-capped, and honest about failure. A partial count would understate how many
  // agents ran, and understating is how you accuse an honest session of inventing them. If any
  // directory is unreadable or the tree is implausibly large, report "unverifiable" instead.
  let n = 0;
  let seen = 0;
  const stack = [[root, 0]];
  while (stack.length) {
    const [dir, depth] = stack.pop();
    if (depth > MAX_DEPTH) return null;
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const item of items) {
      if (++seen > MAX_ENTRIES) return null;
      // isDirectory() is false for symlinks, so a symlink loop cannot be walked into.
      if (item.isDirectory()) stack.push([path.join(dir, item.name), depth + 1]);
      else if (/^agent-.*\.jsonl$/.test(item.name)) n++;
    }
  }
  return n;
}

export function summarize(entries, transcriptPath = null) {
  const byTool = Object.create(null);
  const skills = Object.create(null);
  let agents = 0;
  let edits = 0;
  let questions = 0;

  for (const block of toolUses(entries)) {
    const name = block.name || '(unknown)';
    byTool[name] = (byTool[name] || 0) + 1;
    if (AGENT_TOOL_NAMES.has(name)) agents++;
    if (EDIT_TOOL_NAMES.has(name)) edits++;
    if (name === 'AskUserQuestion') questions++;
    if (name === 'Skill') {
      const skill = block.input?.skill;
      if (typeof skill === 'string' && skill) skills[skill] = (skills[skill] || 0) + 1;
    }
  }

  const texts = assistantText(entries);
  const subagentRuns = countSubagentRuns(transcriptPath);
  const workflows = byTool.Workflow || 0;

  return {
    /** Direct `Agent` tool calls in the main chain. */
    agentToolUses: agents,
    /** Agent transcripts on disk — includes Workflow-spawned agents. null = unverifiable. */
    subagentRuns,
    /** Best available total. */
    agents: subagentRuns === null ? agents : Math.max(agents, subagentRuns),
    /** A Workflow with no on-disk agent transcripts means we cannot count its agents at all. */
    agentsVerifiable: subagentRuns !== null || workflows === 0,
    workflows,
    edits,
    questions,
    skills,
    byTool,
    userTurns: countUserTurns(entries),
    assistantChars: texts.reduce((n, t) => n + t.length, 0),
    texts,
  };
}
