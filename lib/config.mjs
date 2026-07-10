import path from 'node:path';
import { REPO_ROOT, TG_HOME, readJsonSafe } from './util.mjs';

export const DEFAULTS = {
  /** off = load nothing, warn = surface findings, enforce = also block the Stop hook */
  mode: 'warn',

  /** Skills whose "I ran it" claims are worth reconciling against real Skill tool calls. */
  watchedSkills: [
    'forge_ace',
    'gatekeeper',
    'team-pipeline',
    'requirements_designer',
    'speckit-bridge',
    'specs-evals',
    'claude-to-codex',
    'skill-stocktake',
    'token-guard',
  ],

  thresholds: {
    /**
     * PASTE_THEATER fires only when every one of these holds. Calibrated against 79 real
     * transcripts: this combination matched 1 of them (1.3%). Raising minAssistantChars to
     * 6000 matched 0 — the alarm would never fire.
     */
    pasteTheater: { minUserTurns: 4, maxEdits: 0, maxAgents: 0, maxSkills: 0, minAssistantChars: 3000 },
    /** Warn when a single session opens more approval gates than this. */
    maxApprovalGates: 2,
    /** Stop-hook blocks are capped independently of any other Stop hook's counter. */
    maxStopBlocks: 2,
    /** Fixed-cost inventory only speaks up above this, and at most once per `inventoryEveryDays`. */
    fixedCostWarnTokens: 18_000,
    inventoryEveryDays: 7,
    /** Nudge a skill review after this many days. Matches the cadence in team-pipeline.md. */
    skillReviewDays: 7,
    selfEvalDays: 30,
  },

  skillBudget: {
    defaultMaxLines: 500,
    overrides: { 'pm-ad-analysis': 400, 'token-guard': 400 },
    /** Skills vendored from elsewhere: report, but do not count as our violations. */
    ignore: [],
  },

  /** The entry gate injects its routing card once per session; set false to silence it. */
  entryGate: true,

  /** Don't accuse a session of faking a skill it is in the middle of authoring. */
  excludeSelfNamedSkill: true,
};

let cached;

export function loadConfig() {
  if (cached) return cached;
  const repo = readJsonSafe(path.join(REPO_ROOT, 'config', 'token-guard.json'), {});
  const user = readJsonSafe(path.join(TG_HOME, 'config.json'), {});
  cached = deepMerge(deepMerge(structuredClone(DEFAULTS), repo), user);
  if (process.env.TOKEN_GUARD_MODE) cached.mode = process.env.TOKEN_GUARD_MODE;
  return cached;
}

function deepMerge(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return base;
  for (const [k, v] of Object.entries(override)) {
    base[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(base[k] ?? {}, v) : v;
  }
  return base;
}

export const resetConfigCache = () => {
  cached = undefined;
};
