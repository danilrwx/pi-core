import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { continuations, prepareDelegation } from '../extensions/orchestrator/delegate.ts';
import { nativeWorktrees } from '../extensions/orchestrator/grants.ts';
import { runTasks, type Task } from '../extensions/orchestrator/graph.ts';

const signal = new AbortController().signal;
const ctx = {mode:'tui',hasUI:true,isProjectTrusted:()=>true,sessionManager:{getSessionId:()=>'session',
  getBranch:()=>[{type:'message',message:{role:'toolResult',toolName:'delegate',toolCallId:'call'}}]}} as unknown as ExtensionContext;
const task = (id:string) => ({id,role:'worker' as const,goal:'inspect'});
const batch = {context:'shared',access:{},tasks:[{...task('one'),agent:'agent-1',worktree:'../linked'},task('two')]};

test('native routing stays out of graph tasks and rejects overlapping reuse and mixed grants',()=>{
  const {tasks,agents,worktrees} = prepareDelegation(ctx,batch);
  assert.deepEqual([...agents],[['one','agent-1']]);
  assert.deepEqual([...worktrees],[['one','../linked']]);
  assert.deepEqual(tasks[0],{...task('one'),write:[],dependsOn:[]});
  for (const patch of [{access:undefined},{resume:'retry'},{access:{publish:'push'}},{access:{infrastructure:'stage'}},
    {close:['agent-2']},{tasks:[batch.tasks[0],{...task('two'),agent:'agent-1'}]},
    {tasks:[{...task('one'),agent:'bad id'}]},{tasks:[{...task('one'),worktree:' \n'}]}]) {
    assert.throws(()=>prepareDelegation(ctx,{...batch,...patch}));
  }
  assert.throws(()=>prepareDelegation(ctx,{context:'shared',tasks:[{...task('one'),role:'explorer',agent:'existing'}]}));
  const snapshot = prepareDelegation(ctx,{context:'shared',tasks:[{...task('one'),role:'explorer'}]});
  assert.equal(snapshot.agents.size+snapshot.worktrees.size,0);
});

test('continuations preserve native agent IDs but never replay task-specific worktrees',()=>{
  const recovery = continuations();
  const offer = (args:Parameters<typeof prepareDelegation>[1]) => recovery.offer('session','call',args,'route',Date.now()+10000,[],
    [{id:'one',status:'needs_decision',reason:'choose',required:'answer'}],{},{});
  assert.equal(offer(batch),undefined);
  const resume = offer({...batch,tasks:[{...task('one'),agent:'reuse-1'}]});
  assert.ok(resume);
  const request = {resume,context:'answer',tasks:[]};
  assert.throws(()=>recovery.take(ctx,{...request,close:['reuse-1']},'route'));
  const prior = recovery.take(ctx,request,'route')!;
  assert.equal(prepareDelegation(ctx,prior.args).agents.get('one'),'reuse-1');
});

test('only registered roots of the trusted project are allowed; defaults and aliases share a key',async t=>{
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'pi-roots-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root = join(dir,'base'), linked = join(dir,'linked');
  const git = (...args:string[])=>execFileSync('git',args,{cwd:dir,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
    GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'Test',GIT_COMMITTER_EMAIL:'test@example.invalid'}});
  git('init','-q',root);
  git('-C',root,'commit','--allow-empty','-qm','fixture');
  git('-C',root,'worktree','add','-q','--detach',linked);
  git('init','-q','unrelated');
  symlinkSync(linked,join(dir,'alias'));
  const {tasks,worktrees} = prepareDelegation(ctx,batch);
  const local = {...ctx,cwd:root} as ExtensionContext;
  const trees = await nativeWorktrees(local,undefined,tasks,{},signal,worktrees);
  assert.equal(trees.get('one')!.root,linked);
  assert.equal(trees.get('two')!.root,root);
  const same = await nativeWorktrees(local,linked,tasks,{},signal,worktrees);
  assert.equal(same.get('one')!.root,same.get('two')!.root);
  for (const path of ['../unrelated','../alias','../missing']) {
    await assert.rejects(nativeWorktrees(local,undefined,tasks,{},signal,new Map([['one',path]])),/registered worktree/);
  }
  await assert.rejects(nativeWorktrees(local,undefined,tasks,{publish:'push'},signal,worktrees),/external/);
  await assert.rejects(nativeWorktrees(local,undefined,tasks,{},AbortSignal.abort(),worktrees));
});

test('busy roots do not block later independent work; failure releases a root and skips dependents',async()=>{
  const tasks:Task[] = ['a','b','c','d','e'].map(id=>({...task(id),write:[],dependsOn:id==='d'?['a']:id==='e'?['b']:[]}));
  const started:string[] = [], skipped:string[] = [], failed:string[] = [];
  let release!:()=>void;
  const gate = new Promise<void>(resolve=>{release=resolve;});
  const result = runTasks(tasks,async ({id})=>{
    started.push(id);
    if (id==='a') {await gate; throw new Error('test');}
    return id;
  },signal,3,{failed:t=>failed.push(t.id),skipped:t=>skipped.push(t.id)},t=>t.id==='c'?'other':'base');
  assert.deepEqual(started,['a','c']);
  release();
  const done = await result;
  assert.deepEqual(started,['a','c','b','e']);
  assert.deepEqual(skipped,['d']);
  assert.deepEqual(failed,['a']);
  assert.deepEqual([...done.keys()],['c','b','e']);
});
