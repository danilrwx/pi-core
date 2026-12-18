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
  const original = text => store.get(text.split('\n').at(-1).match(/^\[Original: \/output show ([a-f0-9-]{36}) /)[1],dir);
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


test('operations: pretty API results preserve literals, metadata, originals and mode gates', async t => {
  const {dir,mode,run,original,notices} = await setup(t);
  const raw = JSON.stringify(Array.from({length:60},(_,i)=>({id:i,title:'keep  spaces and "quotes"',author:{name:'Alice'},state:i===24?'failed':'success'})),null,2);
  for (const command of ['glab api projects/123/jobs','glab mr list -F json','kubectl -n dev get pods -o json','kubectl get pods --output=json -A']) {
    const result = await run(command,raw);
    const text = result.content[0].text;
    assert.match(text,/Complete table: 60 records/);
    assert.match(text,/24\t"failed"/);
    assert.ok(text.includes('keep  spaces'));
    assert.equal(result.structuredContent.output,raw);
    assert.equal(original(text).text,raw);
  }
  const cmd = 'glab mr view 25 --output json';
  const single = JSON.stringify({id:42,description:'a  b\\c',jobs:Array.from({length:65},(_,i)=>({id:i}))},null,2).replace('42','9007199254740993');
  await mode('shadow');
  assert.equal(await run(cmd,single),undefined);
  assert.match(notices.at(-1),/JSON spacing preview/);
  await mode('local');
  const compact = (await run(cmd,single)).content[0].text;
  assert.match(compact,/9007199254740993/);
  assert.deepEqual(JSON.parse(compact.split('\n')[0]),JSON.parse(single));
  assert.equal(original(compact).text,single);
  assert.equal(localSavings(dir).length,2);
  for (const c of [cmd+' # raw',cmd+' | cat',cmd+'; pwd','glab api -X POST projects/1','glab api projects/1 --paginate']) assert.equal(await run(c,raw),undefined);
  assert.equal(await run(cmd,raw.slice(0,-2)),undefined);
  assert.equal(await run(cmd,raw,{},1),undefined);
});

test('operations: fixed-width kube columns keep unusual statuses, restart ages and row order',async t=>{
  const {run,original} = await setup(t);
  const line = (name,status,restarts,age) => 'prod'.padEnd(14)+name.padEnd(22)+status.padEnd(24)+restarts.padEnd(20)+age;
  const raw = ['NAMESPACE'.padEnd(14)+'NAME'.padEnd(22)+'STATUS'.padEnd(24)+'RESTARTS'.padEnd(20)+'AGE',
    ...Array.from({length:80},(_,i)=>line('worker-'+i,i===13?'CrashLoopBackOff':'Running',i===13?'11 (2m ago)':'0','12h'))].join('\n')+'\n';
  const command = 'kubectl get pods -A';
  const text = (await run(command,raw)).content[0].text;
  assert.match(text,/All rows: NAMESPACE = prod/);
  assert.match(text,/worker-12\tRunning\t0\nworker-13\tCrashLoopBackOff\t11 \(2m ago\)\nworker-14/);
  assert.equal(original(text).text,raw);
  for (const broken of ['Warning: example\n'+raw,raw+'warning\n',raw.replace('worker-1',' worker-1'),raw.replace('prod','érod')]) assert.equal(await run(command,broken),undefined);
});

test('operations: repeated CI and Kubernetes blocks keep failures with recoverable exact source',async t=>{
  const {run,original} = await setup(t);
  const raw = 'INFO worker loop: no changes detected\nINFO waiting for updates\n'.repeat(50)+'ERROR exit code 9\n';
  for (const cmd of ['kubectl logs pod/demo','glab ci trace 42','kubectl describe pods demo']) {
    const result = await run(cmd,raw);
    assert.match(result.content[0].text,/Repeat next 2 lines 50 times total.*ERROR exit code 9/s);
    assert.equal(result.structuredContent.output,raw);
    assert.equal(original(result.content[0].text).text,raw);
    assert.equal(await run(cmd+' # raw',raw),undefined);
  }
});

test('mixed search batches preserve unrelated text, order, original metadata and exact prefixes',async t=>{
  const {run,original} = await setup(t);
  const cmd = 'rg -n foo src | head -80; git status --short';
  const path = 'internal/controllers/example/reconcile.go:';
  const rows = Array.from({length:80},(_,i)=>path+(i+1)+':\tfoo:  ');
  const raw = [...rows,'Use /output show ID',' M staged.go','ERROR: unresolved',...rows,''].join('\n');
  const result = await run(cmd,raw);
  const text = result.content[0].text;
  assert.ok(text.startsWith('[Prefix next 80 lines with '+path+']\n1:\tfoo:  '));
  assert.match(text,/ M staged.go\nERROR: unresolved\n\[Prefix next 80 lines/);
  assert.equal(result.structuredContent.output,raw);
  assert.equal(original(text).text,raw);
  for (const source of [raw+'[Prefix next 3 lines with a:]','\x1b[0m'+raw,rows.join('\n')]) assert.equal(await run(cmd,source),undefined);
  assert.equal(await run(cmd+' # raw',raw),undefined);
});

test('mixed Bash tables retain adjacent diagnostics, metadata, originals and mode gates',async t=>{
  const {run,original,mode,dir} = await setup(t);
  const command = 'cd src && kubectl get pods; glab mr list';
  const raw = ['before','NAME'.padEnd(24)+'STATUS'.padEnd(22)+'AGE',...Array.from({length:50},(_,i)=>
    ('pod-'+i).padEnd(24)+(i===24?'CrashLoopBackOff':'Running').padEnd(22)+'12h'),'ERROR after'].join('\n');
  await mode('shadow');
  assert.equal(await run(command,raw),undefined);
  await mode('local');
  for (const patch of [{parentToolCallId:'outer'},{structuredContent:{output:raw,truncated:true,exit_code:0}}]) assert.equal(await run(command,raw,patch),undefined);
  assert.equal(await run(command+' # raw',raw),undefined);
  const result = await run(command,raw);
  const text = result.content[0].text;
  assert.match(text,/^before\n\[Columns: NAME.*pod-24\tCrashLoopBackOff.*ERROR after/s);
  assert.equal(result.structuredContent.output,raw);
  assert.equal(original(text).text,raw);
  assert.equal(localSavings(dir)[0].category,'Bash batches');
});

test('numbered search after navigation: verify the literal prefix without parsing the pipeline',async t=>{
  const {run,original} = await setup(t);
  const raw = 'repo ready\n'+Array.from({length:80},(_,i)=>'internal/controllers/long/example.go:'+(i+1)+':value').join('\n')+'\nmodified: foo';
  const cmd = 'cd repo && rg -n value . | head -80; git status';
  const text = (await run(cmd,raw)).content[0].text;
  assert.match(text,/^repo ready\n\[Prefix next 80 lines.*80:value\nmodified: foo/s);
  assert.equal(original(text).text,raw);
  for (const other of [cmd+' # raw','cd repo && cat sample','cd repo; rg --json -n value','cd repo; echo rg -n value','cd repo && grep -n $(pwd)']) assert.equal(await run(other,raw),undefined);
});
