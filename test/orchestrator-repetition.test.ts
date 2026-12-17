import assert from 'node:assert/strict';
import test from 'node:test';
import { repetition } from '../extensions/orchestrator/repetition.ts';

const empty = { repeatedReads: 0, repeatedCommands: 0, repeatedErrors: 0, stalled: false };
const text = (value: string, ms = 0) => ({ content: [{ type: 'text', text: value }], details: { ms } });

test('matches unchanged reads by tool, file and range, ignoring argument order and timing', () => {
  const r = repetition();
  assert.deepEqual(r.report(), empty);
  r.observe('snapshot_read', { path: 'a', offset: 0 }, text('a'), false);
  r.observe('snapshot_read', { offset: 0, path: 'a' }, text('a', 18), false);
  assert.deepEqual(r.report(), { ...empty, repeatedReads: 1 });
  r.observe('snapshot_read', { path: 'a', offset: 50 }, text('a'), false);
  r.observe('read', { path: 'a', offset: 0 }, text('a'), false);
  r.observe('read', { path: 'a', offset: 0 }, text('b'), false);
  r.observe('read', { path: 'a', offset: 0 }, text('a'), false);
  assert.deepEqual(r.report(), { ...empty, repeatedReads: 1 });
});

test('alternating repeated observations can stall; a changed result clears the flag', () => {
  const r = repetition();
  for (let i = 0; i < 2; i++) {
    r.observe('read', { path: 'x' }, 'v1', false);
    r.observe('bash', { command: 'status' }, text('waiting'), false);
  }
  assert.deepEqual(r.report(), { ...empty, repeatedReads: 1, repeatedCommands: 1, stalled: true });
  r.observe('bash', { command: 'status' }, text('ready'), false);
  assert.deepEqual(r.report(), { ...empty, repeatedReads: 1, repeatedCommands: 1 });
  r.observe('edit', { path: 'x' }, text('updated'), false);
  r.observe('read', { path: 'x' }, 'v1', false);
  assert.equal(r.report().repeatedReads, 1);
});

test('identical failures count once per retry, not on different commands or successful recovery', () => {
  const r = repetition();
  for (let i = 0; i < 3; i++) r.observe('bash', { command: 'check' }, text('unavailable'), true);
  assert.deepEqual(r.report(), { ...empty, repeatedCommands: 2, repeatedErrors: 2, stalled: true });
  r.observe('bash', { command: 'check' }, text('unavailable'), false);
  r.observe('bash', { command: 'other' }, text('unavailable'), true);
  r.observe('bash', { command: 'other' }, text('missing'), true);
  for (let i = 0; i < 2; i++) r.observe('snapshot_edit', {}, 'no match', true);
  assert.deepEqual(r.report(), { ...empty, repeatedCommands: 2, repeatedErrors: 3 });
});

test('bounded, worker-local snapshots never expose tool data or execute accessors', () => {
  const r = repetition();
  const secret = 'private-test-value';
  r.observe('read', { path: secret }, secret, false);
  for (let i = 0; i < 64; i++) r.observe('read', { path: String(i) }, secret, false);
  r.observe('read', { path: secret }, secret, false);
  assert.deepEqual(r.report(), empty);
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  let accessed = false;
  for (const bad of [cycle, { get content() { accessed = true; return secret; } }, { toJSON() { accessed = true; } }]) {
    for (let i = 0; i < 3; i++) r.observe('read', { path: secret }, bad, false);
  }
  assert.equal(accessed, false);
  assert.deepEqual(r.report(), empty);
  r.observe('read', { path: secret }, secret, false);
  const report = r.report();
  assert.equal(report.repeatedReads, 1);
  report.repeatedReads = 42;
  assert.equal(r.report().repeatedReads, 1);
  assert.ok(!JSON.stringify(r.report()).includes(secret));
  assert.deepEqual(repetition().report(), empty);
});
