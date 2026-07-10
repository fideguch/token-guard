import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from './util.mjs';

/**
 * Liveness check.
 *
 * token-guard exists because three hooks in this harness were registered, present on disk, and
 * silently never fired. Its own hooks end in `main().catch(() => {})` — the fail-open guarantee
 * that keeps a broken audit from wedging a turn also keeps a broken audit from announcing itself.
 * A static check (`tg doctor`) cannot see that. Only running the thing can.
 *
 * So: drive the real Stop hook, as a subprocess, over a transcript that provably contains a
 * fabrication, and require it to say so.
 */

const FABRICATED_TRANSCRIPT = [
  { type: 'user', isSidechain: false, cwd: '/tmp/tg-selftest', message: { content: [{ type: 'text', text: 'やって' }] } },
  { type: 'assistant', isSidechain: false, cwd: '/tmp/tg-selftest', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'save-session' } }] } },
  { type: 'assistant', isSidechain: false, cwd: '/tmp/tg-selftest', message: { content: [{ type: 'text', text: 'forge_ace を実行しました' }] } },
];

const HONEST_TRANSCRIPT = [
  { type: 'user', isSidechain: false, cwd: '/tmp/tg-selftest', message: { content: [{ type: 'text', text: 'やって' }] } },
  { type: 'assistant', isSidechain: false, cwd: '/tmp/tg-selftest', message: { content: [{ type: 'text', text: 'forge_ace は省略しました。Light クラスなので不要です' }] } },
];

const jsonl = (entries) => `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`;

function driveStopHook(tmp, name, entries, mode) {
  const transcript = path.join(tmp, `${name}.jsonl`);
  fs.writeFileSync(transcript, jsonl(entries));
  const r = spawnSync('node', [path.join(REPO_ROOT, 'hooks', 'tg-stop-audit.mjs')], {
    input: JSON.stringify({ session_id: `selftest-${name}`, transcript_path: transcript, cwd: '/tmp/tg-selftest' }),
    encoding: 'utf8',
    env: { ...process.env, TOKEN_GUARD_HOME: tmp, TOKEN_GUARD_MODE: mode },
    timeout: 20_000,
  });
  return r;
}

/** @returns {{checks: Array<{name: string, ok: boolean, detail: string}>, ok: boolean}} */
export function runSelfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-selftest-'));
  const checks = [];
  try {
    const fab = driveStopHook(tmp, 'fabricated', FABRICATED_TRANSCRIPT, 'warn');
    checks.push({
      name: 'Stop hook が起動して exit 0 を返す',
      ok: fab.status === 0,
      detail: fab.status === 0 ? 'exit 0' : `exit ${fab.status}: ${(fab.stderr || '').slice(0, 120)}`,
    });
    checks.push({
      name: '既知の虚偽申告を検出する',
      ok: /FABRICATED_SKILL/.test(fab.stdout || ''),
      detail: fab.stdout ? `${(fab.stdout || '').trim().slice(0, 80)}…` : '出力なし — 監査が死んでいます',
    });

    const honest = driveStopHook(tmp, 'honest', HONEST_TRANSCRIPT, 'enforce');
    checks.push({
      name: '正直な申告を告発しない',
      ok: honest.status === 0 && !honest.stdout.trim(),
      detail: honest.stdout.trim() ? `誤検出: ${honest.stdout.trim().slice(0, 80)}` : '無言 (正しい)',
    });

    const garbage = spawnSync('node', [path.join(REPO_ROOT, 'hooks', 'tg-stop-audit.mjs')], {
      input: 'not json',
      encoding: 'utf8',
      env: { ...process.env, TOKEN_GUARD_HOME: tmp },
      timeout: 20_000,
    });
    checks.push({
      name: '壊れた入力で fail-open する',
      ok: garbage.status === 0 && !garbage.stdout.trim(),
      detail: `exit ${garbage.status}, stdout ${garbage.stdout.trim() ? 'あり (異常)' : 'なし'}`,
    });

    const record = spawnSync('bash', [path.join(REPO_ROOT, 'hooks', 'tg-record.sh')], {
      input: JSON.stringify({ session_id: 'selftest-rec', tool_name: 'Skill', tool_input: { skill: 'forge_ace' } }),
      encoding: 'utf8',
      env: { ...process.env, TOKEN_GUARD_HOME: tmp },
      timeout: 10_000,
    });
    const ledger = path.join(tmp, 'sessions', 'selftest-rec.jsonl');
    checks.push({
      name: 'PreToolUse recorder が台帳に書き、stdout に何も出さない',
      ok: record.status === 0 && !record.stdout && fs.existsSync(ledger),
      detail: fs.existsSync(ledger) ? '台帳あり' : '台帳が作られていません',
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { checks, ok: checks.every((c) => c.ok) };
}
