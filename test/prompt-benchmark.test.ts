import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { promptCases, promptReport, benchmarkPrompts } from '../benchmarks/jev/prompt-benchmark.ts';
import { development } from '../benchmarks/jev/task-cases.ts';

const answer = (choice:string) => ({type:'choice' as const, choice, confidence:0.9, probabilities:{[choice]:1}});

test('synthetic routing probes exclude labels and private context, with a frozen option rotation', () => {
  const seen = new Set(development.map(([q])=>q));
  assert.equal(promptCases.length,260);
  for (const {request:{state,questions},expected,group} of promptCases) {
    assert.deepEqual(Object.keys(state),['public_hint']);
    const q = state.public_hint;
    assert.ok(typeof q === 'string' && !seen.has(q));
    seen.add(q);
    assert.deepEqual(Object.keys(questions),Object.keys(expected));
    for (const [k,label] of Object.entries(expected)) assert.ok(Object.hasOwn(questions[k].criteria,label));
    if (group === 'tasks') {
      assert.deepEqual(Object.keys(questions.base.criteria),['discussion','research','change','verify']);
      assert.deepEqual(questions.ru,questions.reordered);
      assert.equal(Object.keys(questions.reordered.criteria)[0],'verify');
    } else assert.deepEqual(Object.keys(questions.base.criteria),['none','discoverable','user_decision']);
  }
});

test('separate unnecessary questions from missed decisions; invalid responses never score', () => {
  const sample = promptCases.find(c=>c.group === 'blockers' && c.expected.base === 'user_decision')!;
  const answers = {base:answer('none'),tuned:answer('user_decision')};
  const report = promptReport([{sample,answers}]);
  assert.match(report[0],/wrong at ≥0.8 1\/1, user_decision FP 0 FN 1/);
  assert.match(report[1],/user_decision FP 0 FN 0/);
  for (const base of [answer('bogus'),{...answer('none'),confidence:NaN}]) {
    assert.throws(()=>promptReport([{sample,answers:{...answers,base}}]));
  }
  assert.throws(()=>promptReport([{sample,answers:{}}]));
});

test('provider replay requires confirmation and stops on a malformed answer without a retry', async () => {
  let calls=0, allow=false;
  const messages:string[]=[];
  const ctx = {hasUI:true,ui:{confirm:async (_title:string,msg:string)=>{
    assert.match(msg,/260 synthetic requests to demo\/typesafe\/jev-test/); return allow;
  }, notify:(msg:string)=>messages.push(msg)},modelRegistry:{
    getModelsOfType:()=>[{provider:'demo',id:'typesafe/jev-test'}],getProviderAuthStatus:()=>({configured:true}),
    classify:async ()=>{calls++;return {stopReason:'stop',answers:{}}},
  }} as unknown as ExtensionContext;
  await benchmarkPrompts(ctx,'demo',1000);
  assert.equal(calls,0);
  allow=true;
  await benchmarkPrompts(ctx,'demo',1000);
  assert.equal(calls,1);
  assert.match(messages.at(-1)!,/0\/260 complete, 1 attempts/);
  assert.match(messages.at(-1)!,/billed unavailable/);
});

test('manual continuation skips the ambiguous request and rejects invalid indices', async () => {
  const messages:string[]=[];
  const calls:unknown[]=[];
  const ctx = {hasUI:true,ui:{confirm:async (_title:string,msg:string)=>{
    assert.match(msg,/Send 1 synthetic requests .* starting at 260/);return true;
  }, notify:(msg:string)=>messages.push(msg)},modelRegistry:{
    getModelsOfType:()=>[{provider:'demo',id:'typesafe/jev-test'}],getProviderAuthStatus:()=>({configured:true}),
    classify:async (_model:unknown,request:unknown)=>{
      calls.push(request); return {stopReason:'stop',answers:{base:answer('none'),tuned:answer('discoverable')}};
    },
  }} as unknown as ExtensionContext;
  for (const arg of ['demo 0','demo 261','demo 2.5','demo 2 3']) await benchmarkPrompts(ctx,arg,1000);
  assert.equal(calls.length,0);
  await benchmarkPrompts(ctx,'demo 260',1000);
  assert.deepEqual(calls,[promptCases[259].request]);
  assert.match(messages.at(-1)!,/1\/1 complete/);
});
