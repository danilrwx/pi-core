import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { prepareDelegation } from '../extensions/orchestrator/delegate.ts';
import { nativeWorktree } from '../extensions/orchestrator/grants.ts';
import type { Task } from '../extensions/orchestrator/graph.ts';

const signal = new AbortController().signal;
const task = (role:Task['role'],goal='Inspect changes'):Task => ({id:'id-'+role,role,goal,dependsOn:[],write:[]});
function fixture(t:TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'pi-grants-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git = (...args:string[])=>execFileSync('git',args,{cwd:root,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'Test',GIT_COMMITTER_EMAIL:'test@example.invalid'}});
  git('init','-q');
  git('commit','--allow-empty','-qm','temporary fixture');
  mkdirSync(join(root,'sub'));
  const calls:string[] = [];
  const ctx = {cwd:join(root,'sub'),hasUI:true,mode:'tui',isProjectTrusted:()=>true,
    sessionManager:{getBranch:()=>[{type:'message',message:{role:'user',content:[{type:'text',text:'Проверь обе сборки на тестовом стенде и верни исходную версию.'}]}}]},
    ui:{confirm:async()=>{calls.push('unexpected prompt');return false;}}} as unknown as ExtensionContext;
  return {ctx,root,calls,git};
}

test('native delegation starts in the trusted project and linked trees without a batch prompt',async t=>{
  const {root,ctx,calls,git} = fixture(t);
  const linked = join(root,'linked');
  git('worktree','add','-q','--detach',linked);
  assert.equal((await nativeWorktree(ctx,undefined,[task('worker')],{},signal)).root,root);
  const access = {infrastructure:'Test on staging and restore',authorization:'Проверь обе сборки на тестовом стенде'};
  const tree=await nativeWorktree(ctx,'../linked',[task('tester')],access,signal);
  assert.equal(tree.root,linked);
  assert.deepEqual(calls,[]);
  git('-C',linked,'commit','--allow-empty','-qm','new revision');
  await assert.rejects(tree.verify(signal),/HEAD changed/);
});

test('agent claims cannot replace a user quote; publication can cite the original user message',async t=>{
  const {ctx,calls} = fixture(t);
  const tasks=[task('worker')];
  const access={publish:'Push feature branch',authorization:'Push the feature branch'};
  for(const role of ['assistant','toolResult','user']) {
    Object.assign(ctx.sessionManager,{getBranch:()=>[{type:'message',message:{role,content:access.authorization}}]});
    const run=nativeWorktree(ctx,undefined,tasks,access,signal);
    if(role==='user') await run; else await assert.rejects(run,/No matching user/);
  }
  assert.deepEqual(calls,[]);
});

test('rejects invalid grants, spoofing, unattended modes and unrelated worktrees without prompting',async t=>{
  const {ctx,calls,root} = fixture(t);
  const other = fixture(t);
  symlinkSync(root,join(root,'alias'));
  const tasks = [task('worker')];
  for (const patch of [{hasUI:false},{mode:'rpc'},{mode:'json'},{mode:'print'}]) {
    await assert.rejects(nativeWorktree({...ctx,...patch} as ExtensionContext,undefined,tasks,{},signal),/interactive/);
  }
  await assert.rejects(nativeWorktree({...ctx,isProjectTrusted:()=>false} as ExtensionContext,undefined,tasks,{},signal),/trusted project/);
  for (const publish of ['',' ','a\nb','x\x1by','x\u202ey','x\u2029y','a'.repeat(513)]) {
    await assert.rejects(nativeWorktree(ctx,undefined,tasks,{publish},signal));
  }
  for (const tree of [join(root,'alias'),other.root,ctx.cwd]) await assert.rejects(nativeWorktree(ctx,tree,tasks,{},signal));
  for (const invalid of [[],[task('worker','a'.repeat(2001))],[{...task('worker'),id:'fake\n'}],Array(17).fill(task('worker'))]) {
    const tasks=invalid.map(({write,...task})=>task);
    assert.throws(()=>prepareDelegation(ctx,{context:'test',tasks,access:{}}),/Expected 1 to 16 tasks|Invalid task goal|Invalid or duplicate task id/);
  }
  await assert.rejects(nativeWorktree(ctx,undefined,tasks,Object.create({publish:'anything'}),signal));
  await assert.rejects(nativeWorktree(ctx,undefined,[task('reviewer')],{infrastructure:'deploy'},signal));
  await assert.rejects(nativeWorktree(ctx,undefined,tasks,{},AbortSignal.abort()));
  assert.deepEqual(calls,[]);
});

test('brief validation applies to both live and snapshot tasks without changing the graph',()=>{
  for(const access of [undefined,{}]) {
    const prepare=(brief:unknown)=>prepareDelegation({} as ExtensionContext,{context:'shared',access,
      tasks:[{id:'one',role:'explorer',goal:'Find code',brief:brief as never}]});
    for(const invalid of [{},{acceptance:' '},{acceptance:'a',publish:'yes'},
      {acceptance:'a',state:'x'.repeat(1025)},{acceptance:'a',failure:'\0'}]) assert.throws(()=>prepare(invalid),/Invalid task brief/);
    const brief={acceptance:'Report location',approach:'Inspect callers'};
    const result=prepare(brief);
    assert.deepEqual(result.briefs.get('one'),brief);
    assert.ok(!JSON.stringify(result.tasks).includes('Inspect callers'));
  }
});
