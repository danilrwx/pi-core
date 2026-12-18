import test from 'node:test';
import assert from 'node:assert/strict';
import { batteryQuestions, batteryScores, ordinalQuantile, readBattery } from '../benchmarks/jev/battery.ts';
import { batteryCases, batteryReport, quantileCases, quantileReport } from '../benchmarks/jev/battery-benchmark.ts';
import { benchmarkPrompts } from '../benchmarks/jev/prompt-benchmark.ts';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

const flag = (probability:number) => ({type:'bool' as const, probability});
const score = (score:number) => ({type:'score' as const, score, confidence:0.9});
const step = Object.fromEntries(Object.keys(batteryQuestions().step.criteria).map(k=>[k, Number(k==='design')]));
const answers = {
  step:{type:'choice' as const, choice:'design', probabilities:step, confidence:1},
  difficulty:score(1.5), reasoning:score(2.4), costly:flag(0.6), specified:flag(0), design:flag(1),
  diagnose:flag(0), parallel:flag(0), rated:score(3),
  ordinal:{type:'choice' as const,choice:'hard',confidence:0.5,
    probabilities:{trivial:0,easy:0,medium:0.25,hard:0.5,expert:0.25}},
};

test('ordinal quantile includes the boundary; reasoning is not averaged into difficulty',()=>{
  const s=batteryScores(answers,'test');
  assert.equal(s.quantile,3);
  assert.equal(s.expected,3);
  assert.equal(s.mu,2);
  assert.equal(s.distill,4);
  assert.equal(readBattery(answers,'test').thinking,'high');
  assert.equal(readBattery({...answers,costly:flag(0.59)},'test').distill,3);
  for(const patch of [{step:{...answers.step,choice:'lookup'}},{ordinal:{...answers.ordinal,probabilities:{}}},
    {parallel:flag(-1)},{difficulty:score(4)},{rated:score(NaN)}]) {
    assert.throws(()=>batteryScores({...answers,...patch},'test'));
  }
});

test('Q80 uses the full ordinal distribution and rejects invalid quantiles',()=>{
  assert.equal(ordinalQuantile(answers.ordinal,0.8),4);
  for(const q of [0,-1,1.01,NaN]) assert.throws(()=>ordinalQuantile(answers.ordinal,q));
});

test('balanced bounded battery requests require separate provider confirmation',async()=>{
  assert.equal(new Set(batteryCases.map(c=>c.request.state.public_hint)).size,40);
  for(const gold of [0,1,2,3,4]) for(const ru of [true,false]) {
    assert.equal(batteryCases.filter(c=>c.gold===gold && /[а-яё]/i.test(String(c.request.state.public_hint))===ru).length,4);
  }
  for(const {request} of batteryCases) {
    assert.deepEqual(Object.keys(request.state),['public_hint']);
    assert.ok(Buffer.byteLength(JSON.stringify(request))<=4096);
  }
  assert.match(batteryReport(batteryCases.map(sample=>({sample,answers})))[0],/8\/40 exact/);
  let confirmed=false,calls=0;
  const ctx={hasUI:true,ui:{confirm:async(title:string,msg:string)=>{
    assert.equal(title,'Compare step battery?');assert.match(msg,/40 synthetic/);confirmed=true;return false;
  }},modelRegistry:{getModelsOfType:()=>[{provider:'demo',id:'typesafe/jev-test'}],
    getProviderAuthStatus:()=>({configured:true}),classify:async()=>{calls++}}} as unknown as ExtensionContext;
  await benchmarkPrompts(ctx,'demo',1000,'battery');
  assert.ok(confirmed);assert.equal(calls,0);
});

test('difficulty sweep keeps labels out of both prompts and separates held-out errors',()=>{
  assert.equal(new Set(quantileCases.map(c=>c.request.state.public_hint)).size,300);
  for(const {request} of quantileCases) {
    assert.deepEqual(Object.keys(request.state),['public_hint']);
    assert.deepEqual(Object.keys(request.questions),['ordinal','ru']);
    assert.ok(Buffer.byteLength(JSON.stringify(request))<=4096);
  }
  const lines=quantileReport(quantileCases.map(sample=>({sample,answers:{...answers,ru:answers.ordinal}})));
  assert.equal(lines.length,36);
  assert.match(lines[0],/^development ordinal .*\/100 exact/);
  assert.ok(lines.includes('validation ru q0.75: 40/200 exact, under 40, over 120, expert FN 40 FP 0'));
  assert.ok(lines.includes('validation ordinal q0.8: 40/200 exact, under 0, over 160, expert FN 0 FP 160'));
});
