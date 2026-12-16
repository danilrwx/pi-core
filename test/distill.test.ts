import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ClassifierResult } from '@earendil-works/pi-ai';
import { training } from '../extensions/classifier/distill-training.ts';
import { holdout } from '../extensions/classifier/distill-holdout.ts';
import { relevanceRequest, probabilities } from '../extensions/classifier/distill.ts';
import { inlineRequest, muPairs, muReport, pickMask } from '../extensions/classifier/mu.ts';
import { triggers } from '../extensions/classifier/trigger-cases.ts';
import { fit, metrics, predict, signals } from '../extensions/classifier/student.ts';

test('synthetic probes are disjoint, bounded, and never send labels', () => {
  assert.equal(training.length,400);
  assert.equal(holdout.length,40);
  const rows = [...training,...holdout];
  assert.equal(new Set(rows.map(r => r.query)).size,440);
  for (const [i,row] of rows.entries()) {
    assert.equal(new Set(row.passages).size,5);
    assert.equal(row.passages.length,5);
    const request = relevanceRequest(row,i);
    assert.equal(Object.keys(request.questions).length,5);
    assert.deepEqual(Object.keys(request.state),['query','candidates']);
    assert.ok(Buffer.byteLength(JSON.stringify(request)) <= 4096);
    assert.deepEqual(request,relevanceRequest({query:row.query,passages:row.passages},i));
  }
  for (const r of holdout) {
    assert.ok(r.relevant.every(i => Number.isInteger(i) && i>=0 && i<5));
    assert.equal(new Set(r.relevant).size,r.relevant.length);
  }
});

test('missing or malformed answers never train as negatives', () => {
  const answers = Object.fromEntries(Array.from({length:5},(_,i) => ['c'+i,{type:'bool' as const,probability:i/4}]));
  const result = {answers} as ClassifierResult;
  assert.deepEqual(probabilities(result),[0,0.25,0.5,0.75,1]);
  answers.c3.probability = NaN;
  assert.throws(() => probabilities(result));
  delete answers.c3;
  assert.throws(() => probabilities(result));
});

test('student is deterministic, uses soft labels and leaves lexical ablation independent of local output', () => {
  const rows = [{x:[1,0],y:0.1},{x:[1,1],y:0.9}];
  const w = fit(rows);
  assert.deepEqual(w,fit(rows));
  assert.ok(predict(w,[1,1]) > 0.8 && predict(w,[1,0]) < 0.2);
  assert.throws(() => fit([{x:[1],y:NaN}]));
  const low = Array(5).fill(0), high = Array(5).fill(1);
  assert.deepEqual(signals(training[0],low,true),signals(training[0],high,true));
  assert.notDeepEqual(signals(training[0],low),signals(training[0],high));
  assert.deepEqual(metrics([true,false,true,false],[true,true,false,false]),{correct:2,tp:1,fp:1,fn:1,f1:0.5});
});

test('Mu replay keeps passages paired and only adds the corresponding text to each question', () => {
  assert.equal(muPairs.length,64);
  assert.equal(triggers.length,24);
  assert.equal(new Set([...holdout,...triggers].map(row => row.query)).size,64);
  for (const [i,row] of [...holdout,...triggers].entries()) {
    const trigger = i >= holdout.length;
    const {requests:[base,inline],gold} = muPairs[i];
    assert.equal(new Set(row.passages).size,5);
    assert.equal(row.passages.length,5);
    assert.equal(gold.filter(Boolean).length,row.relevant.length);
    assert.deepEqual(inline,inlineRequest({query:row.query,passages:row.passages},trigger ? 0 : i,trigger));
    assert.deepEqual(inline.state,trigger ? {user_message:row.query} : {query:row.query});
    for (const [j,text] of row.passages.entries()) {
      const key = `c${j}`;
      assert.deepEqual(inline.questions[key].criteria,base.questions[key].criteria);
      assert.equal(inline.questions[key].instructions,trigger ? `Does this situation match \`user_message\`? ${text}` : `${base.questions[key].instructions} ${text}`);
    }
  }
});

test('Mu replay counts uncertain as unselected and separates trigger scores', () => {
  const lines = muReport([{group:'trigger',gold:[true,false,true],answers:[[0.8,0.2,0.7],[0.2,0.9,1]],elapsed:[2,3]}]);
  assert.equal(lines.length,2);
  assert.match(lines[0],/trigger state: 2\/3 TP 1 FP 0 FN 1 unsure 1/);
  assert.match(lines[1],/trigger inline: 1\/3 TP 1 FP 1 FN 1 unsure 0/);
});

test('local choice selects only one passage, preserves abstentions and rejects incomplete results', () => {
  const result = (choice:string) => ({type:'choice',choice});
  for (const [i,{pick}] of muPairs.entries()) {
    const row = [...holdout,...triggers][i];
    assert.deepEqual(pick.state,{query:row.query});
    const q = pick.questions.pick;
    assert.ok(q.type === 'choice');
    assert.deepEqual(Object.values(q.criteria),[...row.passages,'None of the above.']);
    assert.ok(Buffer.byteLength(JSON.stringify(pick)) <= 4096);
  }
  assert.deepEqual(pickMask(result('none'),3),[0,0,0]);
  assert.throws(() => pickMask(result('c3'),3));
  assert.throws(() => pickMask(undefined,3));
  const answers = [[0,0,0],[1,1,1],pickMask(result('c1'),3)];
  const report = muReport([{group:'trigger',gold:[true,true,false],answers,elapsed:[4,3,2]}]);
  assert.match(report[2],/choice: 2\/3 TP 1 FP 0 FN 1/);
});
