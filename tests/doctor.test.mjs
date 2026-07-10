import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { diagnose, extractScriptPath, inspectHooks, isInertHookSource } from '../lib/doctor.mjs';

let home;
before(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-doc-'));
  fs.mkdirSync(path.join(home, 'scripts'), { recursive: true });
  fs.writeFileSync(
    path.join(home, 'scripts', 'inert.js'),
    'const t = JSON.parse(process.env.TOOL_INPUT || "{}");\nif (!t.file_path) process.exit(0);\n',
  );
  fs.writeFileSync(
    path.join(home, 'scripts', 'good.js'),
    'const t = JSON.parse(require("fs").readFileSync(0, "utf8"));\nprocess.exit(0);\n',
  );
  fs.writeFileSync(
    path.join(home, 'settings.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: 'Write', hooks: [{ type: 'command', command: `node ${home}/scripts/inert.js` }] },
          { matcher: 'Edit', hooks: [{ type: 'command', command: `node ${home}/scripts/good.js` }] },
        ],
        SessionStart: [{ matcher: '*', hooks: [{ type: 'command', command: `node ${home}/scripts/missing.js` }] }],
      },
    }),
  );
});
after(() => fs.rmSync(home, { recursive: true, force: true }));

describe('inert-hook detection', () => {
  it('flags a PreToolUse hook that reads process.env.TOOL_INPUT', () => {
    const { findings } = diagnose({ claudeHome: home });
    const inert = findings.filter((f) => f.code === 'INERT_HOOK');
    assert.equal(inert.length, 1);
    assert.match(inert[0].message, /PreToolUse\(Write\)/);
  });

  it('does not flag a hook that reads stdin', () => {
    const { hooks } = inspectHooks({ claudeHome: home });
    const good = hooks.find((h) => h.command.includes('good.js'));
    assert.equal(good.usesToolInputEnv, false);
    assert.equal(good.readsStdin, true);
  });

  it('reports a hook whose script is gone', () => {
    const { findings } = diagnose({ claudeHome: home });
    assert.ok(findings.some((f) => f.code === 'MISSING_HOOK_SCRIPT'));
  });

  it('reports that token-guard itself is not installed', () => {
    const { findings } = diagnose({ claudeHome: home });
    assert.ok(findings.some((f) => f.code === 'NOT_INSTALLED'));
  });
});

describe('isInertHookSource', () => {
  it('is true only when the env var is read and stdin is not', () => {
    assert.equal(isInertHookSource('process.env.TOOL_INPUT'), true);
    assert.equal(isInertHookSource('process.env.TOOL_INPUT; readFileSync(0)'), false);
    assert.equal(isInertHookSource('readFileSync(0, "utf8")'), false);
  });
});

describe('extractScriptPath', () => {
  it('expands ~ and $HOME', () => {
    assert.equal(extractScriptPath('node ~/.claude/x.js'), path.join(os.homedir(), '.claude/x.js'));
    assert.equal(extractScriptPath('bash $HOME/a/b.sh'), path.join(os.homedir(), 'a/b.sh'));
  });
  it('returns null when the command has no script', () => {
    assert.equal(extractScriptPath('npx block-no-verify@1.1.2'), null);
  });
});
