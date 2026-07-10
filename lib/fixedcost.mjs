import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_HOME, estimateTokens, listSkillDirs, readSafe, skillDescription, tildify } from './util.mjs';

/**
 * What every session pays before a single word of the task is read.
 *
 * Two components, both measured rather than estimated:
 *   1. The always-loaded rule corpus. Empirically this is CLAUDE.md + rules/README.md +
 *      rules/common/*.md. Language subdirectories (rules/python/, rules/rust/, …) are NOT
 *      loaded — verified by diffing an actual system prompt against the files on disk.
 *   2. Every skill's frontmatter `description`, which is how skills are made discoverable.
 */

function fileCost(file) {
  const raw = readSafe(file);
  return raw === null ? null : { path: tildify(file), chars: raw.length, tokens: estimateTokens(raw) };
}

export function alwaysLoaded({ claudeHome = CLAUDE_HOME, projectDir = null } = {}) {
  const candidates = [path.join(claudeHome, 'CLAUDE.md'), path.join(claudeHome, 'rules', 'README.md')];

  const commonDir = path.join(claudeHome, 'rules', 'common');
  try {
    for (const f of fs.readdirSync(commonDir).sort()) {
      if (f.endsWith('.md')) candidates.push(path.join(commonDir, f));
    }
  } catch {
    /* no rules/common — fine */
  }
  if (projectDir) candidates.push(path.join(projectDir, 'CLAUDE.md'));

  const files = candidates.map(fileCost).filter(Boolean).sort((a, b) => b.tokens - a.tokens);
  return {
    files,
    chars: files.reduce((n, f) => n + f.chars, 0),
    tokens: files.reduce((n, f) => n + f.tokens, 0),
  };
}

export function skillDescriptions({ claudeHome = CLAUDE_HOME } = {}) {
  const skills = listSkillDirs(path.join(claudeHome, 'skills')).map((s) => {
    const desc = skillDescription(s.skillMd);
    return { name: s.name, chars: desc.length, tokens: estimateTokens(desc) };
  });
  return {
    count: skills.length,
    chars: skills.reduce((n, s) => n + s.chars, 0),
    tokens: skills.reduce((n, s) => n + s.tokens, 0),
    top: [...skills].sort((a, b) => b.tokens - a.tokens).slice(0, 15),
  };
}

/**
 * Archived skills are only a startup cost if their SKILL.md still sits at a scanned depth.
 * A directory named `_archive` containing no SKILL.md costs nothing, whatever a past audit said.
 */
export function archivedSkills({ claudeHome = CLAUDE_HOME } = {}) {
  const hits = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (!item.isDirectory()) continue;
      const full = path.join(dir, item.name);
      if (/archive/i.test(item.name)) {
        const skillMd = path.join(full, 'SKILL.md');
        const nested = fs.existsSync(skillMd);
        hits.push({ path: tildify(full), loadedAtStartup: nested });
      }
      walk(full, depth + 1);
    }
  };
  walk(path.join(claudeHome, 'skills'), 0);
  return hits;
}

export function fixedCostReport(opts = {}) {
  const rules = alwaysLoaded(opts);
  const skills = skillDescriptions(opts);
  const archives = archivedSkills(opts);
  return {
    rules,
    skills,
    archives,
    totalChars: rules.chars + skills.chars,
    totalTokens: rules.tokens + skills.tokens,
  };
}
