#!/usr/bin/env node
/**
 * token-guard SessionStart hook — the fixed-cost inventory.
 *
 * Speaks only when the always-loaded corpus crosses the threshold, and at most once every
 * `inventoryEveryDays`. A session-start hook that reports on every launch would itself become
 * one of the fixed costs it is measuring.
 *
 * SessionStart cannot block. It can only inject `additionalContext`, so that is all it does.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const lib = (name) => pathToFileURL(path.join(HERE, '..', 'lib', name)).href;

async function main() {
  const { readHookInput, TG_HOME, readJsonSafe, writeJson, daysBetween } = await import(lib('util.mjs'));
  const { loadConfig } = await import(lib('config.mjs'));
  const { fixedCostReport } = await import(lib('fixedcost.mjs'));
  const { cadenceStatus, checkSkillBudget } = await import(lib('skillbudget.mjs'));

  const config = loadConfig();
  if (config.mode === 'off') return;
  readHookInput(); // drain stdin

  const stampFile = path.join(TG_HOME, 'inventory.json');
  const stamp = readJsonSafe(stampFile, {});
  const last = stamp.last_run ? new Date(stamp.last_run) : null;
  const now = new Date();
  if (last && daysBetween(last, now) < config.thresholds.inventoryEveryDays) return;

  const report = fixedCostReport();
  const budget = checkSkillBudget(config);
  const cadence = cadenceStatus(config, now);

  const lines = [];
  if (report.totalTokens >= config.thresholds.fixedCostWarnTokens) {
    const top = report.rules.files[0];
    lines.push(
      `セッション固定費 ≈${report.totalTokens.toLocaleString()} tokens ` +
        `(常時ロード ${report.rules.tokens.toLocaleString()} + スキル説明 ${report.skills.count} 件 ${report.skills.tokens.toLocaleString()})。` +
        (top ? ` 最大は ${top.path} (${top.tokens} tokens)。` : ''),
    );
  }
  if (budget.violations.length) {
    lines.push(`SKILL.md 行数超過 ${budget.violations.length}/${budget.total} 件。最大は ${budget.violations[0].name} (${budget.violations[0].lines} 行)。`);
  }
  if (cadence.skillReviewDue) {
    const age = cadence.skillReviewAgeDays === null ? '未記録' : `${cadence.skillReviewAgeDays} 日前`;
    lines.push(`スキルレビューが未実施です (最終: ${age})。\`tg cadence --record skill-review\` で記録。`);
  }

  writeJson(stampFile, { last_run: now.toISOString() });
  if (!lines.length) return;

  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `<token-guard-inventory>\n${lines.join('\n')}\n棚卸し: \`tg fixed-cost\` / \`tg skill-budget\`\n</token-guard-inventory>`,
      },
      suppressOutput: true,
    })}\n`,
  );
}

main().catch(() => {});
