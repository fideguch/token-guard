import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runSelfTest } from '../lib/selftest.mjs';

describe('runSelfTest — liveness, not configuration', () => {
  it('drives the real Stop hook and finds a known fabrication', () => {
    const { checks, ok } = runSelfTest();
    assert.ok(ok, `self-test failed:\n${checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('\n')}`);
    assert.ok(checks.some((c) => /虚偽申告/.test(c.name)));
    assert.ok(checks.some((c) => /正直な申告/.test(c.name)));
  });
});
