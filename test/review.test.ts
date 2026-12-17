import test from 'node:test';
import assert from 'node:assert/strict';
import { changeMap } from '../extensions/orchestrator/review.ts';
import { limitsFor, tokenBudget } from '../extensions/orchestrator/budget.ts';

const patch='diff --git a/app.ts b/app.ts\n--- a/app.ts\n+++ b/app.ts\n@@ -12,2 +12,2 @@ fn\n x\n-old()\n+  run()\n' +
  'diff --git a/test.ts b/test.ts\n@@ -0,0 +1 @@\n+test()\n';
const item={file:'app.ts',line:13,severity:'medium',problem:'Check result',evidence:'run()',recommendation:'Handle error'};

test('change map verifies new-side quotes, deduplicates, flags conflicting evidence and coverage gaps',()=>{
  const map=changeMap({'diff.patch':patch});
  assert.equal(map.count,2);
  assert.doesNotMatch(map.brief,/run\(\)/);
  const a={id:'a',summary:'test',reviewed:['app.ts','bogus'],observations:[item,{...item,line:14},{...item,evidence:'old()'},null]};
  const b={id:'b',summary:'other',observations:[{...item,severity:'high'}]};
  const report=map.summarize([a,b]);
  assert.equal(report.unsupported,3);
  assert.deepEqual(report.unreviewed,['test.ts']);
  assert.deepEqual(report.reviewed,['app.ts']);
  assert.deepEqual(report.observations,[{...item,severity:'high',agents:['a','b']}]);
  const conflict=map.summarize([a,b,{id:'c',summary:'opposes',observations:[{...item,severity:'disputed'}]}]);
  assert.equal(conflict.observations.length,0);
  assert.equal(conflict.conflicts.length,2);
});

test('large maps are paged, not embedded; unsupported paths are counted',()=>{
  const map=changeMap({diff:patch.repeat(100)+'diff --git a/q b/../bad\n'});
  assert.ok(map.index);
  assert.ok(map.brief.length<150);
  assert.equal(map.summarize([]).omittedSections,1);
});

test('task and context bounds adapt without counting missing usage as zero',()=>{
  const small={role:'explorer' as const,id:'lookup',goal:'locate file',write:[],dependsOn:[]};
  const big={...small,goal:'data loss'};
  const focused=limitsFor([small],42,1);
  assert.equal(focused.turns(small),4);
  assert.equal(focused.seconds,60);
  const large=limitsFor(Array(16).fill(big),300000,70);
  assert.equal(large.turns(big),24);
  assert.equal(large.seconds,600);
  const meter=tokenBudget(focused.tokens);
  meter.charge(0);
  meter.charge(120);
  assert.equal(meter.report().used,null);
  assert.equal(meter.signal.aborted,false);
  meter.charge(focused.tokens-120);
  assert.equal(meter.signal.aborted,true);
});

test('standalone glab output uses bare paths, real offsets and multiple hunks',()=>{
  const first='--- path/app.ts\n+++ path/app.ts\n@@ -1 +1 @@\n-old\n+run()\n@@ -13 +13 @@\n-old\n+run()\n';
  const map=changeMap({'result-1.txt':first+'--- b/notes.md\n+++ b/notes.md\n@@ -0,0 +1 @@\n+test\n'});
  assert.equal(map.count,2);
  assert.equal(JSON.parse(map.brief.split('\n')[1]).offset,first.length);
  const report=map.summarize([{id:'a',summary:'checked',observations:[{...item,file:'path/app.ts'}],reviewed:['path/app.ts']}]);
  assert.deepEqual(report.unreviewed,['b/notes.md']);
  assert.equal(report.observations.length,1);
});

test('subscription cache reads remain visible but do not exhaust the delegation budget',()=>{
  for(const [total,cache,charged] of [[942291,874852,67439],[1009832,889053,120779]]) {
    const budget=tokenBudget(912000);
    budget.charge(total,cache);
    assert.equal(budget.report().used,charged);
    assert.equal(budget.report().excludedCacheRead,cache);
    assert.equal(budget.signal.aborted,false);
    budget.charge(912000-charged);
    assert.equal(budget.signal.aborted,true);
  }
});
