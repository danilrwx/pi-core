import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { collapseEligible, routineChoice } from '../extensions/lib/routine-rules.ts';
import { classifierStats, hasSample } from '../extensions/lib/classifier-stats.ts';
import { jiti } from './host.mjs';

const { default: outputFilter } = await jiti.import('../extensions/output/filter.ts');
const { monitorWakeups } = await jiti.import('../extensions/background-jobs/wakeups.ts');
const { policyKey } = await jiti.import('../extensions/lib/classifier-config.ts');

test('only safe integer counts can cross the output threshold', () => {
  for (const n of [-1, 0, 4, 5.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.equal(collapseEligible(n), false);
  for (const n of [5, 6, 5000]) assert.equal(collapseEligible(n), true);
});

test('routine decisions require the exact nonempty batch schema and at most 40 lines', () => {
  assert.equal(routineChoice({ heartbeats: 40, progress: 0 }), 'collect');
  assert.equal(routineChoice({ heartbeats: 39, progress: 1 }), 'progress');
  assert.equal(routineChoice({ heartbeats: 0, progress: 40 }), 'progress');
  for (const state of [null, [], {}, { heartbeats: 1 }, { progress: 1 }, { heartbeats: 0, progress: 0 },
    { heartbeats: 40, progress: 1 }, { heartbeats: 1, progress: 0, errors: 0 }, { heartbeats: 0, progress: 1, dropped: 1 },
    { heartbeats: 1, progress: 0, [Symbol('extra')]: 1 }]) {
    assert.equal(routineChoice(state as Record<string, number>), 'attention');
  }
  for (const n of [-1, 0.1, NaN, Infinity, '1', null] as unknown as number[]) {
    assert.equal(routineChoice({ heartbeats: n, progress: 2 }), 'attention');
    assert.equal(routineChoice({ heartbeats: 2, progress: n }), 'attention');
  }
});

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'routine-rules-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir, { recursive: true, force: true });
  });
  const configure = (mode: string, order = ['demo']) => {
    const options = { mode, order };
    writeFileSync(join(dir, 'classifier.json'), JSON.stringify({ order: ['demo'], features: { output: options, background: options } }));
  };
  const notices: string[] = [], sent: string[][] = [], previews: string[] = [], calls: string[] = [];
  let progress = 0;
  const ctx = {
    ui: { notify: (text: string) => notices.push(text) },
    modelRegistry: {
      getModelsOfType(_kind, provider) { calls.push(provider); return provider === 'missing' ? [] : [{ provider, id: 'jev-demo' }]; },
      getProviderAuthStatus: () => ({ configured: true }),
      async classify(_model, request) {
        calls.push('classify');
        return { stopReason: 'stop', answers: request.questions.wakeup
          ? { wakeup: { type: 'choice', choice: request.state.progress ? 'progress' : 'collect', confidence: 1 } }
          : Object.fromEntries(Object.keys(request.questions).map(k => [k, { type: 'bool', probability: 1 }])) };
      },
    },
  };
  const monitor = monitorWakeups(lines => sent.push(lines), () => progress++, choice => previews.push(choice));
  const push = (lines: string[], dropped = 0) => monitor.push(ctx, lines, dropped);
  let hook;
  outputFilter({ on(_name, fn) { hook = fn; }, registerCommand() {} });
  const output = (text: string, extra = {}) => hook({ toolName: 'bash', input: { command: 'node --test' },
    content: [{ type: 'text', text }], structuredContent: { exit_code: 0, truncated: false, output: text }, ...extra }, ctx);
  return { configure, calls, notices, output, push, monitor, sent, previews, progress: () => progress };
}

const repeated = (n: number) => Array(n).fill('worker ' + 'x'.repeat(160)).join('\n');
const stats = (feature: string) => classifierStats().find(row => row.feature === feature)!;

test('auto previews once, then applies Jev decisions', async t => {
  const f = fixture(t);
  f.configure('auto');
  const text = repeated(7);
  assert.equal(await f.output(text), undefined);
  assert.match(f.notices[0], /demo\/jev-demo: would omit/);
  assert.ok(hasSample('output', policyKey('output')));
  assert.match((await f.output(text)).structuredContent.output, /5 identical lines omitted/);
  f.push(['heartbeat']);
  await tick();
  assert.ok(hasSample('background', policyKey('background')));
  assert.deepEqual(f.previews, ['collect']);
  f.push(['still running', 'keepalive']);
  await tick();
  f.push(['heartbeat', 'progress: 99.9%']);
  await tick();
  assert.deepEqual(f.sent, [['heartbeat']]);
  assert.equal(f.progress(), 1);
  assert.match(f.monitor.takeSummary(), /2 earlier/);
  for (const feature of ['output', 'background']) {
    assert.equal(stats(feature).model, 'demo/jev-demo');
    assert.equal(stats(feature).cost, undefined);
    assert.equal(stats(feature).calls, stats(feature).applied + 1);
  }
  assert.equal(stats('background').avoidedWakeups, 2);
  assert.ok(stats('output').savedChars > 0);
  assert.equal(f.calls.filter(c => c === 'classify').length, 5);
});

test('off and shadow do not alter results; on preserves excluded output and bypass batches', async t => {
  const f = fixture(t);
  f.configure('off');
  assert.equal(await f.output(repeated(7)), undefined);
  f.push(['heartbeat']);
  assert.deepEqual(f.notices, []);
  assert.deepEqual(f.previews, []);
  f.configure('shadow');
  for (let i = 0; i < 2; i++) {
    assert.equal(await f.output(repeated(7)), undefined);
    f.push(['16%']); await tick();
  }
  assert.equal(f.notices.length, 2);
  assert.deepEqual(f.previews, ['progress', 'progress']);
  f.configure('on');
  assert.equal(await f.output(repeated(6)), undefined);
  assert.equal(await f.output(repeated(7), { isError: true }), undefined);
  assert.equal(await f.output(repeated(7), { parentToolCallId: 'nested' }), undefined);
  const tests = Array.from({ length: 7 }, (_, i) => `ok ${i + 1} - ${'y'.repeat(150)}`).join('\n');
  const text = `${repeated(6)}\nwarning: keep\n${tests}`;
  const result = await f.output(text);
  assert.ok(result.structuredContent.output.startsWith(`${repeated(6)}\nwarning: keep\n`));
  assert.match(result.content[0].text, /5 passing tests omitted/);
  f.push(['heartbeat', 'input required']);
  f.push(['100%']);
  f.push(['1%'], 3);
  f.push(Array(41).fill('heartbeat'));
  assert.equal(f.sent.length, 7);
  assert.equal(f.progress(), 0);
  assert.equal(f.calls.filter(c => c === 'classify').length, 5);
});

test('missing Jev preserves output and wakes the agent', async t => {
  const f = fixture(t);
  f.configure('on', ['missing']);
  assert.equal(await f.output(repeated(7)), undefined);
  f.push(['heartbeat']);
  await tick();
  assert.deepEqual(f.sent, [['heartbeat']]);
  assert.equal(f.calls.filter(call => call === 'classify').length, 0);
});
