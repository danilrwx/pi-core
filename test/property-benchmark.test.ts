import test from 'node:test';
import assert from 'node:assert/strict';
import { difficultyReport, keys, probabilities, propertyRequest, propertyStats, splits, trainOrdinal } from '../extensions/classifier/property-benchmark.ts';
import { holdout } from '../extensions/classifier/property-holdout.ts';

test('synthetic holdout has no exact overlap and labels never enter the request',()=>{
  const texts=Object.values(splits).flat().map(r=>r.text);
  assert.equal(new Set(texts).size,texts.length);
  assert.deepEqual(Object.values(splits).map(rows=>rows.length),[100,200,50]);
  for(const [text,,labels] of holdout) {
    assert.ok(labels.every(label=>keys.includes(label)));
    const request=propertyRequest(text);
    assert.deepEqual(request.state,{task:text});
    assert.deepEqual(request.questions,propertyRequest('unrelated').questions);
    assert.equal(Object.keys(request.questions).length,10);
  }
  for(let i=0;i<5;i++) for(const ru of [true,false])
    assert.equal(holdout.filter(([text,y])=>y===i && /[а-яё]/i.test(text)===ru).length,5);
});

test('decodes by name and rejects incomplete, wrong-type or invalid probabilities',()=>{
  const answers=Object.fromEntries(keys.map((k,i)=>[k,{type:'bool' as const,probability:i/10}]).reverse());
  assert.deepEqual(probabilities(answers),keys.map((_,i)=>i/10));
  assert.throws(()=>probabilities({}));
  assert.throws(()=>probabilities({...answers,read:{type:'score',score:1,confidence:1}}));
  for(const probability of [NaN,Infinity,-0.01,1.01])
    assert.throws(()=>probabilities({...answers,read:{type:'bool',probability}}));
});

test('ordinal fits separate endpoints and cannot lower the estimate at higher quantiles',()=>{
  const fit=trainOrdinal([[-1],[-1],[1],[1]],[0,0,4,4]);
  assert.equal(fit([-1],0.5),0);
  assert.equal(fit([1],0.5),4);
  for(const x of [-1,0,1]) assert.ok(fit([x],0.5)<=fit([x],0.8));
  assert.throws(()=>fit([],0.5));
  assert.throws(()=>fit([1],NaN));
  assert.throws(()=>trainOrdinal([[1]],[]));
});

test('property metrics distinguish discriminative signals from constant predictions',()=>{
  const perfect=holdout.map(([,,labels])=>keys.map(k=>Number(labels.includes(k))));
  for(const s of propertyStats(perfect)) {
    assert.equal(s.balanced,1); assert.equal(s.auc,1); assert.equal(s.fp,0);
  }
  for(const s of propertyStats(perfect.map(row=>row.map(()=>0.5)))) {
    assert.equal(s.balanced,0.5); assert.equal(s.auc,0.5);
  }
  assert.throws(()=>propertyStats(perfect.slice(1)));
  assert.throws(()=>difficultyReport([],perfect,'holdout'));
  const lines=difficultyReport(splits.development.map(()=>keys.map(()=>0.5)),perfect,'holdout');
  assert.equal(lines.length,7);
  assert.ok(lines.every(line=>line.includes('/50 exact')));
});

test('calibration is bound to the exact fixture order and excludes one-class properties',async()=>{
  const {fitProperty,calibrationReport,propertyLabels}=await import('../extensions/classifier/property-calibration.ts');
  for(const name of ['development','validation'] as const) {
    const texts=splits[name].map(r=>r.text);
    const y=propertyLabels(name,texts,keys);
    assert.throws(()=>propertyLabels(name,texts.reverse(),keys));
    assert.equal(y.length,splits[name].length);
    assert.ok(y.every(row=>row.at(-1)===0));
    assert.match(calibrationReport(y,y,y,y),/9\/10[\s\S]*threshold: balanced 1.000/);
  }
  assert.equal(fitProperty([{p:0.2,y:0}]),undefined);
  assert.throws(()=>fitProperty([{p:NaN,y:1}]));
  const f=fitProperty([{p:0.3,y:1},{p:0.1,y:0},{p:0.2,y:1},{p:0.2,y:0}])!;
  assert.equal(f.isotonic(0.2),0.5);
  assert.equal(f.threshold,0.3);
  assert.ok(f.platt(0.3)>f.platt(0.1));
  const pooled=fitProperty([{p:0.1,y:1},{p:0.4,y:0}])!;
  assert.equal(pooled.isotonic(0.2),0.5);
});
