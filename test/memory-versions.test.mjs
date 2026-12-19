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
  const notices=[];
  const ctx={cwd:'/test',ui:{notify(text){notices.push(text);}},
    get modelRegistry(){throw new Error('Memory must remain local');}};
  function session() {
    const hooks={};
    memory({registerCommand(_,c){hooks.command=c.handler;},on(name,fn){hooks[name]=fn;}});
    return {
      async command(args){await hooks.command(args,ctx);return notices.at(-1);},
      async recall(prompt){const sections={};await hooks.before_agent_start({messageType:'user',prompt,systemPromptOptions:{sections}},ctx);return sections.long_term_memory;},
    };
  }
  return {ctx,cwd:ctx.cwd,session,...session()};
}

test('only the latest explicit version survives in recall, search, list and index',async t=>{
  const f=await setup(t);
  await store.saveLesson(f.cwd,'Package manager','Use npm.');
  await store.saveLesson(f.cwd,'package manager','Use pnpm.');
  assert.ok((await store.saveLesson(f.cwd,'package manager','Use pnpm.')).duplicate);
  assert.match(await f.command('history PACKAGE MANAGER'),/v1 · superseded.*Use npm\.\nv2 · active.*Use pnpm\./);
  const next=f.session();
  const recalled=await next.recall('Which package manager should I use?');
  assert.match(recalled,/Use pnpm/);
  assert.doesNotMatch(recalled,/Use npm/);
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
  assert.match(await f.command('rule test => password: abcdefghijklmnop'),/secret/);
  await f.command('add Check using vitest');
  assert.equal((await f.recall('vitest')).match(/Check using vitest/g).length,1);
});

test('conditional notes round-trip; the lesson is searchable but not a trigger', async t=>{
  const f = await setup(t);
  const rule = {trigger:'When deploying React widgets',text:'Private guidance for legacy mobile apps',
    description:'Private title',tags:['private-tag']};
  const saved = await store.addMemory(f.cwd,rule);
  assert.equal(saved.duplicate,false);
  assert.doesNotMatch(saved.memory.id,/private/);
  assert.equal((await store.addMemory(f.cwd,rule)).duplicate,true);
  assert.equal((await store.addMemory(f.cwd,{...rule,trigger:'When importing CSV files'})).duplicate,false);
  const all = await store.loadAll(f.cwd);
  assert.equal(all.length,2);
  assert.equal(all.find(m=>m.trigger===rule.trigger).text,rule.text);
  assert.equal(store.searchMemories(all,'private guidance').length,2);
  assert.equal(await f.recall('legacy mobile apps'),undefined);
  assert.match(await f.recall('deploying React widgets'),/Condition: When deploying React widgets; lesson \(private-tag\): Private guidance/);
  assert.equal(await f.recall('deploying React'), undefined);
});

test('whole words, competing notes and unambiguous exact rules', async t=>{
  const f = await setup(t);
  await store.addMemory(f.cwd,{text:'Raven billing smoke test: A-19'});
  assert.equal(await f.recall('bill'),undefined);
  assert.match(await f.recall('Raven billing'),/A-19/);
  await store.addMemory(f.cwd,{trigger:'amber queue escalation',text:'AQ-793'});
  await store.addMemory(f.cwd,{text:'Other project: archive billing invoices'});
  assert.match(await f.recall('What is the amber queue escalation code? From project notes. No tools.'),/AQ-793/);
  await store.addMemory(f.cwd,{text:'Raven billing smoke test: B-12'});
  const both = await f.recall('Raven billing');
  assert.match(both,/A-19/);
  assert.match(both,/B-12/);
  assert.match(await f.recall('amber queue escalation'),/AQ-793/);
  assert.equal(await f.recall('not amber queue escalation'),undefined);
  await store.addMemory(f.cwd,{trigger:'amber queue escalation',text:'AQ-004'});
  assert.equal(await f.recall('amber queue escalation'),undefined);
});

test('rules require the right phase and no strong competing note',async t=>{
  const f = await setup(t);
  await f.command('rule Before staging deploy => Read the runbook');
  assert.match(await f.recall('Before staging deploy'), /runbook/);
  for (const prompt of ['After staging deploy','staging deploy','Before staging. Deploy','Before staging deploy password=0123456789'])
    assert.equal(await f.recall(prompt),undefined);
  await f.command('add Staging deploy needs approval');
  const result = await f.recall('Before staging deploy');
  assert.match(result,/approval/);
  assert.doesNotMatch(result,/runbook/);
});

test('bounded recall ranks across both scopes without recording votes or counters',async t=>{
  const f = await setup(t);
  for (let n=0;n<6;n++) await store.addMemory(f.cwd,{text:'Staging '+n+' '+ 'a'.repeat(1000),description:'Staging'});
  await store.addMemory(f.cwd,{text:'Staging deploy',scope:'global'});
  const result = await f.recall('Staging deploy');
  assert.match(result.split('\n')[1],/global.*Staging deploy/);
  assert.equal(result.split('\n').length,6);
  assert.ok(result.length<=4000);
});
