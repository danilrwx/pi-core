import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compare } from '../benchmarks/review/compare.mjs';
import { exportSession } from '../benchmarks/review/session.mjs';

const read = file => readFileSync(new URL('../benchmarks/review/' + file, import.meta.url), 'utf8');
const fixtures = JSON.parse(read('truth.json'));

// Unit-test inputs only. No observed runs or reference scores ship with the benchmark.
function run(fixture, variant, matches, reviewedFiles = []) {
  return {fixture, variant, reviewedFiles, findings:matches.map((match, i) => ({claim:`test ${i}`, match}))};
}

function checkPatch(fixture) {
  const files = read(`fixtures/${fixture.id}.patch`).split(/^diff --git /m).slice(1);
  assert.deepEqual(files.map(f => f.match(/^\+\+\+ b\/(.*)/m)[1]), fixture.files);
  const sources = files.map(file => {
    const [, count, body] = file.match(/^@@ -0,0 \+1,(\d+) @@\n([\s\S]*)/m);
    const lines = body.trimEnd().split('\n');
    assert.equal(lines.length, Number(count));
    assert.ok(lines.every(line => line.startsWith('+')));
    return lines.map(line => line.slice(1));
  });
  for (const {file, line} of fixture.issues) {
    const source = sources[fixture.files.indexOf(file)];
    assert.ok(Number.isInteger(line) && source?.[line - 1]?.trim(), `${fixture.id}: ${file}:${line}`);
  }
}

test('synthetic MR patches include all expected files, valid issue anchors and a clean control', () => {
  assert.ok(fixtures.length >= 3 && fixtures.some(f => f.issues.length === 0));
  fixtures.forEach(checkPatch);
});

test('harder suite manifests match their multi-file patches and issue anchors', () => {
  for (const id of ['bookings', 'ledger', 'timetable']) {
    const manifest = JSON.parse(read(`fixtures/${id}.json`));
    assert.deepEqual(manifest.map(f => f.id), [id]);
    const [fixture] = manifest;
    assert.ok(fixture.files.length > 1);
    assert.equal(fixture.issues.length === 0, id === 'timetable');
    checkPatch(fixture);
  }
});

test('pairs only identical fixture sets and distinguishes duplicate hits, misses and false alarms', () => {
  const {common, variants} = compare(fixtures, [
    run('cart','solo',['tier','tier',null],['cart.mjs']),
    run('feed','solo',['cursor'],['feed.mjs']),
    run('bounds','solo',[null],['bounds.mjs']),
    run('cart','mixed',['tier','zero'],['cart.mjs','checkout.mjs']),
    run('bounds','mixed',[],['bounds.mjs']),
  ]);
  assert.deepEqual(common, ['cart','bounds']);
  assert.deepEqual(variants.mixed.missing, ['feed']);
  assert.equal(variants.mixed.runCoverage, 2/3);
  assert.equal(variants.solo.available.recall, 2/3);
  assert.equal(variants.solo.available.fileCoverage, 3/4);
  assert.equal(variants.solo.paired.recall, 1/2);
  assert.equal(variants.solo.paired.precision, 1/3);
  assert.equal(variants.solo.paired.duplicates, 1);
  assert.equal(variants.solo.paired.fp, 2);
  assert.deepEqual(variants.solo.perFixture[0].missed, ['zero']);
  assert.equal(variants.mixed.perFixture[1].recall, null);
  assert.equal(variants.mixed.paired.recall, 1);
  assert.equal(variants.mixed.paired.tokens, null);
  assert.equal(variants.mixed.paired.wallSeconds, null);
  assert.equal(variants.mixed.paired.estimatedUsd, null);
});

test('no overlap gives no paired result, and missing costs poison only the affected totals', () => {
  const metric = {tokens:10, seconds:2, billedUsd:0.1, estimatedUsd:0.15};
  const a = {...run('cart','team',[]), parent:metric, child:metric, wallSeconds:3};
  const b = {...run('feed','team',[]), parent:metric, child:{...metric,billedUsd:null}, wallSeconds:4};
  const result = compare(fixtures, [a, b, run('bounds','solo',[])]);
  assert.equal(result.variants.team.paired, null);
  const totals = result.variants.team.available;
  assert.equal(totals.wallSeconds, 7);
  assert.equal(totals.tokens, 40);
  assert.equal(totals.parent.seconds, 4);
  assert.equal(totals.child.tokens, 20);
  assert.equal(totals.billedUsd, null);
  assert.equal(totals.parent.billedUsd, 0.2);
  assert.equal(totals.estimatedUsd, 0.6);
});

test('malformed, ungraded and duplicate runs cannot silently change scores', () => {
  const valid = run('cart','solo',['tier']);
  assert.throws(() => compare(fixtures, [valid, valid]), /Duplicate/);
  for (const bad of [run('cart','solo',[undefined]), run('cart','solo',['cursor']), run('missing','solo',[]),
    run('cart','solo',[],['elsewhere']), {...valid,child:{tokens:-1}}, {...valid,wallSeconds:'3'}]) {
    assert.throws(() => compare(fixtures, [bad]));
  }
});

const usage = {input:4, output:3, cacheRead:2, cacheWrite:1, reasoning:2, cost:{
  total:0.012, totalFromProvider:true, input:0.01, output:0.02, cacheRead:0.003, cacheWrite:0.002,
}};
function session(extra = [], durationMs = 1000) {
  const message = (role, data) => ({type:'message', message:{role,...data}});
  const rows = [message('user',{content:'private prompt'}), ...extra,
    message('assistant',{usage,durationMs,stopReason:'stop', content:[{type:'thinking',thinking:'private reasoning'},
      {type:'text',text:JSON.stringify({reviewedFiles:['feed.mjs'],findings:['test claim'],match:'cursor'})}]})];
  return [{type:'session'}, ...rows.map((entry,i) => ({id:`e${i}`,parentId:i ? `e${i-1}` : null,
    timestamp:new Date(i*1000).toISOString(), ...entry}))].map(e => JSON.stringify(e)).join('\n');
}
const stage = (id, seconds, extra = {}) => ({type:'usage',kind:'pi-core:agent:v1',usage,
  note:JSON.stringify({id,seconds,subscription:false,price:0.02,...extra})});

test('Pi export counts every child turn but stage duration only once, not as wall time', () => {
  const log = session([
    {type:'message',message:{role:'assistant', content:[{type:'toolCall',name:'delegate'}], usage, durationMs:500}},
    stage('a',4), stage('a',4), stage('b',3),
    {type:'message',message:{role:'toolResult',toolName:'delegate',details:{review:{
      reviewed:['feed.mjs'],unreviewed:[],observations:[{problem:'private child note'}], omittedObservations:0,
    }}}},
  ]);
  const report = exportSession(log,'feed','mixed');
  assert.equal(report.wallSeconds, 6);
  assert.equal(report.parent.seconds, 1.5);
  assert.equal(report.parent.tokens, 20);
  assert.equal(report.child.seconds, 7);
  assert.equal(report.child.agents, 2);
  assert.equal(report.child.tokens, 30);
  assert.equal(report.child.estimatedUsd, 0.06);
  assert.equal(report.agentReview.observations, 1);
  assert.deepEqual(report.findings,[{claim:'test claim'}]);
  assert.doesNotMatch(JSON.stringify(report), /private|cursor/);
  assert.throws(() => compare(fixtures,[report]), /match/);
  assert.throws(() => exportSession(log,'feed','solo'), /delegation/);
});

test('subscription, missing telemetry and malformed sessions are not treated as free successful runs', () => {
  const report = exportSession(session([stage('a',2,{subscription:true})], null),'feed','mixed');
  assert.equal(report.parent.seconds, null);
  assert.equal(report.child.billedUsd, null);
  assert.equal(report.child.estimatedUsd, null);
  assert.equal(exportSession(session(),'feed','mixed').child, null);
  assert.equal(exportSession(session(),'feed','solo').child.tokens, 0);
  const unpriced = exportSession(session().replace('"totalFromProvider":true','"totalFromProvider":false').replace('"cacheRead":0.003','"cacheRead":0'),'feed','solo');
  assert.equal(unpriced.parent.billedUsd, null);
  assert.equal(unpriced.parent.estimatedUsd, null);
  assert.throws(() => exportSession(session().replace('"parentId":"e0"','"parentId":null'),'feed','solo'), /linear/);
  assert.throws(() => exportSession(session().replace('"stopReason":"stop"','"stopReason":"error"'),'feed','solo'), /completed/);
});

const native = (reused, activity) => ({type:'message',message:{role:'toolResult',toolName:'delegate',
  details:{native:{agents:[{agent:'private-id',model:'private-model',reused,activity}]}}}});

test('export separates dispatches, unique children, cache tokens and observed repeat work', () => {
  const first = {agent:'private-id', reused:false}, second = {...first,reused:true};
  const log = session([
    stage('a',2,first), native(false,{repeatedReads:1,repeatedCommands:2,repeatedErrors:1,stalled:true}),
    stage('b',3,second), stage('b',3,second), native(true,{repeatedReads:3,repeatedCommands:0,repeatedErrors:0,stalled:false}),
  ]);
  const report = exportSession(log,'feed','F');
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.throws(() => exportSession(log,'feed','A'), /delegation/);
  assert.equal(report.child.agents,2);
  assert.equal(report.child.distinctAgents,1);
  assert.equal(report.child.reused,1);
  assert.equal(report.child.repeatedReads,4);
  assert.equal(report.child.repeatedCommands,2);
  assert.equal(report.child.repeatedErrors,1);
  assert.equal(report.child.stalled,1);
  report.findings[0].match = 'cursor';
  const summary = compare(fixtures,[report]).variants.F.available;
  assert.equal(summary.cacheRead,8);
  assert.equal(summary.cacheWrite,4);
  assert.equal(summary.child.cacheRead,6);
  assert.equal(summary.parent.cacheRatio,2/7);
  assert.equal(summary.cacheRatio,2/7);
  assert.equal(summary.tokens,40);
});

test('legacy notes, partial activity and absent cache telemetry stay unknown; no guessing from variant', () => {
  const old = exportSession(session([stage('a',1)]),'feed','F');
  assert.equal(old.child.distinctAgents,null);
  assert.equal(old.child.reused,null);
  assert.equal(old.child.stalled,null);
  const notes = exportSession(session([stage('a',1,{reused:true}),stage('a',1,{reused:true})]),'feed','F');
  assert.equal(notes.child.reused,1);
  assert.equal(notes.child.repeatedReads,null);
  const partial = exportSession(session([stage('a',1),native(false,{repeatedReads:0}),native(true,{repeatedReads:1,stalled:true})]),'feed','F');
  partial.findings[0].match = 'cursor';
  assert.equal(compare(fixtures,[partial]).variants.F.available.billedUsdPerSuccess,null);
  assert.equal(partial.child.repeatedReads,1);
  assert.equal(partial.child.stalled,null);
  assert.equal(partial.child.repeatedCommands,null);
  const solo = exportSession(session().replace('"cacheRead":2,',''),'feed','A');
  assert.equal(solo.child.cacheRead,0);
  assert.equal(solo.parent.cacheRead,null);
  assert.equal(solo.parent.cacheWrite,1);
  assert.equal(solo.child.reused,0);
});

test('paired E/F contrast includes cost of unsuccessful reviews, separate prices and missing values', () => {
  const scored = (id,variant,matches,files,price) => ({...run(id,variant,matches,files),
    parent:{estimatedUsd:price,billedUsd:price},child:{estimatedUsd:1,billedUsd:null,repeatedReads:variant==='F'?1:3}});
  const e = scored('feed','E',['cursor'],['feed.mjs'],2);
  const f = scored('feed','F',['cursor'],['feed.mjs'],1);
  const bounds = ['bounds.mjs'];
  const result = compare(fixtures,[e,f,scored('bounds','E',[null],bounds,3),scored('bounds','F',[],bounds,1),
    run('cart','A',[]),run('cart','F',['tier','zero'],['cart.mjs'])]);
  assert.deepEqual(result.common,[]);
  assert.equal(result.variants.F.perFixture[0].success,false);
  const {common,fresh,reuse,reuseMinusFresh} = result.reuseVsFresh;
  assert.deepEqual(common,['feed','bounds']);
  assert.equal(fresh.successes,1);
  assert.equal(fresh.estimatedUsdPerSuccess,7);
  assert.equal(reuse.successes,2);
  assert.equal(reuse.estimatedUsdPerSuccess,2);
  assert.equal(reuseMinusFresh.estimatedUsdPerSuccess,-5);
  assert.equal(reuseMinusFresh.child.repeatedReads,-4);
  assert.equal(reuseMinusFresh.billedUsdPerSuccess,null);
  assert.equal(reuseMinusFresh.cacheRatio,null);
  assert.equal(compare(fixtures,[e]).reuseVsFresh,null);
  const failed = compare(fixtures,[{...e,findings:[]}]).variants.E.available;
  assert.equal(failed.estimatedUsdPerSuccess,null);
  assert.throws(() => compare(fixtures,[{...f,child:{repeatedReads:0.5}}]), /repeatedReads/);
});

test('Pi 1.10 initial system message does not count as a second review prompt',()=>{
  const [header,user,...rest]=session().split('\n').map(JSON.parse);
  const initial={type:'message',id:'start',parentId:null,message:{role:'system',content:'private'}};
  const log=[header,initial,{...user,parentId:'start'},...rest].map(r=>JSON.stringify(r)).join('\n');
  assert.deepEqual(exportSession(log,'feed','A'),exportSession(session(),'feed','A'));
  assert.throws(()=>exportSession(log.replace('"system"','"user"'),'feed','A'),/one review prompt/);
});
