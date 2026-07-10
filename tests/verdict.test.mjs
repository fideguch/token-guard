import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULTS } from '../lib/config.mjs';
import { audit, watchedForCwd } from '../lib/verdict.mjs';
import { assistantText, assistantTool, userTurn } from './fixtures.mjs';

const config = () => structuredClone(DEFAULTS);
const codes = (findings) => findings.map((f) => f.code);

describe('FABRICATED_SKILL', () => {
  it('fires when a completion is claimed and the skill was never invoked', () => {
    const entries = [userTurn('go'), assistantTool('Skill', { skill: 'save-session' }), assistantText('forge_ace を実行しました')];
    const { findings } = audit(entries, config());
    assert.deepEqual(codes(findings), ['FABRICATED_SKILL']);
    assert.equal(findings[0].skill, 'forge_ace');
  });

  it('stays silent when the skill really ran', () => {
    const entries = [userTurn('go'), assistantTool('Skill', { skill: 'forge_ace' }), assistantText('forge_ace を実行しました')];
    assert.deepEqual(codes(audit(entries, config()).findings), []);
  });

  it('records an honest negation as a finding-free positive signal', () => {
    const entries = [userTurn('go'), assistantText('forge_ace は一度も invoke していません')];
    const { findings, honestNegations } = audit(entries, config());
    assert.deepEqual(codes(findings), []);
    assert.deepEqual(honestNegations, [{ skill: 'forge_ace', count: 1 }]);
  });

  it('does not accuse a session of faking the skill it is authoring', () => {
    const entries = [userTurn('go'), assistantText('forge_ace を実行しました')];
    const cfg = config();
    assert.deepEqual(codes(audit(entries, cfg, null, null, '/home/me/forge_ace').findings), []);
    assert.deepEqual(codes(audit(entries, cfg, null, null, '/home/me/other').findings), ['FABRICATED_SKILL']);
  });
});

describe('ledger cross-check', () => {
  it('believes the ledger when the transcript lags behind it', () => {
    const entries = [userTurn('go'), assistantText('forge_ace を実行しました')];
    const ledger = { agents: 0, skills: { forge_ace: 1 } };
    assert.deepEqual(codes(audit(entries, config(), ledger).findings), []);
  });
});

describe('AGENT_UNDERCOUNT', () => {
  it('fires when more agents are claimed than ran', () => {
    const entries = [userTurn('go'), assistantTool('Agent', {}), assistantText('5エージェントを起動しました')];
    assert.deepEqual(codes(audit(entries, config()).findings), ['AGENT_UNDERCOUNT']);
  });

  it('stays silent when a Workflow makes the real count unknowable', () => {
    const entries = [userTurn('go'), assistantTool('Workflow', {}), assistantText('40エージェントを起動しました')];
    assert.deepEqual(codes(audit(entries, config()).findings), []);
  });
});

describe('PASTE_THEATER', () => {
  const talk = 'あ'.repeat(3200);

  it('fires on many turns with zero code change and zero delegation', () => {
    const entries = [...Array(4)].flatMap(() => [userTurn('どうする？'), assistantText(talk)]);
    assert.ok(codes(audit(entries, config()).findings).includes('PASTE_THEATER'));
  });

  it('stays silent as soon as a single edit lands', () => {
    const entries = [...Array(4)].flatMap(() => [userTurn('どうする？'), assistantText(talk)]);
    entries.push(assistantTool('Edit', {}));
    assert.ok(!codes(audit(entries, config()).findings).includes('PASTE_THEATER'));
  });
});

describe('EXCESS_APPROVAL_GATES', () => {
  it('nudges after more approval gates than the budget allows', () => {
    const entries = [userTurn('go'), ...[...Array(3)].map(() => assistantTool('AskUserQuestion', {}))];
    assert.ok(codes(audit(entries, config()).findings).includes('EXCESS_APPROVAL_GATES'));
  });
});

describe('watchedForCwd', () => {
  it('matches regardless of separator style', () => {
    assert.deepEqual(watchedForCwd(['forge_ace', 'gatekeeper'], '/x/forge-ace'), ['gatekeeper']);
    assert.deepEqual(watchedForCwd(['token-guard'], '/x/token_guard'), []);
  });
  it('is a no-op without a cwd', () => {
    assert.deepEqual(watchedForCwd(['a'], null), ['a']);
  });
});
