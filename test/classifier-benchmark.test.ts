import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calibrate, cascade, dataset, decode, policyCases, ruleDecision, consensus, directCases, rankingProbe, memoryPairs } from '../extensions/classifier/benchmark.ts';
import { rankingCases } from '../extensions/classifier/ranking-cases.ts';
import { features } from '../extensions/lib/classifier-config.ts';

test('benchmark requests are distinct, balanced, and exclude labels and split metadata', () => {
  assert.equal(dataset.length,240);
  assert.equal(new Set(dataset.map(c => c.id)).size,240);
  assert.equal(new Set(dataset.map(c => JSON.stringify(c.request))).size,240);
  for (const c of dataset) {
    assert.deepEqual(Object.keys(c.request).sort(),['questions','state']);
    assert.deepEqual(Object.keys(c.request.questions),[c.key]);
    assert.equal(c.request.questions[c.key].type,c.positive ? 'choice' : 'bool');
  }
  for (const feature of features) for (const split of ['calibration','validation']) {
    const rows = dataset.filter(c => c.feature === feature && c.split === split);
    assert.equal(rows.length,20);
    assert.equal(rows.filter(c => c.expected).length,10);
  }
  assert.equal(dataset.filter(c => c.id.includes(':stress:')).length,32);
});

test('unknown choices, invalid probabilities and wrong types are not negative votes', () => {
  const c = dataset.find(c => c.feature === 'orchestrator')!;
  const b = dataset.find(c => c.feature === 'memory')!;
  assert.equal(decode(c,{type:'choice',probabilities:{},choice:'other',confidence:1},0),undefined);
  assert.equal(decode(b,{type:'bool',probability:NaN},0),undefined);
  assert.equal(decode(c,{type:'bool',probability:0.9},0),undefined);
  assert.equal(decode(c,{type:'choice',probabilities:{},choice:'verify',confidence:0.9},1)?.strength,0.9);
  assert.equal(decode(c,{type:'choice',probabilities:{},choice:'research',confidence:0.9},1)?.strength,0);
  assert.equal(decode(b,{type:'bool',probability:0.1},0)?.confidence,0.9);
});

const score = (p:number) => ({strength:p,confidence:Math.max(p,1-p),ms:2});
test('calibration ignores validation, incomplete splits and gains with new false positives', () => {
  const rows = dataset.filter(c => c.feature === 'memory');
  const scores = new Map(rows.map(c => [c.id,score(c.split === 'validation' ? 0.9 : c.expected ? 0.75 : 0.1)]));
  assert.equal(calibrate(scores).get('memory'),0.7);
  const id = rows.find(c => c.split === 'calibration' && !c.expected)!.id;
  scores.set(id,score(0.71));
  assert.equal(calibrate(scores).get('memory'),0.8);
  scores.delete(id);
  assert.equal(calibrate(scores).get('memory'),0.8);
});

test('cascade uses paired validation scores only, with no imputation for missing answers', () => {
  const [a,b,c,d] = dataset.filter(c => c.split === 'validation').map(c => c.id);
  const scores = new Map([[a,score(0.8)],[b,score(0.1)],[c,score(0.55)],[d,score(0.6)]]);
  const sim = cascade(scores,new Map([[b,score(0.99)],[c,score(0.9)]]));
  assert.equal(sim.calls,2);
  assert.equal(sim.scores.size,3);
  assert.equal(sim.scores.get(b)?.strength,0.1);
  assert.deepEqual(sim.scores.get(c),{...score(0.9),ms:4});
});

test('policy replay uses disjoint balanced requests and skips only deterministic decisions', () => {
  const all = [...dataset, ...policyCases];
  assert.equal(new Set(all.map(c => JSON.stringify(c.request))).size,360);
  assert.equal(new Set(all.map(c => c.id)).size,360);
  for (const feature of features) {
    const rows = policyCases.filter(c => c.feature === feature);
    assert.equal(rows.length,20);
    assert.equal(rows.filter(c => c.expected).length,10);
    for (const c of rows) {
      const decision = ruleDecision(c);
      assert.equal(ruleDecision({...c, expected:!c.expected}),decision);
      if (feature === 'background' || feature === 'output') assert.equal(decision,c.expected);
      else if (feature === 'skills') assert.notEqual(decision,true);
      else assert.equal(decision,undefined);
    }
  }
  assert.equal(policyCases.filter(c => ruleDecision(c) !== undefined).length,49);
});

test('direct comparison uses 80 semantic probes plus 40 balanced unseen passage selections', () => {
  assert.equal(directCases.length,120);
  assert.equal(new Set(directCases.map(c => c.id)).size,120);
  assert.equal(new Set([...policyCases,...dataset,...directCases].map(c => JSON.stringify(c.request))).size,400);
  assert.ok(directCases.every(c => c.split === 'validation' && !['background','output'].includes(c.feature)));
  for (const feature of ['memory','sessions']) {
    const rows = rankingCases.filter(c => c.feature === feature);
    for (const label of [null,0,1,2]) assert.equal(rows.filter(c => c.expected === label).length,5);
    for (const row of rows) {
      const {request} = rankingProbe(row);
      assert.deepEqual(request.state,{query:row.query});
      assert.deepEqual(request,rankingProbe({...row,id:'other',expected:row.expected === null ? 1 : null}).request);
      assert.equal(new Set(row.candidates).size,3);
      for (const shift of [0,1,2]) {
        const q = rankingProbe(row,shift).request.questions.pick;
        assert.equal(q.type,'choice');
        assert.equal(q.criteria.a,row.candidates[shift]);
      }
    }
  }
});

test('consensus maps rotated labels back to passages and distinguishes missing from abstention', () => {
  assert.equal(consensus(['a','c','b']),0);
  assert.equal(consensus(['b','a','c']),1);
  assert.equal(consensus(['c','b','a']),2);
  assert.equal(consensus(['none']),null);
  assert.equal(consensus(['a','a','a']),null);
  assert.equal(consensus(['a',undefined,'b']),undefined);
  assert.equal(consensus(['invalid']),undefined);
});

test('hard pairs change question format without leaking passage position or gold labels', () => {
  const pairs = rankingCases.filter(c => c.feature === 'memory').flatMap(memoryPairs);
  assert.equal(pairs.length,60);
  assert.equal(pairs.filter(p => p.original.expected).length,15);
  for (const {original,reformatted} of pairs) {
    assert.equal(original.expected,reformatted.expected);
    assert.equal(original.id,reformatted.id);
    assert.equal(original.request.questions.c0.type,'bool');
    const q = reformatted.request.questions.pick;
    assert.equal(q.type,'choice');
    const state = original.request.state as {query:string; candidates:{description:string}[]};
    assert.deepEqual(reformatted.request.state,{query:state.query});
    assert.equal(q.criteria.a,state.candidates[0].description);
  }
});
