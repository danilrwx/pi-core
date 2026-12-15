import assert from 'node:assert/strict';
import test from 'node:test';
import {assess} from './complexity.ts';
import {estimateUsd, ladderFor, pickModel} from './ladder.ts';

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
