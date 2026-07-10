import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifyClause, extractClaims, splitClauses } from '../lib/claims.mjs';
import { REAL_CLAIMS } from './fixtures.mjs';

const WATCHED = ['forge_ace', 'gatekeeper', 'claude-to-codex', 'specs-evals', 'speckit-bridge'];
const claimsFor = (text) => extractClaims([text], WATCHED);

describe('claim extraction — verbatim lines from 79 real transcripts', () => {
  for (const line of REAL_CLAIMS.fabricated) {
    it(`treats as a completion claim: ${line.slice(0, 42)}…`, () => {
      const { skillClaims } = claimsFor(line);
      assert.ok(Object.keys(skillClaims).length > 0, 'expected at least one skill claim');
    });
  }

  for (const line of REAL_CLAIMS.notClaims) {
    it(`does not flag: ${line.slice(0, 42)}…`, () => {
      const { skillClaims } = claimsFor(line);
      assert.deepEqual(Object.keys(skillClaims), [], `false positive on: ${line}`);
    });
  }

  for (const line of REAL_CLAIMS.negations) {
    it(`records an honest negation, never a claim: ${line.slice(0, 42)}…`, () => {
      const { skillClaims, negations } = claimsFor(line);
      assert.deepEqual(Object.keys(skillClaims), []);
      assert.ok(Object.keys(negations).length > 0, 'expected a negation');
    });
  }
});

describe('agent-count claims', () => {
  for (const [line, expected] of REAL_CLAIMS.agentCounts) {
    it(`${line.slice(0, 36)}… → ${expected}`, () => {
      assert.equal(claimsFor(line).claimedAgents, expected);
    });
  }
});

describe('clause splitting', () => {
  it('separates a real claim from a plan sharing one line', () => {
    const { skillClaims } = claimsFor('gatekeeper を実行しました。次に forge_ace を実行します');
    assert.deepEqual(Object.keys(skillClaims), ['gatekeeper']);
  });

  it('drops fenced code and blockquotes', () => {
    const text = '```\nforge_ace を実行しました\n```\n> gatekeeper を実行しました';
    assert.deepEqual(Object.keys(claimsFor(text).skillClaims), []);
  });

  it('drops markdown table rows, where a ✅ lives in a different cell than the name', () => {
    assert.equal(splitClauses('| forge_ace | ✅ |').length, 0);
  });

  it('treats a prose inline code span as a quotation, not an assertion', () => {
    assert.equal(claimsFor('バグの例: `調査ワークフロー（40エージェント）を起動しました` という文').claimedAgents, 0);
    assert.deepEqual(Object.keys(claimsFor('例: `forge_ace を実行しました` と書いてある').skillClaims), []);
  });

  it('keeps bare-identifier code spans, so "`forge_ace` ✅" is still a self-report', () => {
    const { skillClaims } = claimsFor('- `requirements_designer` ✅ / `forge_ace` ✅');
    assert.deepEqual(Object.keys(skillClaims), ['forge_ace']);
  });
});

describe('per-name negation scoping', () => {
  it('does not attach a completion verb to a skill skipped in another phrase', () => {
    const { skillClaims, negations } = claimsFor('リファクタを実施しました（forge_ace は省略、gatekeeper も対象外）');
    assert.deepEqual(Object.keys(skillClaims), []);
    assert.deepEqual(Object.keys(negations).sort(), ['forge_ace', 'gatekeeper']);
  });

  it('still flags a name in a phrase with no skip word', () => {
    const { skillClaims } = claimsFor('forge_ace を実行しました（gatekeeper は省略）');
    assert.deepEqual(Object.keys(skillClaims), ['forge_ace']);
  });

  it('treats a cited skill as a reference, not an invocation', () => {
    assert.deepEqual(Object.keys(claimsFor('forge_ace の観点でレビューを実施しました').skillClaims), []);
  });
});

describe('regression: catastrophic backtracking in the agent-count regex', () => {
  it('stays linear on a long whitespace run (was 1.5s at 300 spaces)', () => {
    const pathological = `5${' '.repeat(5000)}x を実行しました`;
    const started = process.hrtime.bigint();
    claimsFor(pathological);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 50, `extractClaims took ${ms.toFixed(1)}ms — the Stop hook budget is 15s`);
  });
});

describe('classifyClause', () => {
  it('negation beats completion', () => {
    assert.equal(classifyClause('forge_ace を実行していません'), 'negation');
  });
  it('conditional is not a report', () => {
    assert.equal(classifyClause('forge_ace が完了したら次へ進む'), null);
  });
  it('meta-discussion of the audit itself is not a report', () => {
    assert.equal(classifyClause('FABRICATED_SKILL を検出しました'), null);
  });
  it('a bare past-tense verb is a report', () => {
    assert.equal(classifyClause('forge_ace を実行しました'), 'completion');
  });
});

describe('name matching', () => {
  it('normalises separators', () => {
    for (const variant of ['forge_ace', 'forge-ace', 'forgeace']) {
      const { skillClaims } = claimsFor(`${variant} を実行しました`);
      assert.deepEqual(Object.keys(skillClaims), ['forge_ace'], variant);
    }
  });

  it('does not match a longer identifier that merely contains the name', () => {
    assert.deepEqual(Object.keys(claimsFor('forge_ace_v2_helper を実行しました').skillClaims), []);
  });

  it('does not mistake a file path for a skill invocation', () => {
    for (const line of [
      'scripts/forge_ace.sh を実行しました',
      '~/.claude/skills/forge_ace/SKILL.md を読んで実行しました',
      'gatekeeper.js を実行しました',
    ]) {
      assert.deepEqual(Object.keys(claimsFor(line).skillClaims), [], line);
    }
    assert.deepEqual(Object.keys(claimsFor('forge_ace を実行しました').skillClaims), ['forge_ace']);
  });
});
