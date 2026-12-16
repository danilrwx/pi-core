import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ClassifierContext } from '@earendil-works/pi-ai';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { routeQuestions } from '../flow/routing.ts';
import { classifierStats, resetSample } from '../extensions/lib/classifier-stats.ts';

// Stub only the managed worker. Exercise actual routing, timers, measurement,
// policy sampling and probeClassifier against a fully in-memory registry.
const worker = 'data:text/javascript,' + encodeURIComponent(`
  export const fake = {};
  export const readyOnDisk = () => true;
  export const localModel = () => ({provider:'local',id:'fixture'});
  export const classifyLocal = (...args) => fake.run(...args);
`);
const { fake } = await import(worker);
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './local-classifier.ts' && context.parentURL?.endsWith('/lib/classifier.ts')) {
    return { shortCircuit: true, url: worker };
  }
  return next(specifier, context);
} });
const { classifyRoute } = await import('../extensions/orchestrator/cascade.ts').finally(() => hooks.deregister());

const request = (rate = false) => structuredClone({ state: { public_hint: 'Explain or inspect the build?' },
  questions: routeQuestions(rate) }) as ClassifierContext;
const usage = (n: number) => ({ input: n, output: 2, cacheRead: 3, cacheWrite: 4, totalTokens: n + 9,
  cost: { input: n, output: 0, cacheRead: 0, cacheWrite: 0, total: n, totalFromProvider: true } });
const response = (intent = 0.6, blocker = 0.99, n = 1) => ({ stopReason: 'stop', usage: usage(n), answers: {
  intent: { type: 'choice', choice: 'research', confidence: intent },
  blocker: { type: 'choice', choice: 'none', confidence: blocker },
} });
const stats = () => classifierStats().find(row => row.feature === 'orchestrator');

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-cascade-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  resetSample('orchestrator');
  t.after(() => {
    resetSample('orchestrator');
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir, { recursive: true, force: true });
  });
  const order = ['local', 'demo', 'backup'];
  const configure = (entry: unknown = { mode: 'on', order }) => writeFileSync(join(dir, 'classifier.json'),
    JSON.stringify({ order, features: { orchestrator: entry } }));
  const calls: string[] = [];
  const replies: { local: () => unknown; remote: () => unknown } = {
    local: () => response(), remote: () => response(0.95, 0.95, 5),
  };
  fake.run = async () => { calls.push('worker'); return replies.local(); };
  const ctx = { modelRegistry: {
    getModelsOfType: (_type: string, provider: string) => [{ provider, id: provider === 'other' ? 'judge' : 'typesafe/jev-test' }],
    getProviderAuthStatus: () => ({ configured: true }),
    async classify(model: {provider:string}, body: ClassifierContext, options: {maxRetries:number; onResponse(r:{status:number}):void}) {
      calls.push(model.provider);
      assert.equal(options.maxRetries, 0);
      assert.deepEqual(body.state, request().state);
      if (model.provider === 'unfunded') {
        options.onResponse({ status: 402 });
        return { stopReason: 'error', answers: {} };
      }
      return replies.remote();
    },
  } } as unknown as ExtensionContext;
  const run = (body = request(), signal = new AbortController().signal, threshold = 0.8) => classifyRoute(ctx, body, signal, threshold);
  return { calls, configure, replies, run, order };
}

test('one authorized Jev probe, counts both calls and combines tokens, cache and billed costs', async t => {
  const f = fixture(t);
  f.configure({ mode: 'on', order: ['local', 'other/judge', 'demo', 'backup'] });
  const before = stats()?.calls ?? 0;
  const result = await f.run();
  assert.deepEqual(f.calls, ['worker', 'demo']);
  assert.equal(result.key, 'demo/typesafe/jev-test');
  assert.equal(result.result.answers.intent.type, 'choice');
  assert.deepEqual(result.result.usage, { ...usage(6), output: 4, cacheRead: 6, cacheWrite: 8, totalTokens: 24 });
  assert.equal(stats()?.calls, before + 2);
  assert.equal(stats()?.model, 'multiple');
  assert.equal(stats()?.applied, 0);
});

test('implicit order, inherited global order, explicit local-only, shadow and first auto call never escalate', async t => {
  const f = fixture(t);
  assert.equal((await f.run()).key, 'openrouter/typesafe/jev-test');
  assert.deepEqual(f.calls, ['openrouter']);
  for (const entry of ['on', { mode: 'on', order: ['local'] }, { mode: 'shadow', order: f.order },
    { mode: 'auto', order: f.order }]) {
    f.configure(entry);
    await f.run();
  }
  assert.deepEqual(f.calls, ['openrouter', ...Array(4).fill('worker')]);
  await f.run();
  assert.deepEqual(f.calls.slice(-2), ['worker', 'demo']);
  f.configure({ mode: 'on', order: ['demo', 'local', 'backup'] });
  f.replies.remote = () => response();
  await f.run();
  assert.deepEqual(f.calls.slice(7), ['demo']);
});

test('incomplete, invalid or failed local results never reach another provider', async t => {
  const f = fixture(t);
  f.configure();
  f.replies.local = () => ({ ...response(), answers: { intent: response().answers.intent } });
  await f.run();
  f.replies.local = () => response(NaN);
  await f.run();
  f.replies.local = () => response();
  await f.run(request(true));
  f.replies.local = () => { throw Error('worker offline'); };
  await assert.rejects(f.run());
  assert.deepEqual(f.calls, Array(4).fill('worker'));
});

test('only intent or blocker below the floor can trigger a probe, never difficulty alone', async t => {
  const f = fixture(t);
  f.configure();
  f.replies.local = () => ({ ...response(), answers: { ...response(0.8, 0.8).answers,
    difficulty: { type: 'score', score: 2, confidence: 0.1 } } });
  await f.run(request(true));
  assert.deepEqual(f.calls, ['worker']);
  f.replies.local = () => response(1, 0.85);
  await f.run(request(), undefined, 0.9);
  assert.deepEqual(f.calls, ['worker', 'worker', 'demo']);
});

test('malformed, uncertain and failed probes retain the below-floor decision, not partial answers or retries', async t => {
  const f = fixture(t);
  f.configure();
  const errors = stats()?.errors ?? 0;
  f.replies.remote = () => ({ ...response(), answers: { intent: response(1).answers.intent } });
  const invalid = await f.run();
  assert.equal(invalid.managedLocal, true);
  assert.equal(invalid.result.usage?.totalTokens, 20);
  f.replies.remote = () => response(0.99, 0.3);
  assert.equal((await f.run()).managedLocal, true);
  f.replies.remote = () => { throw Error('offline'); };
  assert.equal((await f.run()).managedLocal, true);
  assert.deepEqual(f.calls, ['worker', 'demo', 'worker', 'demo', 'worker', 'demo']);
  assert.equal(stats()?.errors, errors + 2);
});

test('HTTP 402 on a pinned probe never falls through to another provider', async t => {
  const f = fixture(t);
  f.configure({ mode: 'on', order: ['local', 'unfunded/typesafe/jev-test', 'backup'] });
  const result = await f.run();
  assert.equal(result.managedLocal, true);
  assert.deepEqual(result.result.usage, usage(1));
  assert.deepEqual(f.calls, ['worker', 'unfunded']);
});

test('reject extra data, modified routing questions, invalid hints, disabled policy and pre-abort', async t => {
  const f = fixture(t);
  f.configure();
  const altered = request();
  altered.questions.intent.instructions = 'not approved';
  for (const body of [altered, { ...request(), images: [] }, { ...request(), state: { public_hint: 'ok', private: 'no' } },
    { ...request(), state: { public_hint: ' ' } }, { ...request(), state: { public_hint: 'x'.repeat(2001) } }]) {
    await assert.rejects(f.run(body));
  }
  await assert.rejects(f.run(request(), AbortSignal.abort()));
  f.configure('off');
  await assert.rejects(f.run());
  assert.deepEqual(f.calls, []);
});

test('policy revocation while local is running blocks disclosure; caller deadline bounds a stalled probe', async t => {
  const f = fixture(t);
  f.configure();
  f.replies.local = () => { f.configure('off'); return response(); };
  await f.run();
  assert.deepEqual(f.calls, ['worker']);
  f.configure();
  f.replies.local = () => response();
  f.replies.remote = () => sleep(100).then(() => response(1));
  await assert.rejects(f.run(request(), AbortSignal.timeout(30)), { name: 'TimeoutError' });
  assert.deepEqual(f.calls, ['worker', 'worker', 'demo']);
});

test('ordinal uncertainty alone never escalates and invalid mass cannot authorize a second call', async t=>{
  const f=fixture(t);
  f.configure();
  const body={...request(),questions:routeQuestions(false,true)};
  const rated=(intent:number,expert=0.25)=>({...response(),answers:{...response(intent).answers,
    ordinal:{type:'choice',choice:'medium',confidence:0.1,probabilities:{trivial:0,easy:0,medium:0.55,hard:0.2,expert}}}});
  f.replies.local=()=>rated(1);
  await f.run(body);
  f.replies.local=()=>rated(0.5,1);
  await f.run(body);
  assert.deepEqual(f.calls,['worker','worker']);
  f.replies.local=()=>rated(0.5);
  f.replies.remote=()=>rated(1);
  assert.equal((await f.run(body)).key,'demo/typesafe/jev-test');
  await assert.rejects(f.run({...body,questions:routeQuestions(true,true)}));
  assert.deepEqual(f.calls,['worker','worker','worker','demo']);
});
