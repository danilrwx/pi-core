import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti, sdk } from './host.mjs';

const { logPreview, sourceDump, sourcePreview } = await jiti.import('../extensions/output/bash-preview.ts');
const { default: headTail } = await jiti.import('../extensions/output/head-tail.ts');
const { default: filter } = await jiti.import('../extensions/output/filter.ts');
const { originalStore } = await jiti.import('../extensions/output/originals.ts');
const code = n => Array.from({length:n}, (_,i) => `const example_${i} = ${i};`).join('\n');

test('source previews only apply to plain source dumps with bounded ends', () => {
  for (const command of ['cat a.go', "rg -n -w 'QuotaRemaining' .; cat go.mod; cat quota.go; ls -a", 'cat -- ./lib/a.ts']) {
    assert.ok(sourceDump(command), command);
  }
  for (const command of ['cat build.log','cat a.go | sort','cat a.go; go test','cat docs/a.go','cat a.go; git diff',
    'cat skills/demo/a.ts','cat a.go; cat x.patch','cat a.go > a.txt', 'cat a.go && bash deploy.sh',undefined]) {
    assert.equal(sourceDump(command),false,command);
  }
  for (const text of [code(10), 'x'.repeat(20000), code(900)+'\0', 'a'.repeat(9000)+'\n'+code(900)]) {
    assert.equal(sourcePreview(text),undefined);
  }
});

test('real Pi Bash: source previews preserve recovery and never affect nested or failed calls', async t => {
  const dir = await mkdtemp(join(tmpdir(),'pi-bash-preview-'));
  const env = process.env;
  process.env = {...env, PI_CODING_AGENT_DIR:dir};
  t.after(async () => {process.env=env; await rm(dir,{recursive:true,force:true});});
  const configure = mode => writeFile(join(dir,'classifier.json'),JSON.stringify({order:['demo'],features:{output:mode}}));
  await configure('auto');
  const store = originalStore();
  t.after(() => store.clear());
  const hooks = [];
  const pi = {getActiveTools:()=>['bash','codemode','output_read'],registerCommand(){},on(name,fn){if (name==='tool_result') hooks.push(fn);}};
  headTail(pi);
  filter(pi,store);
  const ctx = {sessionManager:{getSessionId:()=> 's'},ui:{notify(){}}};
  const input = {command:'cat sample.go'};
  const run = async n => {
    await writeFile(join(dir,'sample.go'),code(n));
    const result = await sdk.createBashToolDefinition(dir).execute('source',input);
    return {toolName:'bash',toolCallId:'source',input,...result};
  };
  const raw = Array.from({length:100},(_,i) => 'src/transport.go:'+(i+1)+':\tRoundTrip()').join('\n')+'\n';
  const search = {toolName:'bash',toolCallId:'matches',input:{command:'rg -n RoundTrip .'},
    content:[{type:'text',text:raw}],structuredContent:{output:raw,exit_code:0,truncated:false}};
  const grouped = await hooks[1](search,ctx);
  assert.match(grouped.structuredContent.output,/^File: src\/transport.go\n1:\tRoundTrip/);
  assert.equal(grouped.content[0].text,grouped.structuredContent.output);
  const original = grouped.content[0].text.match(/output_read: ([\w-]+)/)[1];
  assert.equal(store.get(original,'s').text,raw);
  for (const change of [{parentToolCallId:'nested'},{isError:true},{structuredContent:{...search.structuredContent,truncated:true}}]) {
    assert.equal(await hooks[1]({...search,...change},ctx),undefined);
  }
  const small = await run(900);
  const page = await hooks[1](small,ctx);
  const text = page.content[0].text;
  assert.equal(page.structuredContent.output,text);
  assert.match(text,/780 lines omitted/);
  assert.doesNotMatch(text,/example_500 /);
  const id = text.match(/output_read: ([\w-]+)/)[1];
  assert.equal(store.get(id,'s').text,code(900));
  const large = await run(4000);
  const path = large.details.fullOutputPath;
  assert.ok(path);
  t.after(() => rm(path,{force:true}));
  for (const event of [small,large]) {
    const nested = structuredClone({...event,parentToolCallId:'parent'});
    for (const hook of hooks) assert.equal(await hook(nested,ctx),undefined);
    assert.deepEqual(nested.content,event.content);
    const failed = structuredClone({...event,isError:true});
    for (const hook of hooks) assert.equal(await hook(failed,ctx),undefined);
    assert.doesNotMatch(failed.content[0].text,/Source preview/);
  }
  const copy = structuredClone(large);
  await hooks[0](copy,ctx);
  assert.match(copy.content[0].text,/example_0 .*middle omitted.*example_3999 /s);
  assert.ok(copy.content[0].text.endsWith(`[Full output: ${path}]`));
  assert.ok(copy.content[0].text.length < 5000);
  const { localSavings } = await jiti.import('../extensions/lib/local-savings.ts');
  const delta = (a,b) => Buffer.byteLength(a)-Buffer.byteLength(b);
  const expected = [
    {category:'Bash source', count:2, bytes:delta(code(900),text)+delta(large.content[0].text,copy.content[0].text)},
    {category:'Search', count:1, bytes:delta(raw,grouped.content[0].text)},
  ];
  assert.deepEqual(localSavings('s'),expected);
  assert.deepEqual(localSavings('unrelated'),[]);
  for (const mode of ['off','shadow']) {
    await configure(mode);
    assert.equal(await hooks[1](search,ctx),undefined);
    assert.equal(await hooks[1](small,ctx),undefined);
    const whole = structuredClone(large);
    await hooks[0](whole,ctx);
    assert.ok(whole.content[0].text.endsWith(large.content[0].text));
    assert.deepEqual(localSavings('s'),expected);
  }
});

const logLines = () => Array.from({length:500}, (_,i) => `completed request_id=ab${i.toString(16).padStart(30,'0')}`);

test('log previews preserve exceptions, duplicate IDs, diagnostic rows and broken sequences', () => {
  const lines = logLines();
  const raw = lines.join('\n');
  for (const command of ['cat docs/a.md','cat a.log | sort','cat a.log b.log','cat a.log; pwd','cat a.log > b.log',undefined]) {
    assert.equal(logPreview(command,raw),undefined);
  }
  const preview = text => logPreview('cat -- ./jobs.log',text);
  for (const text of [raw.slice(0,8000), raw+'\0', 'diff --git a/x b/x\n'+raw, raw.replaceAll('completed','warning'),
    raw.replaceAll('completed','HTTP 503'), raw.replaceAll('completed','secret'),raw.replace(lines[20],lines[25])]) {
    assert.equal(preview(text),undefined);
  }
  lines[50] = 'warning: readiness failed';
  lines[212] = 'single unusual record';
  lines[405] = 'worker.go:9:3';
  const output = preview(lines.join('\n'));
  for (const i of [0,49,50,51,211,212,213,404,405,406,499]) assert.ok(output.includes(lines[i]));
  const numbered = logLines().map((line,i)=>`batch ${i} ${line.split('=')[1]}`);
  numbered.splice(225,1);
  const gap = preview(numbered.join('\n'));
  assert.match(gap,/batch 224 .*\nbatch 226 /);
  assert.match(gap,/Log preview: lines 2–224 omitted/);
});

test('Pi Bash log: compact only successful standalone output, keep both representations and original', async t => {
  const dir = await mkdtemp(join(tmpdir(),'pi-log-preview-'));
  const env = process.env;
  process.env = {...env, PI_CODING_AGENT_DIR:dir};
  const store = originalStore();
  t.after(async () => {store.clear();process.env=env;await rm(dir,{recursive:true,force:true});});
  const raw = logLines().join('\n')+'\nFINAL done\n';
  await writeFile(join(dir,'jobs.log'),raw);
  const input = {command:'cat jobs.log'};
  const result = await sdk.createBashToolDefinition(dir).execute('log',input);
  const event = {toolName:'bash',toolCallId:'log',input,...result};
  const ctx = {sessionManager:{getSessionId:()=> 'jobs'},ui:{notify(){}}};
  let hook;
  filter({getActiveTools:()=>['bash','codemode','output_read'],registerCommand(){},on(name,fn){if (name==='tool_result') hook=fn;}},store);
  for (const change of [{parentToolCallId:'nested'},{isError:true},{structuredContent:{...event.structuredContent,truncated:true}}]) {
    assert.equal(await hook({...event,...change},ctx),undefined);
  }
  for (const mode of ['off','shadow','local']) {
    await writeFile(join(dir,'classifier.json'),JSON.stringify({order:['demo'],features:{output:mode}}));
    const page = await hook(event,ctx);
    if (mode!=='local') {assert.equal(page,undefined);continue;}
    const text = page.content[0].text;
    assert.equal(text,page.structuredContent.output);
    assert.match(text,/Log preview: lines 2–499 omitted.*FINAL done/s);
    const id = text.match(/output_read: ([\w-]+)/)[1];
    assert.equal(store.get(id,'jobs').text,raw);
    const { localSavings } = await jiti.import('../extensions/lib/local-savings.ts');
    assert.deepEqual(localSavings('jobs'),[{category:'Bash log',count:1,bytes:Buffer.byteLength(raw)-Buffer.byteLength(text)}]);
  }
});

test('CodeMode previews only a verbatim single log return, preserving the JS input and SDK header', async t => {
  const dir = await mkdtemp(join(tmpdir(),'pi-js-preview-'));
  const env = process.env;
  process.env = {...env,PI_CODING_AGENT_DIR:dir};
  const store = originalStore();
  t.after(async () => {store.clear();process.env=env;await rm(dir,{recursive:true,force:true});});
  const text = logLines().join('\n')+'\nFINAL done\n';
  await writeFile(join(dir,'jobs.log'),text);
  const input = {command:'cat jobs.log'};
  const result = await sdk.createBashToolDefinition(dir).execute('nested/1',input);
  const child = {toolName:'bash',toolCallId:'nested/1',parentToolCallId:'nested',input,...result};
  const call = {name:'bash',id:child.toolCallId,status:'ok'};
  const header = {type:'text',text:'Script completed\nWall time 0.1 seconds\nOutput:\n'};
  const event = {toolName:'codemode',toolCallId:'nested',input:{},content:[header,{type:'text',text}],details:{calls:[call]}};
  const ctx = {sessionManager:{getSessionId:()=> 'js'},ui:{notify(){}}};
  let hook;
  filter({getActiveTools:()=>['bash','codemode','output_read'],registerCommand(){},on(name,fn){if (name==='tool_result') hook=fn;}},store);
  const run = async (outer={},inner={},context=ctx) => {
    assert.equal(await hook({...child,...inner},ctx),undefined);
    assert.equal(child.structuredContent.output,text);
    return hook({...event,...outer},context);
  };
  for (const mode of ['off','shadow','local']) {
    await writeFile(join(dir,'classifier.json'),JSON.stringify({order:['demo'],features:{output:mode}}));
    if (mode!=='local') assert.equal(await run(),undefined);
  }
  for (const change of [{isError:true},{structuredContent:{}},{details:{calls:[call,call]}},
    {details:{calls:[call],fullOutputPath:'file'}},{details:{calls:[{...call,status:'error'}]}},
    {details:{calls:[{...call,id:'another'}]}},{content:[header,{type:'text',text:text+'changed'}]},
    {content:[...event.content,{type:'image'}]}]) assert.equal(await run(change),undefined);
  assert.equal(await run({},{isError:true}),undefined);
  assert.equal(await run({},{structuredContent:{...child.structuredContent,truncated:true}}),undefined);
  assert.equal(await run({},{},{sessionManager:{getSessionId:()=> 'other'}}),undefined);
  const page = await run();
  assert.deepEqual(page.content[0],header);
  const body = page.content[1].text;
  assert.match(body,/Log preview: lines 2–499 omitted.*FINAL done/s);
  const id = body.match(/output_read: ([\w-]+)/)[1];
  assert.equal(store.get(id,'js').text,text);
  assert.equal(store.get(id,'js').tool,'codemode');
  assert.equal(await hook(event,ctx),undefined);
  const { localSavings } = await jiti.import('../extensions/lib/local-savings.ts');
  assert.deepEqual(localSavings('js'),[{category:'CodeMode',count:1,bytes:Buffer.byteLength(text)-Buffer.byteLength(body)}]);
});

test('CodeMode and direct Bash share local previews; exact SDK JSON keeps all metadata', async t => {
  const dir = await mkdtemp(join(tmpdir(),'pi-js-local-'));
  const env = process.env;
  process.env = {...env,PI_CODING_AGENT_DIR:dir};
  const store = originalStore();
  t.after(async () => {store.clear();process.env=env;await rm(dir,{recursive:true,force:true});});
  await writeFile(join(dir,'classifier.json'),JSON.stringify({order:['demo'],features:{output:'on'}}));
  const hooks = {};
  filter({getActiveTools:()=>['bash','codemode','output_read'],registerCommand(){},on(name,fn){hooks[name]=fn;}},store);
  let registryAccess = 0;
  const ctx = {sessionManager:{getSessionId:()=> 'preview'},get modelRegistry(){registryAccess++;return {};}};
  const send = event => hooks.tool_result(event,ctx);
  const rows = fn => Array.from({length:100},(_,i)=>fn(i)).join('\n')+'\n';
  const child = (command,output) => ({toolName:'bash',toolCallId:'outer/1',input:{command},
    content:[{type:'text',text:output}],structuredContent:{output,truncated:false,exit_code:0,wall_time_seconds:0.2}});
  const outer = text => ({toolName:'codemode',toolCallId:'outer',input:{},
    content:[{type:'text',text:'Script completed\nWall time 0.2 seconds\nOutput:\n'},{type:'text',text}],
    details:{calls:[{id:'outer/1',name:'bash',status:'ok'}]}});
  const run = async (event,text) => {
    assert.equal(await send({...event,parentToolCallId:'outer'}),undefined);
    return send(outer(text));
  };
  const strip = text => text.split('\n[output_read:')[0];
  for (const [command,raw] of [
    ['git status --short',rows(i=>' M packages/shipping/generated/zone-'+i+'.mjs')],
    ['rg -n RoundTrip .',rows(i=>'src/transport.go:'+(i+1)+':\tRoundTrip()')],
    ['go test ./...',rows(i=>'ok  private.example/pkg'+i+'  0.001s')],
    ['node --test',rows(i=>'✔ shipping zone '+i+' loads the configured maximum parcel capacity (0.25ms)')+
      'ℹ tests 100\nℹ suites 0\nℹ pass 100\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 110\n'],
    ['cargo build',rows(i=>'   Compiling private-'+i+' v1.2.3')+'warning: retain this'],
    ['run',rows(()=>'a repeated message')+rows(i=>'Progress: '+i+'%')],
    ['cat sample.go',code(900)],
    ['cat pods.json',JSON.stringify(Array.from({length:100},(_,id)=>({id,namespace:'production',ready:id!==58})))],
    ['glab api projects/1/jobs',JSON.stringify(Array.from({length:100},(_,id)=>({id,status:'success'})),null,2)],
    ['glab ci trace 42',rows(()=>'INFO check queue\nINFO no changes')+'ERROR exit code 9'],
    ['cd repo && rg -n RoundTrip .; git status',rows(i=>'src/transport.go:'+(i+1)+':RoundTrip()')+' M src/main.go'],
  ]) {
    const event = child(command,raw);
    const direct = await send(event);
    assert.ok(direct,command);
    const plain = await run(event,raw);
    const json = await run(event,JSON.stringify(event.structuredContent));
    const data = JSON.parse(json.content[1].text);
    assert.deepEqual(plain.content[0],outer(raw).content[0]);
    assert.equal(json.structuredContent,undefined);
    assert.ok(json.content[1].text.length < JSON.stringify(event.structuredContent).length);
    assert.equal(await run(child(command+' # raw',raw),raw),undefined);
    assert.deepEqual({...data,output:raw},event.structuredContent);
    assert.equal(strip(data.output),strip(direct.content[0].text));
    assert.equal(strip(plain.content[1].text),strip(data.output));
    assert.equal(store.get(data.output.match(/output_read: ([\w-]+)/)[1],'preview').text,raw);
    assert.equal(await run(event,JSON.stringify({...event.structuredContent,exit_code:1})),undefined);
    assert.equal(event.structuredContent.output,raw);
  }
  const raw = rows(i=>'go: downloading private.example/pkg'+i+' v1.2.3');
  assert.equal(await run(child('go mod download',raw),raw),undefined);
  assert.equal(registryAccess,0);
  const repeated = rows(()=>'a repeated message');
  await send({...child('run',repeated),parentToolCallId:'outer'});
  hooks.agent_end();
  assert.equal(await send(outer(repeated)),undefined);
});
