import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ai, sdk, jiti } from './host.mjs';

const { installOriginals, originalStore } = await jiti.import('../extensions/output/originals.ts');
const { default: output } = await jiti.import('../extensions/output/index.ts');
const message = (call,content) => ({role:'toolResult',toolName:'bash',toolCallId:call,content,isError:false,timestamp:Date.now()});

test('Pi: output_read recovers only current Bash results without running another command or changing history', async t => {
  const cwd = mkdtempSync(join(tmpdir(),'pi-original-'));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = cwd;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(cwd,{recursive:true,force:true});
  });
  writeFileSync(join(cwd,'classifier.json'),JSON.stringify({order:['demo'],features:{output:'on'}}));
  const settingsManager = sdk.SettingsManager.inMemory({cacheWarming:'off'});
  const resourceLoader = new sdk.DefaultResourceLoader({cwd,agentDir:cwd,settingsManager,noExtensions:true,
    noSkills:true,noThemes:true,noContextFiles:true,noPromptTemplates:true,extensionFactories:[output]});
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors,[]);
  const modelRuntime = await sdk.ModelRuntime.create({credentials:new ai.InMemoryCredentialStore(),refreshOnCreate:false,
    modelsPath:null,modelsStorePath:join(cwd,'catalog')});
  const sessionManager = sdk.SessionManager.inMemory(cwd);
  const {session} = await sdk.createAgentSession({cwd,agentDir:cwd,settingsManager,modelRuntime,sessionManager,resourceLoader});
  t.after(()=>session.dispose());
  await session.bindExtensions({mode:'print'});
  assert.ok(!session.getActiveToolNames().includes('output_read'));
  const runner = session.extensionRunner;
  const registry = runner.createContext().modelRegistry;
  t.mock.method(registry,'getModelsOfType',()=>[{provider:'demo',id:'jev-test'}]);
  t.mock.method(registry,'getProviderAuthStatus',()=>({configured:true}));
  const classify = t.mock.method(registry,'classify',async ()=>({stopReason:'stop',answers:{status:{type:'bool',probability:1}}}));
  const before = sessionManager.appendMessage({role:'user',content:'inspect',timestamp:Date.now()});
  const text = Array.from({length:80},(_,i)=>`\tmodified:   private/test${i}.ts`).join('\n');
  const event = {type:'tool_result',toolName:'bash',input:{command:'git status'},toolCallId:'first',isError:false,
    content:[{type:'text',text}],structuredContent:{output:text,truncated:false,exit_code:0}};
  const result = await runner.emitToolResult(event);
  assert.match(result.content[0].text,/output_read/);
  const id = result.content[0].text.match(/\/output show ([\w-]+)/)[1];
  assert.doesNotMatch(JSON.stringify(result),/test32/);
  const reader = session.agent.state.tools.find(tool=>tool.name==='output_read');
  const read = async args => (await reader.execute('recover',{id,...args})).content[0].text;
  await assert.rejects(read({}),/unavailable/);
  const entry = sessionManager.appendMessage(message('first',result.content));
  const history = structuredClone(sessionManager.buildSessionProjection().messages);
  assert.equal(await read({start:33,limit:2}),'33: \tmodified:   private/test32.ts\n34: \tmodified:   private/test33.ts\n[Continue: start=35]');
  assert.equal(await read({search:'test32.'}),'33: \tmodified:   private/test32.ts');
  assert.equal(await read({search:'.*'}),'No matching lines.');
  assert.deepEqual(sessionManager.buildSessionProjection().messages,history);
  assert.equal(classify.mock.callCount(),1);
  session.setActiveToolsByName(['output_read']);
  await assert.rejects(read({}),/unavailable/);
  session.setActiveToolsByName(['output_read','bash']);
  sessionManager.branch(before);
  await assert.rejects(read({}),/unavailable/);
  sessionManager.branch(entry);
  sessionManager.appendContextEdit(entry,null);
  await assert.rejects(read({}),/unavailable/);
  sessionManager.branch(entry);
  sessionManager.appendCompaction('summary',null,100);
  await assert.rejects(read({}),/unavailable/);
});

test('originals: bound pages by bytes, handle long Unicode lines, reject foreign, stale or invalid access', async t => {
  const store = originalStore();
  let tool,shutdown;
  installOriginals({registerTool:def=>{tool=def;},getActiveTools:()=>['bash'],on:(_,fn)=>{shutdown=fn;}},store);
  let session='one';
  const text='界𐀀'.repeat(5000);
  const id=store.save(session,'call',text);
  const messages=[message('call',[{type:'text',text:`/output show ${id}`}])];
  const ctx={sessionManager:{getSessionId:()=>session,buildSessionProjection:()=>({messages})}};
  const read=async args=>(await tool.execute('r',{id,...args},undefined,undefined,ctx)).content[0].text;
  session='other'; await assert.rejects(read({}),/unavailable/); session='one';
  for(const args of [{start:0},{limit:101},{column:0},{search:'\n'},{limit:0}]) await assert.rejects(read(args),/Invalid/);
  let column=1,restored='';
  for(let i=0;i<5;i++) {
    const page=await read({column});
    assert.ok(Buffer.byteLength(page)<=12288);
    const [line,next] = page.split('\n');
    restored+=line.slice(3);
    if (!next) break;
    column=Number(next.match(/column=(\d+)/)[1]);
  }
  assert.equal(restored,text);
  t.mock.method(Date,'now',()=>Number.MAX_SAFE_INTEGER);
  await assert.rejects(read({}),/unavailable/);
  const fresh=store.save('one','new','data');
  shutdown();
  assert.equal(store.get(fresh,'one'),undefined);
});

test('CodeMode log recovery requires a visible parent and both active tools', async t => {
  const store = originalStore();
  t.after(()=>store.clear());
  let reader, active = ['bash','codemode','output_read'];
  installOriginals({registerTool:def=>{reader=def;},getActiveTools:()=>active,on(){}},store);
  const id = store.save('one','parent','first\nsecond','codemode');
  const result = message('parent',[{type:'text',text:'/output show '+id}]);
  const ctx = {sessionManager:{getSessionId:()=> 'one',buildSessionProjection:()=>({messages:[result]})}};
  const read = () => reader.execute('page',{id,start:2},undefined,undefined,ctx);
  await assert.rejects(read(),/unavailable/);
  result.toolName = 'codemode';
  assert.equal((await read()).content[0].text,'2: second');
  for (const disabled of ['bash','codemode']) {
    active = ['bash','codemode','output_read'].filter(name=>name!==disabled);
    await assert.rejects(read(),/unavailable/);
  }
});

test('verbose Go failures: collapse only silent passing pairs; recover from the visible error', async t => {
  const cwd = mkdtempSync(join(tmpdir(),'pi-go-output-'));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = cwd;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(cwd,{recursive:true,force:true});
  });
  const configure = output => writeFileSync(join(cwd,'classifier.json'),JSON.stringify({order:['demo'],features:{output}}));
  configure('local');
  const hooks = {}, messages = [];
  let reader;
  const store = originalStore();
  t.after(()=>store.clear());
  const api = {on:(name,fn)=>{hooks[name]=fn;}, registerCommand(){}, registerTool:tool=>{reader=tool;},
    getActiveTools:()=>['bash','output_read']};
  installOriginals(api,store);
  const {default:filter} = await jiti.import('../extensions/output/filter.ts');
  filter(api,store);
  const ctx = {ui:{notify(){}},sessionManager:{getSessionId:()=>cwd,buildSessionProjection:()=>({messages})}};
  const pairs = Array.from({length:40},(_,i)=>'=== RUN   Test'+i+'\n--- PASS: Test'+i+' (0.00s)\n').join('');
  const diagnostic = '=== RUN   TestMismatch\n    a.go:34: want 32 got 500\n--- FAIL: TestMismatch (0.01s)\n';
  const other = '=== RUN   TestA\n--- PASS: TestB (0.02s)\n=== RUN   TestLog\nwarning\n--- PASS: TestLog (0.00s)\n';
  const raw = pairs + diagnostic + other + pairs + 'FAIL\nFAIL\tapp\t0.01s\nFAIL\n';
  writeFileSync(join(cwd,'failure'),raw);
  const result = await sdk.createBashTool(cwd).execute('fail',{command:'cat failure; exit 1'});
  assert.equal(result.isError,true);
  const event = {...result,type:'tool_result',toolName:'bash',toolCallId:'fail',input:{command:'go test -v -count=1 ./...'}};
  const run = (changes={})=>hooks.tool_result({...event,...changes},ctx);
  const compact = await run();
  const text = compact.content[0].text;
  assert.equal(text.split('[40 passing Go tests omitted]').length,3);
  assert.ok(text.includes(diagnostic+other));
  assert.match(text,/Command exited with code 1/);
  assert.equal(compact.isError,undefined);
  assert.equal(compact.structuredContent,event.structuredContent);
  assert.equal(event.structuredContent.output,raw);
  const id = text.match(/\/output show ([\w-]+)/)[1];
  assert.equal(store.get(id,cwd).text,event.content[0].text);
  const read = ()=>reader.execute('read',{id,search:'Test15'},undefined,undefined,ctx);
  messages.push(message('fail',compact.content));
  await assert.rejects(read(),/unavailable/);
  messages[0].isError = true;
  assert.match((await read()).content[0].text,/PASS: Test15/);
  for (const change of [{parentToolCallId:'script'},{isError:false},{content:[{type:'text',text:raw}]},
    ...['go test','go test -v | tee log','cat failure','go test -v; false'].map(command=>({input:{command}})),
    ...[{truncated:true},{exit_code:2},{output:'different'}].map(fields=>({structuredContent:{...event.structuredContent,...fields}}))]) {
    assert.equal(await run(change),undefined);
  }
  for (const mode of ['shadow','off']) { configure(mode); assert.equal(await run(),undefined); }
});
