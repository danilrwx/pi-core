import assert from 'node:assert/strict';
import test from 'node:test';
import { directReport, directComparison, decodeObservation, juliaLevel, juliaReport, juliaRequests, searchJulia } from '../extensions/classifier/julia-search.ts';
import { validation } from '../extensions/classifier/task-cases.ts';
import { levels } from '../flow/task-profile.ts';

test('each reference comparison swaps only the candidate positions',()=>{
  const pairs=juliaRequests('candidate','pair');
  assert.equal(pairs.length,16);
  for(let i=0;i<pairs.length;i+=2) {
    const [first,second]=pairs.slice(i,i+2);
    assert.deepEqual(first.questions,second.questions);
    assert.deepEqual(first.state,{A:'candidate',B:second.state.A});
    assert.deepEqual(second.state,{A:first.state.B,B:'candidate'});
  }
  const tree=juliaRequests('candidate','tree');
  assert.equal(tree.length,4);
  for(const request of tree) {
    assert.deepEqual(request.state,{task:'candidate'});
    const q=request.questions;
    for(const [a,b] of [[q.direct,q.reverse],[q.ru,q.reverseRu]]) {
      assert.deepEqual(Object.values(a.criteria),Object.values(b.criteria).reverse());
    }
  }
});

test('probabilities follow the task, not the position; disagreements count before averaging',()=>{
  const pairs=Array.from({length:16},(_,i)=>i%2?[0.25,1]:[0.75,1]);
  const row=decodeObservation('pair',1,pairs);
  assert.equal(row.flips,8);
  assert.deepEqual(row.values,Array(4).fill([0.75,0.5,0.75,0.5]));
  assert.throws(()=>decodeObservation('pair',1,pairs.slice(1)));
  const tree=decodeObservation('tree',1,Array(4).fill([0.25,0.75,0.25,0.75]));
  assert.deepEqual(tree.values,Array(4).fill(Array(4).fill(0.75)));
});

// A different informative prompt at every boundary; constant alternatives cannot split either side.
function fixture(gold:number) {
  const values=Array.from({length:4},(_,i)=>Array.from({length:4},(_,j)=>j===i?(gold>i?1:0):0.5));
  return {gold,values,flips:0};
}

test('search recovers the full four-way combination and evaluates only a complete holdout',()=>{
  const dev=levels.map((_,i)=>fixture(i));
  const winner=searchJulia(dev);
  assert.deepEqual(winner.policy.map(g=>g.variant),[0,1,2,3]);
  assert.deepEqual(dev.map(r=>juliaLevel(r,winner.policy)),[0,1,2,3,4]);
  assert.throws(()=>searchJulia(dev.slice(1)));
  assert.throws(()=>juliaReport('tree',winner,dev));
  const rows=validation.map(([,,label])=>fixture(levels.indexOf(label)));
  assert.match(juliaReport('tree',winner,rows),/Validation: 200\/200 exact/);
});

test('direct comparison is binary and uses both option orders',()=>{
  const {questions}=directComparison('candidate');
  assert.deepEqual(Object.values(questions.skill0.criteria),Object.values(questions.skill1.criteria).reverse());
  assert.throws(()=>directReport([]));
  const rows=validation.map(([,,label])=>levels.indexOf(label)>=3?[1,0,0,1]:[0,1,1,0]);
  assert.match(directReport(rows),/time .*200\/200, FN 0 FP 0, reversals 0\nDirect skill .* 0\/200, FN 80 FP 120/);
});
