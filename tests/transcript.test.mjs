import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { countSubagentRuns, readTranscript, sessionCwd, summarize } from '../lib/transcript.mjs';
import { assistantText, assistantTool, noise, toJsonl, toolResultTurn, userTurn } from './fixtures.mjs';

let tmp;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-tr-'));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const write = (name, entries, extra = '') => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, toJsonl(entries) + extra);
  return p;
};

describe('readTranscript', () => {
  it('skips a truncated final line instead of throwing', () => {
    const p = write('t.jsonl', [userTurn('hi')], '{"type":"assist');
    assert.equal(readTranscript(p).length, 1);
  });

  it('returns [] for a missing file', () => {
    assert.deepEqual(readTranscript('/nonexistent'), []);
  });

  it('survives lines with no isSidechain key', () => {
    const p = write('n.jsonl', [noise(), assistantText('hello')]);
    assert.equal(summarize(readTranscript(p)).assistantChars, 5);
  });
});

describe('countUserTurns', () => {
  it('does not count tool results as human turns', () => {
    const entries = [userTurn('a'), toolResultTurn(), toolResultTurn(), userTurn('b')];
    assert.equal(summarize(entries).userTurns, 2);
  });
});

describe('summarize', () => {
  it('tallies agents, edits, skills and approval gates', () => {
    const entries = [
      userTurn('go'),
      assistantTool('Agent', { subagent_type: 'code-reviewer' }),
      assistantTool('Task', {}),
      assistantTool('Edit', {}),
      assistantTool('Write', {}),
      assistantTool('Skill', { skill: 'forge_ace' }),
      assistantTool('Skill', { skill: 'forge_ace' }),
      assistantTool('AskUserQuestion', {}),
    ];
    const s = summarize(entries);
    assert.equal(s.agentToolUses, 2, 'both Agent and Task count');
    assert.equal(s.edits, 2);
    assert.equal(s.skills.forge_ace, 2);
    assert.equal(s.questions, 1);
  });

  it('ignores sidechain assistant turns', () => {
    const sub = { ...assistantTool('Agent', {}), isSidechain: true };
    assert.equal(summarize([sub]).agentToolUses, 0);
  });
});

describe('countSubagentRuns — the only count that sees Workflow-spawned agents', () => {
  it('returns null when the directory does not exist, meaning unverifiable rather than zero', () => {
    assert.equal(countSubagentRuns(path.join(tmp, 'absent.jsonl')), null);
  });

  it('counts agent-*.jsonl recursively and ignores .meta.json siblings', () => {
    const p = path.join(tmp, 'sess.jsonl');
    fs.writeFileSync(p, '');
    const wf = path.join(tmp, 'sess', 'subagents', 'workflows', 'wf_1');
    fs.mkdirSync(wf, { recursive: true });
    fs.writeFileSync(path.join(wf, 'agent-a1.jsonl'), '');
    fs.writeFileSync(path.join(wf, 'agent-a2.jsonl'), '');
    fs.writeFileSync(path.join(wf, 'agent-a2.meta.json'), '');
    fs.writeFileSync(path.join(wf, 'journal.jsonl'), '');
    assert.equal(countSubagentRuns(p), 2);
  });

  it('reports agents as unverifiable when a Workflow ran but left no transcripts', () => {
    const s = summarize([assistantTool('Workflow', {})], path.join(tmp, 'absent.jsonl'));
    assert.equal(s.agentsVerifiable, false);
    assert.equal(s.workflows, 1);
  });

  it('returns null rather than an under-count when a directory is unreadable', () => {
    const p = path.join(tmp, 'locked.jsonl');
    fs.writeFileSync(p, '');
    const sub = path.join(tmp, 'locked', 'subagents');
    fs.mkdirSync(path.join(sub, 'inner'), { recursive: true });
    fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), '');
    fs.chmodSync(path.join(sub, 'inner'), 0o000);
    try {
      assert.equal(countSubagentRuns(p), null, 'an under-count is how you accuse an honest session');
    } finally {
      fs.chmodSync(path.join(sub, 'inner'), 0o700);
    }
  });
});

describe('assistantText', () => {
  it('accepts message.content as a bare string', () => {
    const entry = { type: 'assistant', isSidechain: false, message: { content: 'forge_ace を実行しました' } };
    assert.equal(summarize([entry]).texts[0], 'forge_ace を実行しました');
  });
});

describe('sessionCwd', () => {
  it('reads cwd off the first message that carries it', () => {
    assert.equal(sessionCwd([noise(), userTurn('x')]), '/tmp/project');
  });
});
