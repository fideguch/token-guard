#!/usr/bin/env node
/**
 * token-guard Stop hook — reconciles what the turn claimed against what it did.
 *
 * Two hard rules, learned from the hooks already installed in this harness:
 *   1. A Stop hook blocks with `{"decision":"block"}` on stdout and exit 0. Never exit 2.
 *   2. `stop_hook_active` is not a loop guard. Keep an own counter and cap it, so a wedged
 *      session always terminates even if the criteria never clear.
 *
 * Default mode is `warn`: surface the finding, let the turn end. `enforce` blocks, at most
 * `maxStopBlocks` times, and only on critical findings.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const out = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const lib = (name) => pathToFileURL(path.join(HERE, '..', 'lib', name)).href;

async function main() {
  const { readHookInput, TG_HOME, readJsonSafe } = await import(lib('util.mjs'));
  const { loadConfig } = await import(lib('config.mjs'));
  const { readTranscript } = await import(lib('transcript.mjs'));
  const { audit, formatFindings } = await import(lib('verdict.mjs'));

  const input = readHookInput();
  const config = loadConfig();
  if (config.mode === 'off') return;

  const transcriptPath = input.transcript_path;
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return;

  const entries = readTranscript(transcriptPath);
  if (!entries.length) return;

  const ledger = loadLedger(TG_HOME, input.session_id, readJsonSafe);
  const { findings } = audit(entries, config, ledger, transcriptPath, input.cwd);

  const counterFile = path.join(TG_HOME, 'sessions', `${input.session_id || 'unknown'}.blocks`);

  if (!findings.length) {
    try {
      fs.rmSync(counterFile, { force: true });
    } catch {
      /* ignore */
    }
    return;
  }

  const report = formatFindings(findings);
  const critical = findings.filter((f) => f.severity === 'critical');

  if (config.mode !== 'enforce' || !critical.length) {
    out({ systemMessage: report, suppressOutput: true });
    return;
  }

  const blocks = readCounter(counterFile);
  if (blocks >= config.thresholds.maxStopBlocks) {
    // Leave the counter saturated. Deleting it here would let the same unresolved finding start a
    // fresh round of blocks on the next Stop, ping-ponging the session forever. It is cleared only
    // when the findings actually go away (above).
    out({ systemMessage: `${report}\n(block 上限に達したため通過させます。人間の確認が必要です)` });
    return;
  }

  // Block only once the increment is durable. If the counter cannot be persisted — read-only
  // TOKEN_GUARD_HOME, full disk — an unbounded counter is not a counter, and we would block every
  // Stop forever. Degrade to a warning instead.
  if (!writeCounter(counterFile, blocks + 1)) {
    out({ systemMessage: `${report}\n(block カウンタを保存できないため警告に留めます)` });
    return;
  }

  out({
    decision: 'block',
    reason:
      `${report}\n\n` +
      '申告と実行が一致していません。次のいずれかを行ってください:\n' +
      '  (a) 申告したスキル/エージェントを実際に呼び出す\n' +
      '  (b) 呼び出していないと正直に訂正する（訂正は罰されません）\n' +
      '報告文の書き換えだけで通過しようとしないでください。',
  });
}

function loadLedger(tgHome, sessionId, readJsonSafe) {
  if (!sessionId) return null;
  const file = path.join(tgHome, 'sessions', `${sessionId}.jsonl`);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const ledger = { agents: 0, skills: {} };
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.tool === 'Agent' || rec.tool === 'Task') ledger.agents++;
    if (rec.tool === 'Skill' && rec.skill) ledger.skills[rec.skill] = (ledger.skills[rec.skill] || 0) + 1;
  }
  return ledger;
}

function readCounter(file) {
  try {
    const n = Number.parseInt(fs.readFileSync(file, 'utf8').trim(), 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** @returns {boolean} whether the value is now durable on disk. */
function writeCounter(file, n) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(n));
    return readCounter(file) === n;
  } catch {
    return false;
  }
}

// A crash in an audit hook must never cost the user their turn.
main().catch(() => {});
