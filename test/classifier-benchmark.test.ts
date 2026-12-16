import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { benchmark, dataset, decode } from '../benchmarks/jev/benchmark.ts';
import { features } from '../extensions/lib/classifier-config.ts';

test('Jev probes are distinct and never include labels in the request envelope', () => {
  assert.equal(dataset.length,160);
  assert.equal(new Set(dataset.map(c => JSON.stringify(c.request))).size,160);
  for (const c of dataset) {
    assert.deepEqual(Object.keys(c.request).sort(),['questions','state']);
    assert.deepEqual(Object.keys(c.request.questions),[c.key]);
  }
  for (const group of [...features,'memory ranking','sessions ranking']) {
    const rows = dataset.filter(c => c.group === group);
    assert.equal(rows.length,20);
    if (typeof rows[0].expected === 'boolean') assert.equal(rows.filter(c => c.expected).length,10);
  }
});

test('invalid answers are not counted as negative votes; ranking requires the exact choice', () => {
  const c = dataset.find(c => c.key === 'pick')!;
  const b = dataset.find(c => c.request.questions[c.key].type === 'bool')!;
  assert.equal(decode(c,{type:'choice',probabilities:{},choice:'other',confidence:1}),undefined);
  assert.equal(decode(c,{type:'choice',probabilities:{},choice:'b',confidence:1}),'b');
  assert.equal(decode(b,{type:'bool',probability:NaN}),undefined);
  assert.equal(decode(c,{type:'bool',probability:0.9}),undefined);
  assert.equal(decode(b,{type:'bool',probability:0.8}),true);
  assert.equal(decode(b,{type:'bool',probability:0.79}),false);
});

test('benchmark requires consent, honors cancellation and stops on provider failure without fallback', async t => {
  const dir = mkdtempSync(join(tmpdir(),'jev-probes-'));
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = old;
    rmSync(dir,{recursive:true,force:true});
  });
  const calls:string[] = [], notices:string[] = [];
  let consent = false;
  const controller = new AbortController();
  const ctx = {hasUI:true, signal:controller.signal,
    ui:{confirm:async () => consent,notify:(s:string) => notices.push(s)},
    modelRegistry:{
      getModelsOfType:(_:string,provider:string) => [{provider,id:'jev-test'}],
      getProviderAuthStatus:() => ({configured:true}),
      async classify(model:{provider:string}) { calls.push(model.provider); throw new Error('unavailable'); },
    },
  } as unknown as ExtensionContext;
  await benchmark(ctx,'demo/unknown');
  assert.match(notices.at(-1)!, /\/jev benchmark \[PROVIDER/);
  const { benchmarkPrompts } = await import('../benchmarks/jev/prompt-benchmark.ts');
  await benchmarkPrompts(ctx,'flant 0',2500,'battery');
  assert.match(notices.at(-1)!, /Use \/jev benchmark battery/);
  await benchmark(ctx);
  assert.equal(calls.length,0);
  consent = true;
  await benchmark(ctx);
  assert.deepEqual(calls,['openrouter']);
  assert.match(notices.at(-1)!,/0\/160 answered, 1 attempted.*Provider cost unavailable/s);
  controller.abort();
  await benchmark(ctx,'flant');
  assert.equal(calls.length,1);
});
