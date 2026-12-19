import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ai, sdk, jiti } from './host.mjs';

const { repeatedReads } = await jiti.import('../extensions/output/repeated.ts');
const original = Array.from({length:200},(_,i) => `const value${i} = ${i};`).join('\n');
const modified = original.replace('value20 = 20','value20 = 99');
const user = {role:'user',content:'inspect'};
const text = m => m.content[0].text;
function fixture(active = () => true) {
  const hooks = {}, savings = [], messages = [user];
  const ctx = {sessionManager:{getSessionId:() => 's'}};
  const record = repeatedReads({on:(name,fn) => hooks[name] = fn},(...args) => savings.push(args),active);
  function read(value = original, input = {path:'file.js'}, extra = {}) {
    const id = 'id' + messages.length;
    const event = {toolName:'read',toolCallId:id,isError:false,input,content:[{type:'text',text:value}],structuredContent:value,...extra};
    assert.equal(record(event,ctx),undefined);
    messages.push({role:'assistant',content:[{type:'toolCall',id,name:'read',arguments:input}]},
      {role:'toolResult',toolName:'read',toolCallId:id,isError:false,content:event.content});
  }
  const render = (view = messages) => hooks.context_with_system({messages:view},ctx)?.messages ?? view;
  return {read,render,hooks,savings,messages,ctx};
}

test('disabling output before context construction leaves reads intact and clears prior eligibility', () => {
  let enabled = true;
  const f = fixture(() => enabled);
  f.read(); f.read();
  enabled = false;
  assert.equal(f.render(),f.messages);
  enabled = true;
  assert.equal(f.render(),f.messages);
  assert.deepEqual(f.savings,[]);
});

test('only the current request changes, and only once per fresh read; later changes preserve the prefix', () => {
  const f = fixture();
  f.read(); f.read();
  const first = f.render();
  assert.match(text(first[4]),/Unchanged.*offset=1/);
  assert.equal(text(first[2]),original);
  assert.equal(text(f.messages[4]),original);
  assert.deepEqual(f.render(),first);
  f.read(modified);
  const second = f.render();
  assert.deepEqual(second.slice(0,5),first);
  assert.match(text(second[6]),/@@ -21,1 \+21,1 @@\n-const value20 = 20;\n\+const value20 = 99;/);
  assert.deepEqual(f.savings,[['s',original,text(first[4])],['s',modified,text(second[6])]]);
  assert.equal(f.render([user,...f.messages.slice(3)]).at(-1),f.messages.at(-1));
  assert.deepEqual(f.render(),second);
  assert.equal(f.savings.length,2);
});

test('one bounded replacement handles insertion, deletion and final newline, never clips a large patch', () => {
  for (const [value,expected] of [['first\n'+original,/@@ -0,0 \+1,1 @@\n\+first$/],
    [original.slice(original.indexOf('\n')+1),/@@ -1,1 \+0,0 @@\n-const value0 = 0;$/],
    [original+'\n',/@@ -200,0 \+201,1 @@\n\+$/]]) {
    const f = fixture(); f.read(); f.read(value);
    assert.match(text(f.render().at(-1)),expected);
  }
  for (const value of ['x'.repeat(5000)+original,modified.replace('value100','other')]) {
    const f = fixture(); f.read(); f.read(value);
    assert.equal(f.render(),f.messages);
  }
});

test('no restored, compacted, previous-user, cross-session, missing or transformed base', () => {
  for (const change of [f => f.hooks.agent_start(), f => f.hooks.session_compact(),
    f => f.hooks.message_start({message:user}), f => f.messages.push(user),
    f => f.messages.shift(), f => f.messages.splice(1,1), f => f.messages.splice(2,1),
    f => f.read('shorter version'), f => f.read(modified,{path:'file.js',offset:1}),
    f => f.ctx.sessionManager.getSessionId = () => 'new',
    f => f.messages[2].content[0].text = 'changed', f => f.messages[2].details = {previewLines:80},
    f => f.messages[2].structuredContent = original, f => f.messages[2].isError = true,
    f => f.messages[1].content[0].arguments = {path:'other.js'}]) {
    const f = fixture(); f.read(); change(f); f.read();
    assert.equal(f.render(),f.messages);
    assert.equal(f.savings.length,0);
  }
});

test('strict Responses schemas use nulls for omitted ranges, not for explicit pages', () => {
  const f = fixture();
  const args = {path:'file.js',offset:null,limit:null};
  f.read(original,args); f.read(original,args);
  assert.match(text(f.render().at(-1)),/Unchanged/);
  for (const extra of [{offset:1},{limit:100},{other:null}]) {
    const g = fixture(); g.read(original,args); g.read(original,{...args,...extra});
    assert.equal(g.render(),g.messages);
  }
});

test('both sides must be fresh direct full native reads of exactly the same eligible path', () => {
  for (const args of [[original,{path:'./file.js'}],[original,{path:'file.js',offset:1}],
    [original,{path:'file.js',limit:200}],[original,undefined,{parentToolCallId:'outer'}],
    [original,undefined,{isError:true}],[original,undefined,{details:{truncation:{}}}],
    [original,undefined,{structuredContent:undefined}],[original,undefined,{structuredContent:{text:original}}]]) {
    for (const first of [true,false]) {
      const f = fixture(); f.read(...(first ? args : [])); f.read(...(first ? [] : args));
      assert.equal(f.render(),f.messages);
    }
  }
  for (const [value,path] of [[original,'docs/file.js'],[original,'a\\skills\\file.js'],[original,'README.md'],
    [original.repeat(6),'file.js'],['tiny','file.js'],[original+'\0','file.js']]) {
    const f = fixture(); f.read(value,{path}); f.read(value,{path});
    assert.equal(f.render(),f.messages);
  }
});

test('Pi SDK: local mode compresses only model context, not stored results or offset:1', async t => {
  const cwd = mkdtempSync(join(tmpdir(),'pi-repeated-'));
  const env = process.env;
  process.env = {...env,PI_CODING_AGENT_DIR:cwd};
  t.after(() => { process.env = env; rmSync(cwd,{recursive:true,force:true}); });
  writeFileSync(join(cwd,'pi-core.json'),JSON.stringify({output:true}));
  writeFileSync(join(cwd,'file.js'),original);
  const {default:filter} = await jiti.import('../extensions/output/filter.ts');
  const views = [];
  const settingsManager = sdk.SettingsManager.inMemory({cacheWarming:'off',retry:{enabled:false}});
  const resourceLoader = new sdk.DefaultResourceLoader({cwd,agentDir:cwd,settingsManager,noExtensions:true,
    noSkills:true,noThemes:true,noContextFiles:true,noPromptTemplates:true,extensionFactories:[filter,
      pi => { pi.on('context_with_system',({messages}) => { views.push(messages.filter(m => m.role === 'toolResult').map(text)); }); }]});
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors,[]);
  const modelRuntime = await sdk.ModelRuntime.create({credentials:new ai.InMemoryCredentialStore(),refreshOnCreate:false,
    modelsPath:null,modelsStorePath:join(cwd,'catalog')});
  const faux = ai.createFauxCore({});
  modelRuntime.registerProvider(faux.provider,{api:faux.api,apiKey:'fixture',baseUrl:'https://example.invalid',models:faux.models,streamSimple:faux.streamSimple});
  const {session} = await sdk.createAgentSession({cwd,agentDir:cwd,settingsManager,modelRuntime,resourceLoader,
    model:faux.getModel(),sessionManager:sdk.SessionManager.inMemory(cwd)});
  t.after(() => session.dispose());
  await session.bindExtensions({mode:'print'});
  const read = extra => ai.fauxAssistantMessage(ai.fauxToolCall('read',{path:'file.js',...extra}));
  faux.setResponses([read(),read(),() => { writeFileSync(join(cwd,'file.js'),modified); return read(); },read({offset:1}),ai.fauxAssistantMessage('Done')]);
  await session.prompt('Inspect.');
  const saved = session.agent.state.messages.filter(m => m.role === 'toolResult').map(text);
  assert.deepEqual(saved,[original,original,modified,modified]);
  const last = views.at(-1);
  assert.equal(last[0],original);
  assert.match(last[1],/Unchanged.*offset=1/);
  assert.match(last[2],/@@ -21,1 \+21,1 @@/);
  assert.equal(last[3],modified);
});
