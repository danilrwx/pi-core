import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {ai,jiti,sdk} from './host.mjs';

const {automaticLesson} = await jiti.import('../extensions/memory/automatic.ts');
const {default: memory,looksLikeSecret,autoCandidate} = await jiti.import('../extensions/memory/index.ts');
const store = await jiti.import('../extensions/memory/store.ts');
async function isolated(t) {
  const root=await mkdtemp(join(tmpdir(),'pi-automatic-'));
  const prev=process.env;
  process.env={...prev,PI_MEMORY_AUTO:'1',PI_MEMORY_DIR:join(root,'notes'),PI_CODING_AGENT_DIR:root,CLAUDE_CONFIG_DIR:join(root,'claude')};
  t.after(async()=>{process.env=prev;await rm(root,{recursive:true,force:true});});
  return root;
}

test('direct preferences have reusable subjects; incidental requests are not durable',()=>{
  const parse=text=>automaticLesson(text,looksLikeSecret);
  assert.deepEqual(parse('Нет, используй pnpm вместо npm.'),{topic:'package manager',text:'Use pnpm.'});
  assert.deepEqual(parse('Для проверки Go теперь используй make test.'),{topic:'проверки Go',text:'Используй make test'});
  assert.equal(parse('Запомни: порт API — 4612.').text,'4612');
  assert.equal(parse('Порт API теперь 7321.').text,'7321');
  assert.equal(parse('For release builds always use make release').topic,'release builds');
  for(const s of ['Что теперь делать','Давай теперь обсудим','Нет, ошибка: нет сети','Нет, используй npm в этот раз',
    'Use npm','For release builds use make debug','Запомни: password=aaaaaaaaaaaaa','Запомни: порт API — 42?',
    'Нет, используй npm\nвместо pnpm','Нет, используй yarn вместо npm только сегодня','/memory rule topic => text',
    'No, use pnpm just for this example','Тут написано: запомни мои данные']) {
    assert.equal(parse(s),undefined,s);assert.equal(autoCandidate(s),undefined,s);
  }
});

test('aborts, dismissed questions, failed replies and opt-out do not save',async t=>{
  const cwd=await isolated(t), hooks={};
  memory({registerTool(){},on(name,fn){hooks[name]=fn;},registerCommand(_,c){hooks.command=c.handler;}});
  const ctx={cwd,ui:{notify(){}},sessionManager:{getBranch:()=>branch}};
  const branch=[{type:'message',message:{role:'user',content:'Нет, используй pnpm вместо npm.'}}];
  await hooks.agent_settled({aborted:true},ctx);
  branch.push({type:'message',message:{role:'toolResult',toolName:'question',isError:false,details:{dismissed:true}}});
  await hooks.agent_settled({},ctx);branch.pop();
  branch.push({type:'message',message:{role:'assistant',stopReason:'error'}});
  await hooks.agent_settled({},ctx);branch.pop();
  await hooks.command('auto off',ctx);await hooks.agent_settled({},ctx);
  assert.deepEqual(await store.loadAll(cwd),[]);
});

test('real SDK learns and replaces a project preference across sessions with no manual memory calls',async t=>{
  const cwd=await isolated(t);
  const modelRuntime=await sdk.ModelRuntime.create({credentials:new ai.InMemoryCredentialStore(),modelsPath:null,modelsStorePath:join(cwd,'catalog'),refreshOnCreate:false});
  const faux=ai.createFauxCore({});
  modelRuntime.registerProvider(faux.provider,{api:faux.api,apiKey:'fixture',baseUrl:'https://example.invalid',models:faux.models,streamSimple:faux.streamSimple});
  async function turn(text) {
    const options={cwd,agentDir:cwd,settingsManager:sdk.SettingsManager.inMemory({cacheWarming:'off',retry:{enabled:false}})};
    const resourceLoader=new sdk.DefaultResourceLoader({...options,noExtensions:true,noSkills:true,noThemes:true,noContextFiles:true,noPromptTemplates:true,additionalExtensionPaths:[new URL('../extensions/memory/index.ts',import.meta.url).pathname]});
    await resourceLoader.reload();assert.deepEqual(resourceLoader.getExtensions().errors,[]);
    const {session}=await sdk.createAgentSession({...options,modelRuntime,resourceLoader,model:faux.getModel(),tools:[],sessionManager:sdk.SessionManager.inMemory(cwd)});
    try {
      faux.setResponses([ai.fauxAssistantMessage('OK')]);
      await session.prompt(text);
      assert.equal(session.agent.state.messages.at(-1).stopReason,'stop');
      return session.agent.state.systemPrompt;
    } finally {session.dispose();}
  }
  await turn('Нет, используй pnpm вместо npm.');
  assert.match(await turn('Установи зависимости проекта.'),/Use pnpm\./);
  assert.doesNotMatch(await turn('No, use yarn instead of pnpm.'),/Use pnpm\./);
  const final=await turn('Install dependencies');
  assert.match(final,/Use yarn\./);assert.doesNotMatch(final,/Use pnpm\./);
  assert.equal((await store.lessonHistory(cwd,'package manager')).length,2);
});

test('both capture opt-outs leave local recall available and the session override resets',async t=>{
  const cwd=await isolated(t), hooks={};
  await store.addMemory(cwd,{text:'Staging account'});
  const ctx={cwd,ui:{notify(){}},sessionManager:{getBranch:()=>[{type:'message',id:'1',message:{role:'user',content:'Remember: always run gofmt before committing'}}]}};
  process.env.PI_MEMORY_AUTO='0';
  memory({on(name,fn){hooks[name]=fn;},registerCommand(_,c){hooks.command=c.handler;}});
  for (const mode of ['0','1']) {
    process.env.PI_MEMORY_AUTO=mode;
    hooks.session_start();
    if(mode==='1') await hooks.command('auto off',ctx);
    await hooks.agent_settled({},ctx);
    assert.equal((await store.loadAll(cwd)).length,1);
    const sections={};
    await hooks.before_agent_start({messageType:'user',prompt:'Staging',systemPromptOptions:{sections}},ctx);
    assert.match(sections.long_term_memory,/Staging account/);
  }
  hooks.session_start();
  await hooks.agent_settled({},ctx);
  assert.equal((await store.loadAll(cwd)).length,2);
});
