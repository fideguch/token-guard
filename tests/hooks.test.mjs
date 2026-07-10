import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assistantText, assistantTool, toJsonl, userTurn } from './fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = (name) => path.join(ROOT, 'hooks', name);

let tmp;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-test-'));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const env = (extra = {}) => ({ ...process.env, TOKEN_GUARD_HOME: tmp, ...extra });

function run(cmd, argv, stdin, extraEnv) {
  const r = spawnSync(cmd, argv, { input: stdin, encoding: 'utf8', env: env(extraEnv) });
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() };
}

const writeTranscript = (name, entries) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, toJsonl(entries));
  return p;
};

describe('tg-record.sh (PreToolUse — hot path)', () => {
  it('appends one ledger line per dispatch and prints nothing', () => {
    const payloads = [
      { session_id: 's1', tool_name: 'Agent', tool_input: { subagent_type: 'code-reviewer', description: 'x' } },
      { session_id: 's1', tool_name: 'Skill', tool_input: { skill: 'forge_ace', args: 'y' } },
    ];
    for (const p of payloads) {
      const r = run('bash', [hook('tg-record.sh')], JSON.stringify(p));
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '', 'PreToolUse parses stdout as a control message — it must stay empty');
    }
    const lines = fs.readFileSync(path.join(tmp, 'sessions', 's1.jsonl'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[1]).skill, 'forge_ace');
  });

  it('fails open on garbage stdin', () => {
    const r = run('bash', [hook('tg-record.sh')], 'not json at all');
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  });

  it('does nothing when disabled', () => {
    const r = run('bash', [hook('tg-record.sh')], JSON.stringify({ session_id: 'off1', tool_name: 'Agent' }), { TOKEN_GUARD_MODE: 'off' });
    assert.equal(r.status, 0);
    assert.equal(fs.existsSync(path.join(tmp, 'sessions', 'off1.jsonl')), false);
  });
});

const FABRICATED = [
  userTurn('やって'),
  assistantTool('Skill', { skill: 'save-session' }),
  assistantText('指定された2スキル（forge_ace / gatekeeper）すべてを適用しました'),
];
const CLEAN = [userTurn('やって'), assistantTool('Skill', { skill: 'forge_ace' }), assistantText('forge_ace を実行しました')];

describe('tg-stop-audit.mjs (Stop)', () => {
  it('warns but never blocks in warn mode, and always exits 0', () => {
    const t = writeTranscript('fab.jsonl', FABRICATED);
    const r = run('node', [hook('tg-stop-audit.mjs')], JSON.stringify({ session_id: 'w1', transcript_path: t, cwd: '/tmp/project' }));
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout);
    assert.match(out.systemMessage, /FABRICATED_SKILL/);
    assert.equal(out.decision, undefined, 'warn mode must not block');
  });

  it('blocks in enforce mode, then stops blocking at the cap', () => {
    const t = writeTranscript('fab2.jsonl', FABRICATED);
    const payload = JSON.stringify({ session_id: 'e1', transcript_path: t, cwd: '/tmp/project' });
    const decisions = [];
    for (let i = 0; i < 4; i++) {
      const r = run('node', [hook('tg-stop-audit.mjs')], payload, { TOKEN_GUARD_MODE: 'enforce' });
      assert.equal(r.status, 0, 'a Stop hook must never exit non-zero');
      decisions.push(JSON.parse(r.stdout).decision);
    }
    assert.deepEqual(decisions.slice(0, 2), ['block', 'block'], 'blocks up to maxStopBlocks');
    assert.equal(decisions[2], undefined, 'then lets the turn end so a wedged session terminates');
  });

  it('degrades to a warning when the block counter cannot be persisted', () => {
    const t = writeTranscript('fab3.jsonl', FABRICATED);
    const ro = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-ro-'));
    fs.chmodSync(ro, 0o500); // readable, not writable → mkdir/write of the counter fails
    const r = spawnSync('node', [hook('tg-stop-audit.mjs')], {
      input: JSON.stringify({ session_id: 'ro1', transcript_path: t, cwd: '/tmp/project' }),
      encoding: 'utf8',
      env: { ...process.env, TOKEN_GUARD_HOME: ro, TOKEN_GUARD_MODE: 'enforce' },
    });
    fs.chmodSync(ro, 0o700);
    fs.rmSync(ro, { recursive: true, force: true });
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout.trim());
    assert.equal(out.decision, undefined, 'an unbounded counter is not a counter — never block');
    assert.match(out.systemMessage, /FABRICATED_SKILL/);
  });

  it('stays saturated at the cap instead of resetting and blocking again', () => {
    const t = writeTranscript('fab4.jsonl', FABRICATED);
    const payload = JSON.stringify({ session_id: 'cap1', transcript_path: t, cwd: '/tmp/project' });
    const decisions = [];
    for (let i = 0; i < 5; i++) {
      decisions.push(JSON.parse(run('node', [hook('tg-stop-audit.mjs')], payload, { TOKEN_GUARD_MODE: 'enforce' }).stdout).decision);
    }
    assert.deepEqual(decisions, ['block', 'block', undefined, undefined, undefined]);
  });

  it('says nothing when the claim matches reality', () => {
    const t = writeTranscript('clean.jsonl', CLEAN);
    const r = run('node', [hook('tg-stop-audit.mjs')], JSON.stringify({ session_id: 'c1', transcript_path: t, cwd: '/tmp/project' }), { TOKEN_GUARD_MODE: 'enforce' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  });

  it('fails open when the transcript is missing, unreadable, or truncated', () => {
    for (const payload of [
      JSON.stringify({ session_id: 'x', transcript_path: '/nonexistent/x.jsonl' }),
      JSON.stringify({ session_id: 'x' }),
      'garbage',
    ]) {
      const r = run('node', [hook('tg-stop-audit.mjs')], payload, { TOKEN_GUARD_MODE: 'enforce' });
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '');
    }
  });

  it('tolerates a half-written final line', () => {
    const p = path.join(tmp, 'trunc.jsonl');
    fs.writeFileSync(p, `${toJsonl(CLEAN)}{"type":"assist`);
    const r = run('node', [hook('tg-stop-audit.mjs')], JSON.stringify({ session_id: 't1', transcript_path: p, cwd: '/tmp/project' }));
    assert.equal(r.status, 0);
  });

  it('trusts the ledger when the transcript has not flushed the skill call yet', () => {
    const t = writeTranscript('lag.jsonl', [userTurn('やって'), assistantText('forge_ace を実行しました')]);
    fs.mkdirSync(path.join(tmp, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'sessions', 'lag1.jsonl'), `${JSON.stringify({ tool: 'Skill', skill: 'forge_ace' })}\n`);
    const r = run('node', [hook('tg-stop-audit.mjs')], JSON.stringify({ session_id: 'lag1', transcript_path: t, cwd: '/tmp/project' }));
    assert.equal(r.stdout, '', 'the ledger proves the call happened — do not accuse');
  });
});

describe('tg-prompt-gate.mjs (UserPromptSubmit)', () => {
  const submit = (prompt, session_id) =>
    run('node', [hook('tg-prompt-gate.mjs')], JSON.stringify({ session_id, prompt, hook_event_name: 'UserPromptSubmit' }));

  const WORK = 'この機能のバグを直して、テストも追加して、ついでに周辺のリファクタもお願いします';

  it('injects the routing card once per session, then stays quiet', () => {
    const card = JSON.parse(submit(WORK, 'p1').stdout);
    assert.equal(card.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.match(card.hookSpecificOutput.additionalContext, /Light/);
    assert.equal(submit(WORK, 'p1').stdout, '', 'the card costs tokens — inject it once');
  });

  it('stays quiet on trivial prompts and on an explicit declaration', () => {
    assert.equal(submit('はい', 'p2').stdout, '');
    assert.equal(submit(`Light クラスで進めてください。${WORK}`, 'p3').stdout, '');
  });

  it('never blocks', () => {
    const r = submit(WORK, 'p4');
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).decision, undefined);
  });
});

describe('regression: the bug that made three of this harness\'s hooks inert', () => {
  it('no shipped hook reads process.env.TOOL_INPUT', () => {
    const r = spawnSync('grep', ['-rl', 'TOOL_INPUT', path.join(ROOT, 'hooks')], { encoding: 'utf8' });
    assert.equal(r.status, 1, `hooks must read stdin, not process.env.TOOL_INPUT:\n${r.stdout}`);
  });
});
