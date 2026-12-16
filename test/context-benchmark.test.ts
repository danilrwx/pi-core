import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClassifierContext } from '@earendil-works/pi-ai';
import { benchmarkContext, replayContext } from '../extensions/classifier/context-benchmark.ts';

const thresholds = {memory:0.8, sessions:0.8};
function votes(request: ClassifierContext, probability: number) {
  return Object.fromEntries(Object.keys(request.questions).map(key => [key, {type:'bool' as const, probability}]));
}

test('real shortlist bypasses Julia for strong rules; no excerpt means full context, not a hit', async () => {
  const requests: ClassifierContext[] = [];
  const result = await replayContext(async request => {
    requests.push(request);
    return votes(request, 0.79);
  }, thresholds);
  assert.equal(requests.length, 18 + 20);
  assert.deepEqual(result.memory, {scored:24, exact:8, tp:11, fp:3, fn:18, missing:0});
  assert.deepEqual(result.session, {excerpts:0, retained:0, missed:0, unsupported:0, full:20, missing:0});
  for (const [i, request] of requests.entries()) {
    assert.deepEqual(Object.keys(request.state).sort(), ['candidates','query']);
    const candidates = request.state.candidates;
    assert.ok(Array.isArray(candidates) && candidates.length > 0);
    for (const c of candidates) assert.deepEqual(Object.keys(c).sort(),
      i < 18 ? ['description','id','tags','type'] : ['id','snippet']);
  }
});

test('managed selection scores evidence actually kept, including distractors and no-answer cases', async () => {
  const predict = async (request: ClassifierContext) => votes(request, 0.8);
  const result = await replayContext(predict, thresholds);
  assert.deepEqual(result.memory, {scored:24, exact:4, tp:22, fp:24, fn:7, missing:0});
  assert.deepEqual(result.session, {excerpts:20, retained:14, missed:1, unsupported:5, full:0, missing:0});
  assert.deepEqual(await replayContext(predict, thresholds), result);
});

test('missing or malformed predictions are not negative votes or full-context fallbacks', async () => {
  let calls = 0;
  const result = await replayContext(async request => {
    if (++calls % 3 === 0) throw new Error('offline');
    const answers = votes(request, calls % 3 === 1 ? NaN : 1);
    if (calls % 3 === 2) delete answers.c0;
    return answers;
  }, thresholds);
  assert.equal(calls, 38);
  assert.equal(result.memory.missing, 18);
  assert.equal(result.memory.scored, 6);
  assert.deepEqual(result.session, {excerpts:0, retained:0, missed:0, unsupported:0, full:0, missing:20});
});

test('cancelled command never consults a provider, session or memory store', async () => {
  const messages: string[] = [];
  const ctx = {signal:AbortSignal.abort(), ui:{notify:(text:string) => messages.push(text)},
    get modelRegistry(): never { throw new Error('unexpected provider lookup'); }};
  await benchmarkContext(ctx as unknown as Parameters<typeof benchmarkContext>[0]);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /cancelled|requires managed local Julia/);
});
