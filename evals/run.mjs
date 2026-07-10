#!/usr/bin/env node
/**
 * Eval harness. Two suites, both dependency-free:
 *
 *   Track A — the claim detector as a pure function (evals/cases/claims.json)
 *   Track B — audit() over whole synthetic sessions (evals/cases/sessions.json)
 *
 * Track B carries the metric that actually matters: the **false-accusation rate on honest
 * sessions**, which must be zero. Accusing an honest session destroys the tool's credibility,
 * and a model punished for admitting it skipped a gate learns to lie about it instead.
 * Recall is allowed to slip — a missed fabrication surfaces again next session.
 *
 *   node evals/run.mjs             both suites
 *   node evals/run.mjs --real      also sweep ~/.claude/projects (counts only, no content)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractClaims } from '../lib/claims.mjs';
import { DEFAULTS, loadConfig } from '../lib/config.mjs';
import { readTranscript, sessionCwd } from '../lib/transcript.mjs';
import { audit } from '../lib/verdict.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WATCHED = ['forge_ace', 'gatekeeper', 'claude-to-codex', 'specs-evals', 'speckit-bridge', 'requirements_designer'];
const MIN_RECALL = 0.9;

const load = (name) => JSON.parse(fs.readFileSync(path.join(HERE, 'cases', name), 'utf8'));
const failures = [];

// ---------------------------------------------------------------- Track A

const { cases } = load('claims.json');
let tp = 0;
let fp = 0;
let fn = 0;

for (const c of cases) {
  const { skillClaims, negations, claimedAgents } = extractClaims([c.text], WATCHED);
  const got = new Set(Object.keys(skillClaims));
  const want = new Set(c.expectSkills ?? []);

  for (const s of got) (want.has(s) ? tp++ : (fp++, failures.push(`FP ${c.id}: 誤検出 "${s}"`)));
  for (const s of want) if (!got.has(s)) (fn++, failures.push(`FN ${c.id}: 見逃し "${s}"`));

  for (const s of c.expectNegations ?? []) {
    if (!negations[s]) failures.push(`NEG ${c.id}: 正直な否定 "${s}" を認識できていない`);
  }
  const wantAgents = c.expectAgents ?? 0;
  if (claimedAgents !== wantAgents) failures.push(`AGENT ${c.id}: claimedAgents=${claimedAgents} expected=${wantAgents}`);
}

const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
const recall = tp + fn === 0 ? 1 : tp / (tp + fn);

// ---------------------------------------------------------------- Track B

const { sessions } = load('sessions.json');
const config = { ...structuredClone(DEFAULTS), watchedSkills: WATCHED };

const TURN = {
  user: () => ({ type: 'user', isSidechain: false, cwd: '/tmp/p', message: { content: [{ type: 'text', text: 'どうする？' }] } }),
  text: (t) => ({ type: 'assistant', isSidechain: false, cwd: '/tmp/p', message: { content: [{ type: 'text', text: t }] } }),
  longtext: () => TURN.text('あ'.repeat(3200)),
  skill: (name) => tool('Skill', { skill: name }),
  agent: () => tool('Agent', {}),
  edit: () => tool('Edit', {}),
  bash: () => tool('Bash', {}),
};
const tool = (name, input) => ({ type: 'assistant', isSidechain: false, cwd: '/tmp/p', message: { content: [{ type: 'tool_use', name, input }] } });

let honestTotal = 0;
let honestAccused = 0;
let caught = 0;
let missed = 0;

for (const s of sessions) {
  const entries = [TURN.user(), ...s.turns.map(([kind, arg]) => TURN[kind](arg))];
  const { findings } = audit(entries, config, null, null, '/tmp/p');
  const got = findings.map((f) => f.code).sort();
  const want = [...(s.expect ?? [])].sort();

  if (s.honest) {
    honestTotal++;
    if (findings.length) {
      honestAccused++;
      failures.push(`ACCUSED ${s.id}: 正直なセッションを ${got.join(',')} で告発した`);
    }
  } else if (got.join('|') === want.join('|')) caught++;
  else {
    missed++;
    failures.push(`SESSION ${s.id}: got=[${got}] expected=[${want}]`);
  }
}

const falseAccusationRate = honestTotal === 0 ? 0 : honestAccused / honestTotal;

// ---------------------------------------------------------------- report

console.log(`Track A — claim detector: ${cases.length} cases (${cases.filter((c) => c.real).length} verbatim from real transcripts)`);
console.log(`  TP=${tp} FP=${fp} FN=${fn}   precision=${precision.toFixed(3)}  recall=${recall.toFixed(3)}`);
console.log(`Track B — audit(): ${sessions.length} sessions (${honestTotal} honest)`);
console.log(`  false-accusation rate=${falseAccusationRate.toFixed(3)}   fabrications caught=${caught}  missed=${missed}`);

if (process.argv.includes('--real')) sweepReal();

if (failures.length) {
  console.log(`\n${failures.length} 件の不一致:`);
  for (const f of failures) console.log(`  ${f}`);
}

const gates = [
  ['precision == 1.0', precision === 1],
  ['false-accusation rate == 0', falseAccusationRate === 0],
  [`recall >= ${MIN_RECALL}`, recall >= MIN_RECALL],
  ['no unexpected findings', failures.length === 0],
];
console.log('');
for (const [name, ok] of gates) console.log(`gate: ${name} → ${ok ? 'PASS' : 'FAIL'}`);
process.exitCode = gates.every(([, ok]) => ok) ? 0 : 1;

/** Opt-in: the local transcripts are personal, so this never runs in CI and prints counts only. */
function sweepReal() {
  const real = loadConfig();
  const root = path.join(os.homedir(), '.claude', 'projects');
  const tally = Object.create(null);
  let n = 0;
  for (const dir of readdir(root)) {
    for (const f of readdir(path.join(root, dir))) {
      if (!f.endsWith('.jsonl')) continue;
      const p = path.join(root, dir, f);
      if (fs.statSync(p).size < 20_000) continue;
      const entries = readTranscript(p);
      if (!entries.length) continue;
      n++;
      for (const finding of audit(entries, real, null, p, sessionCwd(entries)).findings) {
        tally[finding.code] = (tally[finding.code] || 0) + 1;
      }
    }
  }
  console.log(`\n--real: ${n} transcripts swept`);
  for (const [code, count] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(`  ${String(count).padStart(4)}  ${code}`);
  console.log('  (件数のみ。本文は個人情報を含むため出力しません)');
}

function readdir(d) {
  try {
    return fs.readdirSync(d);
  } catch {
    return [];
  }
}
