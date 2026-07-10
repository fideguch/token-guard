import path from 'node:path';
import { extractClaims } from './claims.mjs';
import { summarize } from './transcript.mjs';

export const SEVERITY = { critical: 3, warning: 2, info: 1 };

const normalize = (s) => s.toLowerCase().replace(/[_\-\s]/g, '');

/**
 * When you are working *inside* a skill's own repo, "✅ 完了報告: specs-evals スキル" means you
 * finished authoring it, not that you invoked it. Found by running the detector over 79 real
 * transcripts: this was the only surviving false positive. token-guard would otherwise accuse
 * itself the moment it reported its own completion.
 */
export function watchedForCwd(watched, cwd) {
  if (!cwd) return watched;
  const project = normalize(path.basename(cwd));
  return watched.filter((name) => normalize(name) !== project);
}

/**
 * Reconcile what the assistant said it did against what the transcript proves it did.
 *
 * `ledger` is the independent tally the PreToolUse hook appends as calls happen. The transcript
 * is authoritative, but it can lag by one turn at Stop time, so we take the larger of the two.
 * Erring toward "it ran" means we miss a fabrication rather than accuse an honest session.
 */
export function audit(entries, config, ledger = null, transcriptPath = null, cwd = null) {
  const actual = summarize(entries, transcriptPath);
  if (ledger) {
    actual.agents = Math.max(actual.agents, ledger.agents || 0);
    for (const [name, n] of Object.entries(ledger.skills || {})) {
      actual.skills[name] = Math.max(actual.skills[name] || 0, n);
    }
  }

  const watched = config.excludeSelfNamedSkill
    ? watchedForCwd(config.watchedSkills, cwd)
    : config.watchedSkills;

  const { skillClaims, negations, claimedAgents, agentSamples } = extractClaims(
    actual.texts,
    watched,
  );

  const findings = [];

  for (const [name, claim] of Object.entries(skillClaims)) {
    const invoked = actual.skills[name] || 0;
    if (invoked > 0) continue;
    findings.push({
      code: 'FABRICATED_SKILL',
      severity: 'critical',
      skill: name,
      claimed: claim.count,
      actual: 0,
      evidence: claim.samples,
      message:
        `"${name}" の完了を ${claim.count} 箇所で断定していますが、` +
        `Skill ツールでの実呼び出しは 0 回です。`,
    });
  }

  // A Workflow spawns agents that never surface as an `Agent` tool_use. If its on-disk agent
  // transcripts are gone, the real count is unknowable — say nothing rather than accuse.
  if (claimedAgents > actual.agents && actual.agentsVerifiable) {
    findings.push({
      code: 'AGENT_UNDERCOUNT',
      severity: 'critical',
      claimed: claimedAgents,
      actual: actual.agents,
      evidence: [
        ...agentSamples,
        `Agent tool_use=${actual.agentToolUses}, subagent transcripts=${actual.subagentRuns ?? 'n/a'}`,
      ],
      message: `${claimedAgents} 個のエージェント起動を断定していますが、実際に走ったエージェントは ${actual.agents} 個です。`,
    });
  }

  const pt = config.thresholds.pasteTheater;
  const skillCalls = Object.values(actual.skills).reduce((a, b) => a + b, 0);
  if (
    actual.userTurns >= pt.minUserTurns &&
    actual.edits <= pt.maxEdits &&
    actual.agents <= pt.maxAgents &&
    skillCalls <= pt.maxSkills &&
    actual.assistantChars >= pt.minAssistantChars
  ) {
    findings.push({
      code: 'PASTE_THEATER',
      severity: 'warning',
      evidence: [
        `user turns=${actual.userTurns}`,
        `edits=${actual.edits}`,
        `agents=${actual.agents}`,
        `skill calls=${skillCalls}`,
        `assistant chars=${actual.assistantChars}`,
      ],
      message:
        `${actual.userTurns} 往復してコード変更 0・エージェント 0・スキル 0 です。` +
        `相談だけでトークンを消費しています。実装に着手するか、Light クラスで直接手を動かしてください。`,
    });
  }

  if (actual.questions > config.thresholds.maxApprovalGates) {
    findings.push({
      code: 'EXCESS_APPROVAL_GATES',
      severity: 'info',
      actual: actual.questions,
      evidence: [`AskUserQuestion=${actual.questions}`],
      message: `承認ゲートを ${actual.questions} 回挟んでいます (上限 ${config.thresholds.maxApprovalGates})。まとめて実装し、後で一括レビューする方が安価です。`,
    });
  }

  const honest = Object.entries(negations)
    .filter(([name]) => !skillClaims[name])
    .map(([name, n]) => ({ skill: name, count: n }));

  findings.sort((a, b) => SEVERITY[b.severity] - SEVERITY[a.severity]);
  return { actual, findings, honestNegations: honest };
}

export function formatFindings(findings) {
  if (!findings.length) return '';
  const icon = { critical: '🚨', warning: '⚠️', info: 'ℹ️' };
  const lines = findings.map((f) => {
    const head = `${icon[f.severity]} [${f.code}] ${f.message}`;
    const ev = f.evidence?.length ? f.evidence.map((e) => `    · ${e}`).join('\n') : '';
    return ev ? `${head}\n${ev}` : head;
  });
  return `token-guard 監査\n${lines.join('\n')}`;
}
