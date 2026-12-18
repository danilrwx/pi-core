import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';

const { resumeShadow, contextEconomics, summarize } = await jiti.import('../extensions/usage/data.ts');
const { renderUsage, showUsage } = await jiti.import('../extensions/usage/view.ts');
const theme = { fg: (_, text) => text, bold: text => text };
const time = minute => Date.UTC(2026, 0, 1) + minute * 60000;
const warm = { input: 500, cacheWrite: 500, cacheRead: 9000 };
const cold = { input: 2500, cacheWrite: 1500, cacheRead: 1000 };
const user = minute => ({ type:'message', timestamp:new Date(time(minute)).toISOString(),
  message:{ role:'user', timestamp:time(minute), content:'private prompt' } });
const assistant = (minute, usage = warm, extra = {}) => ({ type:'message', id:String(minute), timestamp:new Date(time(minute)).toISOString(),
  message:{ role:'assistant', provider:'demo', model:'small', timestamp:time(minute-1), stopReason:'stop', usage, ...extra } });
const observed = (...branch) => resumeShadow(branch).buckets;

test('measures idle time at the user boundary, not request starts or model latency', () => {
  for (const [gap, bucket] of [[4.99,undefined],[5,'5–15'],[14.99,'5–15'],[15,'15–60'],[60,'15–60'],[60.01,'>60']]) {
    const result = observed(assistant(0),user(gap),assistant(gap+45,cold));
    assert.equal(result[0]?.minutes,bucket);
  }
  assert.deepEqual(observed(assistant(0),user(1),user(12),assistant(14)),[]);
  assert.deepEqual(observed(assistant(0),assistant(20)),[]);
  assert.deepEqual(observed({...assistant(0),timestamp:undefined},user(11),assistant(13)),[]);
});

test('compactions, switches and errors break the observation on either side of the user', () => {
  for (const boundary of [{type:'compaction'}, {type:'branch_summary'}, {type:'model_change',modelId:'other'},
    assistant(2,warm,{stopReason:'error'}),assistant(2,warm,{stopReason:'aborted'})]) {
    assert.deepEqual(observed(assistant(0),boundary,user(10),assistant(12,cold)),[]);
    assert.deepEqual(observed(assistant(0),user(10),boundary,assistant(12,cold)),[]);
  }
  for (const extra of [{model:'other'},{provider:'other'},{model:undefined}]) {
    assert.deepEqual(observed(assistant(0),user(10),assistant(12,cold,extra),assistant(13)),[]);
  }
});

const branch = [assistant(0),user(6),assistant(7,cold,{stopReason:'toolUse'}),assistant(8),user(16),assistant(18)];
test('counts the first request only, weights hits by prompt size and includes cache writes in fresh share', () => {
  const result = resumeShadow(branch);
  assert.deepEqual(result,{totalFresh:7000,buckets:[{minutes:'5–15',count:2,measured:2,cold:1,fresh:5000,cached:10000}]});
  assert.doesNotMatch(JSON.stringify(result),/private|demo|small/);
  const tiny = {input:100,cacheWrite:0,cacheRead:0};
  assert.equal(observed(assistant(0),user(5),assistant(6,tiny))[0].cold,0);
  assert.equal(observed(assistant(0,cold),user(5),assistant(6,cold))[0].cold,0);
});

test('incomplete measurements are unknown, not zero or substitutes from later requests', () => {
  const show = rows => renderUsage({current:summarize([]),economics:contextEconomics(rows)},110,theme).join('\n');
  for (const missing of [undefined,null,-1,NaN]) {
    const text = show([assistant(0),user(6),assistant(8,{...cold,cacheWrite:missing}),assistant(10)]);
    assert.match(text,/cold unknown · hit unknown · fresh unknown \(unknown\)/);
  }
  assert.match(show([assistant(0,{...warm,input:undefined}),user(6),assistant(7,cold)]),/cold unknown · hit 20% · fresh 4000 \(unknown\)/);
  assert.match(show([assistant(0),user(6),assistant(7,{...cold,cacheRead:undefined})]),/cold unknown · hit unknown · fresh 4000 \(80%\)/);
});

test('print and TUI show the same session-only observations without touching prompts',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'pi-resume-'));
  const previous=process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR=dir;
  t.after(()=>{
    if (previous===undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR=previous;
    rmSync(dir,{recursive:true,force:true});
  });
  const before=structuredClone(branch);
  let text;
  const ctx={modelRegistry:{find(){}},getContextUsage:()=>undefined,
    sessionManager:{getSessionFile:()=>undefined,getSessionId:()=>'sample',getBranch:()=>branch},
    ui:{custom(factory){text=factory({terminal:{rows:80}},theme,{},()=>{}).render(100).join('\n');}}};
  for (const hasUI of [false,true]) {
    text='';
    await showUsage({sendMessage(message){text=message.content;}},{...ctx,hasUI},'session',()=> '');
    assert.match(text,/Smart Resume · shadow observations, not cache expiry/);
    assert.match(text,/5–15 min ×2 · cold 1\/2 · hit 67% · fresh 5000 \(71%\)/);
    assert.doesNotMatch(text,/private prompt/);
  }
  assert.deepEqual(before,branch);
  assert.doesNotMatch(renderUsage({all:summarize([]),economics:contextEconomics(branch)},100,theme,'all').join('\n'),/Smart Resume/);
});
