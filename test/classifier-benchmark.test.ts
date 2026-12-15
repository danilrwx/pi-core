import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calibrate, cascade, dataset, decode } from '../extensions/classifier/benchmark.ts';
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
