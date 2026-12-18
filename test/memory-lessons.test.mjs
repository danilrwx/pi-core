import assert from 'node:assert/strict';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';
const { lessonCandidates, lessonReport } = await jiti.import('../extensions/memory/lessons.ts');
const { default: memory, looksLikeSecret } = await jiti.import('../extensions/memory/index.ts');
const user = content => ({ type:'message', message:{role:'user', content} });
let id = 0;
function call(command, isError=false, name='bash') {
  const toolCallId = String(++id);
  return [
    {type:'message',message:{role:'assistant',content:[{type:'toolCall',id:toolCallId,name,arguments:{command}}]}},
    {type:'message',message:{role:'toolResult',toolCallId,toolName:name,isError,content:'PRIVATE OUTPUT'}},
  ];
}
const run = (entries,notes=[]) => lessonCandidates(entries,notes,looksLikeSecret);
const fix = 'Нет, используй pnpm вместо npm.';

test('corrections are bounded, deduplicated and never inferred from ordinary tasks, quoted text or credentials', () => {
  const rows = ['давай','Нет, на этот раз используй npm','Нет, это точно так?', 'Never use password: whatever',
    'No, use this\nsource code', 'Never use https://invalid', '/memory add text', 'Нет, используй sk-1234567890abcdefghijklmnop'];
  assert.deepEqual(run(rows.map(user)).candidates, []);
  const events = [user(fix),user([{type:'text',text:fix}])];
  assert.equal(run(events).candidates[0].repeated,2);
  assert.equal(run(events,[{text:fix}]).knownCount,2);
  assert.equal(run(events,[{text:fix,trigger:'before release'}]).candidates.length,1);
  assert.equal(run(Array.from({length:10},(_,i)=>user(`Never use variant ${i}`))).candidates.length,8);
});

test('a conflicting preference and actual successful command are different signals', () => {
  const events=[user(fix),...call('pnpm test'),...call('npm test',true),user('next'),...call('npm test')];
  const [item]=run(events,[{text:'Use npm.'}]).candidates;
  assert.equal(item.conflict,true);
  assert.equal(item.observed,'pnpm');
  assert.equal(run([user(fix),...call('pnpm test | cat')]).candidates[0].observed,undefined);
});

test('recovery requires the same failing check, successful edit and later independent pass in one turn', () => {
  const check='go test ./private';
  const fail=call(check,true), edit=call(undefined,false,'edit'), pass=call(check);
  const result=run([user('fix'),...fail,...edit,...pass]);
  assert.equal(result.candidates[0].source,'recovery');
  assert.doesNotMatch(lessonReport(result),/private/i);
  for(const rows of [[...pass],[...edit,...call('go test ./other')],[...edit,user('next'),...pass],
    [...edit,...pass,...fail],[...call(undefined,true,'edit'),...pass],
    [{type:'message',message:{role:'assistant',content:[...edit[0].message.content,...pass[0].message.content]}},edit[1],pass[1]]]) {
    assert.deepEqual(run([user('fix'),...fail,...rows]).candidates,[]);
  }
});

test('lessons command is local by default; only selected correction reaches Jev and nothing is saved',async t=>{
  const root=await mkdtemp(join(tmpdir(),'pi-lessons-'));
  for(const key of ['PI_MEMORY_DIR','PI_CODING_AGENT_DIR']) {
    const prev=process.env[key];process.env[key]=root;
    t.after(()=>{if(prev===undefined)delete process.env[key];else process.env[key]=prev;});
  }
  await writeFile(join(root,'classifier.json'),JSON.stringify({order:['openrouter'],memory:true}));
  const branch=[user('private topic'),user(fix),...call('pnpm test')];
  let command,report,calls=0;
  memory({on(){},registerTool(){},registerCommand(_,c){command=c;}});
  const ctx={cwd:'/repo',sessionManager:{getBranch:()=>branch,getSessionId:()=> 'first'},ui:{notify(text){report=text;}},modelRegistry:{
    getModelsOfType:()=>[{provider:'openrouter',id:'typesafe/jev-1.13'}],getProviderAuthStatus:()=>({configured:true}),
    async classify(_,request){calls++;assert.deepEqual(request.state,{correction:fix});
      const yes={type:'bool',probability:0.99};
      return {stopReason:'stop',answers:{capture:yes,worth:calls===1?yes:{type:'bool',probability:2}}};},
  }};
  await command.handler('lessons jev '+run(branch).candidates[0].id,ctx);
  assert.equal(calls,0);
  await command.handler('lessons',ctx);
  const key=report.match(/[0-9a-f]{12}/)[0];
  await command.handler('lessons jev stale',ctx);
  assert.equal(calls,0);
  await command.handler('lessons jev '+key,ctx);
  assert.match(report,/Consider saving/);
  await command.handler('lessons jev '+key,ctx);
  assert.match(report,/unavailable/);
  await command.handler('jev off',ctx);
  await command.handler('lessons jev '+key,ctx);
  assert.equal(calls,2);
  assert.deepEqual(await readdir(root),['classifier.json']);
});

test('a reviewed rule survives a new extension instance; unrelated projects and prompts do not inherit it',async t=>{
  const root=await mkdtemp(join(tmpdir(),'pi-lesson-recall-'));
  const prev=process.env;
  process.env={...prev,PI_CODING_AGENT_DIR:root,PI_MEMORY_DIR:root};
  t.after(()=>{process.env=prev;});
  await writeFile(join(root,'classifier.json'),JSON.stringify({order:['openrouter'],memory:true}));
  function session() {
    const hooks={};
    memory({on(name,fn){hooks[name]=fn;},registerCommand(_,cmd){hooks.command=cmd.handler;},registerTool(){}});
    return hooks;
  }
  const ctx={cwd:'/repo',ui:{notify(){}},modelRegistry:{
    getModelsOfType:()=>[{provider:'openrouter',id:'typesafe/jev-1.13'}],getProviderAuthStatus:()=>({configured:true}),
    async classify(_,request){assert.doesNotMatch(JSON.stringify(request),/pnpm/); return {stopReason:'stop',answers:{c0:{type:'bool',probability:0.99}}};},
  }};
  await session().command('rule When installing dependencies => Use pnpm',ctx);
  async function recall(cwd,prompt){
    const event={messageType:'user',prompt,systemPromptOptions:{sections:{}}};
    await session().before_agent_start(event,{...ctx,cwd});
    return event.systemPromptOptions.sections.long_term_memory;
  }
  assert.match(await recall('/repo','installing dependencies'),/Use pnpm/);
  assert.equal(await recall('/other','installing dependencies'),undefined);
  assert.equal(await recall('/repo','check the linter'),undefined);
});
