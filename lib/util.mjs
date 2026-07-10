import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
export const TG_HOME = process.env.TOKEN_GUARD_HOME || path.join(CLAUDE_HOME, 'token-guard');
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Token estimation without a tokenizer dependency.
 *
 * A single chars/token divisor is wrong for this corpus: the rules are Japanese prose with
 * English code blocks, and the two tokenize at very different rates. CJK runs roughly one token
 * per character; Latin text runs closer to four characters per token. Counting bytes instead of
 * characters — as `wc -c` does — inflates Japanese by 3x and is wronger still.
 *
 * So split the text and estimate each half. This is an approximation, and every report that
 * prints it says so.
 */
export const CJK_PER_TOKEN = 1.2;
export const LATIN_PER_TOKEN = 4;

const CJK = /[぀-ヿ㐀-䶿一-鿿豈-﫿ｦ-ﾟ]/u;

export function estimateTokens(text) {
  if (!text) return 0;
  let cjk = 0;
  for (const ch of text) if (CJK.test(ch)) cjk++;
  const latin = [...text].length - cjk;
  return Math.round(cjk / CJK_PER_TOKEN + latin / LATIN_PER_TOKEN);
}

/** Never throw on a missing or unreadable file — hooks must fail open. */
export function readSafe(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function readJsonSafe(file, fallback = null) {
  const raw = readSafe(file);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function appendLine(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(value)}\n`);
}

/** Read the hook payload Claude Code writes to stdin. Returns {} on anything unexpected. */
export function readHookInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

export function listSkillDirs(skillsRoot = path.join(CLAUDE_HOME, 'skills')) {
  let names;
  try {
    names = fs.readdirSync(skillsRoot);
  } catch {
    return [];
  }
  return names
    .map((name) => ({ name, skillMd: path.join(skillsRoot, name, 'SKILL.md') }))
    .filter((s) => fs.existsSync(s.skillMd))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Pull the frontmatter `description:` — this is what Claude Code loads into every
 * session to make the skill discoverable. Falls back to the first prose line.
 */
export function skillDescription(skillMd) {
  const raw = readSafe(skillMd);
  if (!raw) return '';
  const lines = raw.split('\n');
  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') break;
      const m = /^description:\s*(.*)$/.exec(lines[i]);
      if (m) return m[1].replace(/^["']|["']$/g, '').trim();
    }
  }
  for (const line of lines.slice(0, 8)) {
    const t = line.trim();
    if (t && !t.startsWith('#') && t !== '---') return t;
  }
  return '';
}

export function countLines(file) {
  const raw = readSafe(file);
  return raw === null ? 0 : raw.split('\n').length - (raw.endsWith('\n') ? 1 : 0);
}

export const daysBetween = (a, b) => Math.floor((b - a) / 86_400_000);

/** Collapse an absolute path back to ~/… so nothing personal lands in committed output. */
export function tildify(p) {
  const home = os.homedir();
  return p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}
