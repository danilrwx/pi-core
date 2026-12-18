import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';
const {default: memory} = await jiti.import('../extensions/memory/index.ts');
const store = await jiti.import('../extensions/memory/store.ts');

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(),'pi-versions-'));
  const env = process.env;
  process.env = {...env,PI_MEMORY_DIR:root,PI_CODING_AGENT_DIR:root};
  t.after(async()=>{ process.env=env; await rm(root,{recursive:true,force:true}); });
  await writeFile(join(root,'classifier.json'),JSON.stringify({order:['demo'],features:{memory:'on'}}));
  const requests=[], notices=[], branch=[];
  const ctx={cwd:'/test',hasUI:true,sessionManager:{getBranch:()=>branch,getSessionId:()=>'session'},
    ui:{notify(text){notices.push(text);},confirm:async()=>false},modelRegistry:{
      getModelsOfType:()=>[{provider:'demo',id:'jev-test'}],getProviderAuthStatus:()=>({configured:true}),
      async classify(_,request){requests.push(request);return {stopReason:'stop',answers:ctx.answers};},
    }};
  function session() {
    const hooks={};
    memory({registerCommand(_,c){hooks.command=c.handler;},on(name,fn){hooks[name]=fn;}});
    return {
      bash:(command,isError=false)=>hooks.tool_result({toolName:"bash",input:{command},isError},ctx),
      async command(args){await hooks.command(args,ctx);return notices.at(-1);},
      async recall(prompt){const sections={};await hooks.before_agent_start({messageType:'user',prompt,systemPromptOptions:{sections}},ctx);return sections.long_term_memory;},
    };
  }
  return {ctx,requests,branch,session,...session()};
}

test('only the latest explicit version survives in recall, search, list and index',async t=>{
  const f=await setup(t);
  assert.match(await f.command('lesson Package manager => Use npm.'),/active v1/);
  assert.match(await f.command('lesson package manager => Use pnpm.'),/active v2/);
  assert.match(await f.command('lesson package manager => Use pnpm.'),/Unchanged.*v2/);
  assert.match(await f.command('history PACKAGE MANAGER'),/v1 · superseded.*Use npm\.\nv2 · active.*Use pnpm\./);
  const next=f.session();
  const recalled=await next.recall('Which package manager should I use?');
  assert.match(recalled,/Use pnpm/);
  assert.doesNotMatch(recalled,/Use npm/);
  assert.equal(f.requests.length,0);
  for (const command of ['list','search package manager']) {
    const text=await next.command(command);
    assert.match(text,/Use pnpm/);
    assert.doesNotMatch(text,/Use npm/);
  }
  const active=await store.loadAll(f.ctx.cwd);
  assert.equal(active.length,1);
  const id=active[0].id;
  const index=await readFile(join(store.projectMemoryDir(f.ctx.cwd),'MEMORY.md'),'utf8');
  assert.doesNotMatch(index,/Use npm/);
  await assert.rejects(store.forgetMemory(f.ctx.cwd,id,true),/Only \/memory forget/);
  await assert.rejects(store.clearScope(f.ctx.cwd,'project',true),/Only \/memory clear/);
  assert.equal((await store.lessonHistory('/test','package manager')).length,2);
  assert.deepEqual(await store.lessonHistory('/other','package manager'),[]);
  await next.command('forget '+id);
  assert.deepEqual(await store.lessonHistory('/test','package manager'),[]);
});

test('reviewed correction: separate thresholds, consent-bound merge, then explicit local save',async t=>{
  const f=await setup(t);
  await f.command('lesson Проверки Go => Первая версия.');
  await f.command('lesson Проверки Go => Используй make check-go.');
  const correction='Для проверки Go теперь используй make unit-fast вместо make check-go.';
  f.branch.push({type:'message',message:{role:'user',content:correction}});
  const id=(await f.command('lessons')).match(/[0-9a-f]{12}/)[0];
  const merge=`lessons merge ${id} Проверки Go`;
  await f.command(merge);
  assert.equal(f.requests.length,0);
  f.ctx.ui.confirm=async()=>true;
  f.ctx.answers={merge:{type:'choice',choice:'supersede',confidence:0.91,probabilities:{supersede:0.93}}};
  assert.match(await f.command(merge),/preview: supersede/);
  assert.deepEqual(f.requests[0].state,{previous:'Используй make check-go.',correction});
  f.ctx.answers.merge.confidence=0.1;
  assert.match(await f.command(merge),/uncertain/);
  f.ctx.answers={capture:{type:'bool',probability:0.8},worth:{type:'bool',probability:0.7}};
  assert.match(await f.command('lessons jev '+id),/Consider saving/);
  f.ctx.answers.capture.probability=0.79;
  assert.match(await f.command('lessons jev '+id),/Insufficient/);
  assert.equal((await store.lessonHistory('/test','Проверки Go')).length,2);
  assert.match(await f.command(`lessons save ${id} Проверки Go`),/active v3/);
  assert.equal(f.requests.length,4);
});

test('queued revisions retain history; externally modified metadata is not overwritten',async t=>{
  await setup(t);
  const saved=await Promise.all(['One','Two','Three'].map(value=>store.saveLesson('/test','API port',value)));
  const history=await store.lessonHistory('/test','API port');
  assert.deepEqual(history.map(x=>x.text).sort(),['One','Three','Two']);
  const file=join(store.projectMemoryDir('/test'),saved[0].id+'.md');
  const changed=(await readFile(file,'utf8')).replace('metadata:', 'custom: keep\nmetadata:');
  await writeFile(file,changed);
  await assert.rejects(store.saveLesson('/test','API port','Four'),/Unrecognized/);
  assert.equal(await readFile(file,'utf8'),changed);
});

test('ordinary auto descriptions are not repeated and secrets are rejected for versions',async t=>{
  const f=await setup(t);
  assert.match(await f.command('lesson test => password: abcdefghijklmnop'),/secret/);
  await f.command('jev off');
  await f.command('add Check using vitest');
  assert.equal((await f.recall('vitest')).match(/Check using vitest/g).length,1);
});

test('package command evidence stays local to the recalled version and is not feedback',async t=>{
  const f=await setup(t);
  await f.command('lesson package manager => Use pnpm.');
  await f.recall('Choose the package manager');
  f.bash('pnpm test',true);
  f.bash('npm test | tail');
  assert.match(await f.command('stats'),/command: unknown/);
  f.bash('yarn test');
  const report=await f.command('stats');
  assert.match(report,/expected pnpm · last successful package command: yarn/);
  assert.match(report,/yes 0 · no 0/);
  await f.command('lesson package manager => Use npm.');
  assert.doesNotMatch(await f.command('stats'),/command: yarn/);
});
