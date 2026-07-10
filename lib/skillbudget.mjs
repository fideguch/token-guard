import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_HOME, TG_HOME, countLines, daysBetween, listSkillDirs, readJsonSafe, tildify, writeJson } from './util.mjs';

/**
 * One skill in this harness (pm-ad-analysis) set itself a 400-line ceiling and held it, while
 * 38 of 145 skills drifted past 500. The ceiling is the only governance that demonstrably worked,
 * so this generalises it: every skill gets a limit, and exceeding it is reported, not enforced —
 * a hook that refused to load an oversized skill would break the user's day.
 */
export function checkSkillBudget(config, { claudeHome = CLAUDE_HOME } = {}) {
  const { defaultMaxLines, overrides, ignore } = config.skillBudget;
  const skills = listSkillDirs(path.join(claudeHome, 'skills'));

  const rows = skills
    .filter((s) => !ignore.includes(s.name))
    .map((s) => {
      const lines = countLines(s.skillMd);
      const limit = overrides[s.name] ?? defaultMaxLines;
      return { name: s.name, lines, limit, over: lines - limit };
    });

  const violations = rows.filter((r) => r.over > 0).sort((a, b) => b.over - a.over);
  return { total: rows.length, violations, rows };
}

const LEDGER = () => path.join(TG_HOME, 'cadence.json');

/**
 * The cadence rule in team-pipeline.md points at `memory/last_skill_review.md`. That path is
 * relative to nothing in particular, so the rule silently never fired. This keeps an absolute
 * ledger and, for continuity, reads any legacy file it can find.
 */
export function findLegacyLedger({ claudeHome = CLAUDE_HOME } = {}) {
  const roots = [path.join(claudeHome, 'projects'), path.join(claudeHome, 'memory')];
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) walk(full, depth + 1);
      else if (/^last_skill_review.*\.md$/.test(item.name)) found.push(full);
    }
  };
  for (const r of roots) walk(r, 0);
  return found;
}

const parseDate = (raw, key) => {
  const m = new RegExp(`${key}:\\s*(\\d{4}-\\d{2}-\\d{2})`).exec(raw || '');
  return m ? new Date(`${m[1]}T00:00:00Z`) : null;
};

export function cadenceStatus(config, now = new Date(), opts = {}) {
  const ledger = readJsonSafe(LEDGER(), {});
  const legacy = findLegacyLedger(opts);

  let skillReview = ledger.last_skill_review ? new Date(ledger.last_skill_review) : null;
  let selfEval = ledger.last_self_eval ? new Date(ledger.last_self_eval) : null;

  if (!skillReview && legacy.length) {
    const raw = fs.readFileSync(legacy[0], 'utf8');
    skillReview = parseDate(raw, 'last_review_date');
    selfEval = parseDate(raw, 'last_ad_analysis_self_eval');
  }

  const stale = (d, days) => (d ? daysBetween(d, now) >= days : true);
  return {
    ledgerPath: tildify(LEDGER()),
    legacyPaths: legacy.map(tildify),
    lastSkillReview: skillReview ? skillReview.toISOString().slice(0, 10) : null,
    lastSelfEval: selfEval ? selfEval.toISOString().slice(0, 10) : null,
    skillReviewAgeDays: skillReview ? daysBetween(skillReview, now) : null,
    selfEvalAgeDays: selfEval ? daysBetween(selfEval, now) : null,
    skillReviewDue: stale(skillReview, config.thresholds.skillReviewDays),
    selfEvalDue: stale(selfEval, config.thresholds.selfEvalDays),
  };
}

export function recordCadence(kind, now = new Date()) {
  const ledger = readJsonSafe(LEDGER(), {});
  const key = kind === 'self-eval' ? 'last_self_eval' : 'last_skill_review';
  ledger[key] = now.toISOString().slice(0, 10);
  writeJson(LEDGER(), ledger);
  return ledger;
}
