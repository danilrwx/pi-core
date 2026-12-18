import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';

const { default: filter } = await jiti.import('../extensions/output/filter.ts');
const { originalStore } = await jiti.import('../extensions/output/originals.ts');
const { localSavings, unfiltered } = await jiti.import('../extensions/lib/local-savings.ts');

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(),'pi-smart-'));
  const env = process.env;
  process.env = {...env,PI_CODING_AGENT_DIR:dir};
  const store = originalStore(), hooks = {}, notices = [];
  t.after(async () => {store.clear(); process.env = env; await rm(dir,{recursive:true,force:true});});
  const mode = output => writeFile(join(dir,'classifier.json'),JSON.stringify({order:['demo'],features:{output}}));
  await mode('local');
  filter({on(name,fn){hooks[name]=fn;},registerCommand(){}},store);
  const ctx = {sessionManager:{getSessionId:()=>dir},ui:{notify:text=>notices.push(text)}};
  const run = (command,output,changes={},exit=0) => hooks.tool_result({toolName:'bash',toolCallId:'id',isError:!!exit,
    input:{command},content:[{type:'text',text:output+(exit?'\n\nCommand exited with code 1':'')}],
    structuredContent:{output,truncated:false,exit_code:exit},...changes},ctx);
  const original = text => store.get(text.match(/output show ([\w-]+)/)[1],dir);
  return {dir,mode,run,original,notices};
}

test('direct tables honor mode and preserve structured data, nested results and originals',async t=>{
  const {dir,mode,run,original,notices} = await setup(t);
  const raw = JSON.stringify({kind:'PodList',items:Array.from({length:100},(_,i)=>({metadata:{name:'pod-'+i,namespace:'prod'},status:{phase:'Running',ready:i!==80}}))});
  const command = 'cat pods.json';
  await mode('off');
  assert.equal(await run(command,raw),undefined);
  await mode('shadow');
  assert.equal(await run(command,raw),undefined);
  assert.match(notices.at(-1),/Tables preview/);
  await mode('local');
  assert.equal(await run(command+' # raw',raw),undefined);
  assert.equal(await run(command,raw,{parentToolCallId:'x'}),undefined);
  assert.equal(await run(command,raw,{structuredContent:{output:raw,truncated:true,exit_code:0}}),undefined);
  assert.equal(await run(command,raw,{},1),undefined);
  const result = await run(command,raw);
  const text = result.content[0].text;
  assert.match(text,/Complete table: 100 records/);
  assert.match(text,/pod-80.*false/);
  assert.equal(result.structuredContent.output,raw);
  assert.equal(original(text).text,raw);
  assert.deepEqual(localSavings(dir),[{category:'Tables',count:1,bytes:Buffer.byteLength(raw)-Buffer.byteLength(text)}]);
});

test('Go JSON keeps native error identity, diagnostics and the complete failed original',async t=>{
  const {run,original,dir} = await setup(t);
  const events = [{Action:'start'},...Array.from({length:40},(_,i)=>[{Action:'run',Test:'Test'+i},{Action:'pass',Test:'Test'+i}]).flat(),
    {Action:'run',Test:'TestBad'},{Action:'output',Test:'TestBad',Output:'file.go:31: wrong value\n'},
    {Action:'fail',Test:'TestBad'},{Action:'fail'}];
  const raw = events.map(e=>JSON.stringify({Package:'demo',...e})).join('\n')+'\n';
  const command = 'go test -json ./...';
  assert.equal(await run(command,raw),undefined);
  assert.equal(await run(command,raw.slice(0,-50),{},1),undefined);
  const result = await run(command,raw,{},1);
  assert.equal(result.isError,undefined);
  assert.equal(result.structuredContent.output,raw);
  const text = result.content[0].text;
  assert.match(text,/40 passed, 1 failed.*TestBad.*file.go:31: wrong value.*Command exited with code 1/s);
  assert.equal(original(text).text,raw+'\n\nCommand exited with code 1');
  assert.equal(original(text).failed,true);
  assert.equal(localSavings(dir)[0].category,'Go JSON');
});

test('generated ranges require explicit opt-in; missed output counts only fixed categories',async t=>{
  const {dir,run,original} = await setup(t);
  const raw = Array.from({length:90},(_,i)=>{
    const path = `generated/client${i+1}.go`;
    return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-// old text\n+// new text\n`;
  }).join('');
  assert.equal(await run('git diff -- private-path',raw),undefined);
  assert.equal(await run('private-command private-path',raw),undefined);
  const result = await run('git diff # ranges',raw);
  assert.match(result.content[0].text,/Repeat for each integer/);
  assert.equal(original(result.content[0].text).text,raw);
  assert.deepEqual(unfiltered(dir),['git diff','other'].map(category=>({category,count:1,bytes:raw.length})));
  assert.deepEqual(unfiltered('another'),[]);
});
