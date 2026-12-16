import assert from 'node:assert/strict';
import test from 'node:test';
import {assess} from './complexity.ts';
import {estimateUsd, ladderFor, parsePresets, pickModel} from './ladder.ts';

const catalog = { provider:'demo', ladders:{
  sample:['demo/light','middle','expert'].map((id,i)=>({id,usd_per_million:{input:i+1,output:i+2,cache_read:0.1}}))
}};

test('provider presets are optional, scoped and validated', () => {
  const ladder = ladderFor({model_preset:'sample'}, catalog);
  assert.deepEqual([0,1.5,3].map(d=>pickModel(ladder,d).id), ['demo/light','middle','expert']);
  assert.equal(ladderFor({model_preset:'sample'},undefined,ladder),ladder);
  assert.throws(() => ladderFor({model_preset:'sample'}), /unknown model preset/);
  assert.throws(() => ladderFor({model_preset:'sample'}, {...catalog,ladders:{sample:[]}}), /invalid model preset/);
});

test('current and subscription presets need no provider extension', () => {
  assert.equal(ladderFor({model_preset:'current'}).models[0].usd_per_million,null);
  assert.equal(ladderFor({model_preset:'gpt'}).models[0].billing,'subscription');
});

test('judge can raise local difficulty but cannot demote a risky task or a repair', () => {
  const run = {plan:{request:'lookup'}, files:{file:'source'}, routing:{difficulty:2.4}};
  assert.equal(assess(run,'research').difficulty,2.4);
  assert.equal(assess({...run,attempt:2},'executor').difficulty,3);
  assert.equal(assess({...run,plan:{risk_review:true}},'review').difficulty,3);
});

test('reference cost requires all token counts and a known rate', () => {
  const price = pickModel(ladderFor({model_preset:'sample'}, catalog), 1.5).usd_per_million;
  const usage = {uncached_input:10000, cached_input:20000, cache_write:0, output:1000};
  assert.equal(estimateUsd(price, usage), 0.025);
  assert.equal(estimateUsd(null, usage), null);
  assert.equal(estimateUsd(price, {...usage, cache_write:10}), null);
  assert.equal(estimateUsd(price, {...usage, cached_input:null}), null);
});


test('custom presets support one through five models, nested IDs and inclusive thresholds',()=>{
  const choose = (steps:unknown) => ladderFor({model_preset:'mix'},undefined,undefined,parsePresets({mix:steps}));
  for(const size of [2,3,4,5]) {
    const ladder = choose(Array.from({length:size},(_,i)=>'demo/path/model-'+i));
    for(let i=0;i<size;i++) assert.equal(pickModel(ladder,3*i/(size-1)).id,'path/model-'+i);
  }
  for (const steps of [['demo/path/only'], [{model:'demo/path/only',from:0}]]) {
    const single = choose(steps);
    for (const score of [0,1.5,3]) assert.equal(pickModel(single,score).id,'path/only');
  }
  assert.throws(()=>parsePresets({model:['demo/path/only']}));
  const mix = choose([{model:'demo/light',from:0},{model:'openai/large',from:2}]);
  assert.equal(pickModel(mix,1.99).provider,'demo');
  assert.equal(pickModel(mix,2).billing,'subscription');
  assert.equal(pickModel(mix,3).provider,'openai');
  for (const bad of [[],[{model:'a/b',from:1}],Array(6).fill('a/b'),['bad','b/b'],['a/b',{model:'b/b',from:1}],
    ...[[0,0],[1,2],[0,2,1],[0,4]].map(xs=>xs.map(from=>({model:'a/b',from})))]) assert.throws(()=>choose(bad));
  assert.throws(()=>parsePresets({gpt:['a/b','b/b']}));
  const injected = ladderFor({model_preset:'other'},{provider:'demo',ladders:{other:[{...catalog.ladders.sample[0],...{provider:'elsewhere'}}]}});
  assert.equal(pickModel(injected,1).provider,'demo');
});
