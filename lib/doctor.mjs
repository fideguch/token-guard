import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CLAUDE_HOME, readJsonSafe, readSafe, tildify } from './util.mjs';

/**
 * Claude Code delivers the hook payload as JSON on stdin. It does not set a TOOL_INPUT
 * environment variable. A hook that reads `process.env.TOOL_INPUT` therefore sees `{}` forever:
 * every field it guards on is undefined, every guard falls through, and the hook exits 0.
 *
 * It looks installed. It looks configured. It never fires. Three such hooks were live in this
 * harness — the very hooks meant to stop forge_ace and gatekeeper from being faked.
 */
const INERT_PATTERN = /process\.env\.TOOL_INPUT|\$\{?TOOL_INPUT\}?/;
const READS_STDIN = /readFileSync\(\s*0\s*|\/dev\/stdin|process\.stdin|^\s*(?:INPUT=\$\()?cat\b/m;

const BLOCKING_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop']);

export function settingsPath(claudeHome = CLAUDE_HOME) {
  return path.join(claudeHome, 'settings.json');
}

/** Pull a script path out of a hook command string, expanding ~ and $HOME. */
export function extractScriptPath(command) {
  const m = /(?:^|\s)((?:~|\$HOME|\$\{?CLAUDE_PROJECT_DIR\}?|\/)[^\s"']*\.(?:js|mjs|cjs|sh|bash|py))/.exec(command);
  if (!m) return null;
  return m[1].replace(/^~/, os.homedir()).replace(/^\$HOME/, os.homedir()).replace(/^\$\{?CLAUDE_PROJECT_DIR\}?/, process.cwd());
}

export function inspectHooks({ claudeHome = CLAUDE_HOME } = {}) {
  const settings = readJsonSafe(settingsPath(claudeHome), null);
  if (!settings) return { settingsFound: false, hooks: [] };

  const hooks = [];
  for (const [event, groups] of Object.entries(settings.hooks || {})) {
    for (const group of groups || []) {
      for (const hook of group.hooks || []) {
        if (hook.type !== 'command' || !hook.command) continue;
        const script = extractScriptPath(hook.command);
        const source = script ? readSafe(script) : null;
        hooks.push({
          event,
          matcher: group.matcher ?? '*',
          command: hook.command.replace(os.homedir(), '~'),
          script: script ? tildify(script) : null,
          readable: source !== null,
          usesToolInputEnv: source ? INERT_PATTERN.test(source) : false,
          readsStdin: source ? READS_STDIN.test(source) : false,
        });
      }
    }
  }
  return { settingsFound: true, settingsPath: tildify(settingsPath(claudeHome)), hooks };
}

function which(cmd) {
  try {
    return execFileSync('command', ['-v', cmd], { shell: '/bin/sh', encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

export function diagnose(opts = {}) {
  const findings = [];
  const { settingsFound, hooks } = inspectHooks(opts);

  if (!settingsFound) {
    findings.push({
      severity: 'warning',
      code: 'NO_SETTINGS',
      message: `${tildify(settingsPath(opts.claudeHome ?? CLAUDE_HOME))} が読めません。`,
    });
  }

  for (const h of hooks) {
    if (h.usesToolInputEnv && BLOCKING_EVENTS.has(h.event)) {
      findings.push({
        severity: 'critical',
        code: 'INERT_HOOK',
        message:
          `${h.event}(${h.matcher}) の ${h.script ?? h.command} は process.env.TOOL_INPUT を読んでいます。` +
          `Claude Code は stdin の JSON で渡すため、この変数は常に未定義で、ガードは一度も発火しません。`,
        fix: 'JSON.parse(fs.readFileSync(0, "utf8")) で stdin を読むよう書き換えてください。',
      });
    }
    if (h.script && !h.readable) {
      findings.push({
        severity: 'warning',
        code: 'MISSING_HOOK_SCRIPT',
        message: `${h.event}(${h.matcher}) が参照する ${h.script} が存在しません。`,
      });
    }
  }

  for (const dep of ['jq', 'node']) {
    if (!which(dep)) {
      findings.push({
        severity: 'warning',
        code: 'MISSING_DEP',
        message: `${dep} が PATH にありません。token-guard のフックは黙って無効化されます (fail-open)。`,
      });
    }
  }

  const registered = hooks.filter((h) => /token-guard|tg-(record|stop-audit|prompt-gate|session-start)/.test(h.command));
  if (!registered.length) {
    findings.push({
      severity: 'info',
      code: 'NOT_INSTALLED',
      message: 'token-guard のフックは settings.json に未登録です。`./install.sh --apply` で登録できます。',
    });
  }

  return { hooks, findings, registeredCount: registered.length };
}

export const isInertHookSource = (source) => INERT_PATTERN.test(source) && !READS_STDIN.test(source);

export function selfCheckHookDir(hooksDir) {
  const bad = [];
  for (const f of fs.readdirSync(hooksDir)) {
    const source = readSafe(path.join(hooksDir, f));
    if (source && INERT_PATTERN.test(source)) bad.push(f);
  }
  return bad;
}
