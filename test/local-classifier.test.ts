import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { classifierConfig, configPath, localOptions, saveClassifier } from '../extensions/lib/classifier-config.ts';
import { classifyLocal, localPid, stopLocal } from '../extensions/lib/local-classifier.ts';
import { localPaths, ensureLocal } from '../extensions/lib/local-install.ts';
import { benchmark } from '../extensions/classifier/benchmark.ts';
import { distill } from '../extensions/classifier/distill.ts';
import { compareMu } from '../extensions/classifier/mu.ts';
import register from '../extensions/classifier/index.ts';

function isolate(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-local-test-'));
  const before = {HOME:process.env.HOME, PI_CODING_AGENT_DIR:process.env.PI_CODING_AGENT_DIR};
  process.env.HOME = dir;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(async () => {
    await stopLocal();
    for (const [k,v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(dir, {recursive:true, force:true});
  });
  assert.equal(configPath(),join(dir,'classifier.json'));
  const paths = localPaths();
  for (const path of Object.values(paths)) assert.ok(path.startsWith(dir + '/'), 'unsafe fixture path');
}

test('local defaults are optional and partial overrides survive preset changes', async t => {
  isolate(t);
  const defaults = localOptions();
  assert.ok(defaults.threads >= 1 && defaults.threads <= 4);
  assert.equal(defaults.idleTimeout, 60);
  assert.deepEqual(localOptions({}), defaults);
  await saveClassifier({order:['local'], local:{threads:2}});
  assert.deepEqual(localOptions(classifierConfig()?.local), {...defaults, threads:2});
  for (const local of [null, [], {model:'../invalid'}, {threads:0}, {idleTimeout:0}, {context:1.5}, {unknown:1}]) {
    writeFileSync(configPath(), JSON.stringify({order:['local'],local}));
    assert.equal(classifierConfig(), undefined);
  }
});

test('declining installation neither downloads nor creates a preset', async t => {
  isolate(t);
  assert.equal(await ensureLocal({ui:{confirm:async()=>false,notify(){}}} as any), false);
  assert.equal(existsSync(localPaths().root), false);
  assert.equal(existsSync(configPath()), false);
});

test('one private worker serves concurrent calls, stops on idle, restarts and exits on shutdown', async t => {
  isolate(t);
  const {binary,model} = localPaths();
  mkdirSync(dirname(binary),{recursive:true});
  mkdirSync(dirname(model),{recursive:true});
  writeFileSync(join(dirname(model),'tiny.gguf'),'fixture',{flag:'wx'});
  writeFileSync(binary, `#!${process.execPath}
const http = require('node:http');
const arg = key => process.argv[process.argv.indexOf(key)+1];
if(arg('-t') !== '2' || arg('-c') !== '512' || !arg('-m').endsWith('/tiny.gguf')) process.exit(1);
http.createServer((req,res)=>{
  if(req.headers.authorization) return res.writeHead(401).end();
  req.resume();
  res.end(JSON.stringify({answers:{ok:{type:'noul',noul:0.9}}}));
}).listen(arg('--host'));
`,{mode:0o700,flag:'wx'});
  const local = {model:'tiny',threads:2,context:512,idleTimeout:1};
  await saveClassifier({order:['openrouter'],local});
  let command:any, shutdown:any;
  register({on(_name:string,fn:any){shutdown=fn;}, registerCommand(_name:string,c:any){command=c;}} as any);
  await command.handler('local',{ui:{notify(){}}});
  assert.deepEqual(classifierConfig(),{order:['local'],local});
  assert.equal(localPid(),undefined);
  const run = () => classifyLocal(localOptions(local),{state:{},questions:{ok:{type:'bool',instructions:'OK?',criteria:{true:'yes',false:'no'}}}},AbortSignal.timeout(4000));
  const first = run();
  const pid = localPid()!;
  const second = run();
  assert.ok(pid);
  assert.equal(localPid(),pid);
  for (const result of await Promise.all([first,second])) assert.equal(result.stopReason,'stop');
  // Auto uses registered Jev before an installed worker, then falls back on 402.
  const {classify} = await import('../extensions/lib/classifier.ts');
  const calls:string[]=[];
  let paid=true;
  const ctx:any={ui:{notify(){}},modelRegistry:{
    getModelsOfType:(_:string,provider:string)=>[{provider,id:'typesafe/jev-test'}],
    getProviderAuthStatus:()=>({configured:true}),
    classify:async(m:any,_q:any,options:any)=>{
      calls.push(m.provider);
      if(paid) return {stopReason:'stop',answers:{ok:{type:'bool',probability:0.1}}};
      options.onResponse({status:402});
      return {stopReason:'error'};
    },
  }};
  await command.handler('auto',ctx);
  const decide=()=>classify(ctx,{state:{},questions:{ok:{type:'bool',instructions:'OK?',criteria:{true:'yes',false:'no'}}}},AbortSignal.timeout(4000));
  assert.equal((await decide()).key,'openrouter/typesafe/jev-test');
  paid=false;
  assert.equal((await decide()).key,'local/tiny');
  assert.deepEqual(calls,['openrouter','openrouter','flant']);
  await sleep(1400);
  assert.equal(localPid(),undefined);
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  await run();
  const next = localPid()!;
  assert.notEqual(next,pid);
  await shutdown();
  assert.throws(()=>process.kill(next,0),{code:'ESRCH'});
});

test('available Jev first, installed Julia last; private data only to opted-in providers', async t => {
  isolate(t);
  const {classifiers} = await import('../extensions/lib/classifier.ts');
  const order = ['openrouter','flant','local'];
  assert.deepEqual(classifierConfig()?.order,order);
  let openrouter = false;
  const ctx:any = {modelRegistry:{
    getModelsOfType:(_:string,provider:string)=>[{provider,id:'typesafe/jev-test'}],
    getProviderAuthStatus:(p:string)=>({configured:p==='flant'||openrouter}),
  }};
  const available = (name:'memory'|'output')=>classifiers(ctx,name).map(c=>c.model.provider);
  assert.deepEqual(available('output'),['flant']);
  assert.deepEqual(available('memory'),[]);
  await saveClassifier({order,privateFallback:['flant']});
  openrouter=true;
  assert.deepEqual(available('memory'),['flant']);
  assert.deepEqual(available('output'),['openrouter','flant']);
  const {binary,model}=localPaths();
  for (const file of [binary,model]) {mkdirSync(dirname(file),{recursive:true});writeFileSync(file,'fixture');}
  assert.deepEqual(available('output'),order);
  assert.deepEqual(available('memory'),['local','flant']);
  await saveClassifier({order:['local'],privateFallback:['flant']});
  assert.deepEqual(available('memory'),['local']);
});

test('external benchmark requires interactive consent for the exact validation target', async t => {
  isolate(t);
  const {binary,model} = localPaths();
  for (const path of [binary,model]) {
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,'fixture');
  }
  let prompts = 0, calls = 0;
  const ctx = {
    hasUI: false,
    ui: {notify: assert.fail, confirm: async (_:string, message:string) => {
      assert.match(message,/120 synthetic validation requests to fixture\/jev-test/);
      prompts++;
      return false;
    }},
    modelRegistry: {
      getModelsOfType: () => [{provider:'fixture',id:'jev-test'}],
      getProviderAuthStatus: () => ({configured:true}),
      classify: () => { calls++; },
    },
  };
  await benchmark(ctx as any,'fixture/jev-test',100);
  ctx.hasUI = true;
  await benchmark(ctx as any,'fixture/jev-test',100);
  assert.equal(prompts,1);
  ctx.ui.confirm = async (_,message) => {
    assert.match(message,/440 synthetic requests to fixture\/jev-test/);
    prompts++;
    return false;
  };
  await distill(ctx as any,"fixture/jev-test",100);
  ctx.hasUI = false;
  await distill(ctx as any,"fixture/jev-test",100);
  assert.equal(prompts,2);
  ctx.ui.confirm = async (_,message) => {
    assert.match(message,/128 synthetic requests to fixture\/jev-test/);
    prompts++;
    return false;
  };
  await compareMu(ctx as any,"fixture/jev-test",100);
  ctx.hasUI = true;
  await compareMu(ctx as any,"fixture/jev-test",100);
  assert.equal(prompts,3);
  assert.equal(calls,0);
});

test('skills fallback when managed worker is absent cannot receive the private query',async t=>{
  isolate(t);
  await saveClassifier({order:['local','demo'],features:{skills:{mode:'shadow',order:['local','demo']}}});
  let hook:any;
  register({on:(name:string,fn:unknown)=>{if(name==='before_agent_start')hook=fn;},registerCommand(){},
    getCommands:()=>[{source:'skill',name:'skill:tracing',description:'Debug network latency in logs'}]} as any);
  const requests:unknown[]=[];
  const ctx={ui:{notify(){}},modelRegistry:{getModelsOfType:()=>[{provider:'demo',id:'jev-test'}],
    getProviderAuthStatus:()=>({configured:true}),classify:async (_:unknown,body:unknown)=>{
      requests.push(body);return {stopReason:'stop',answers:{s0:{type:'bool',probability:0.91}}};
    }}};
  await hook({messageType:'user',prompt:'Debug network latency /private/client-929',
    systemPromptOptions:{skills:[{name:'tracing'}],sections:{}}},ctx);
  assert.equal(requests.length,1);
  assert.doesNotMatch(JSON.stringify(requests),/private|client-929|"query"/);
  assert.match(JSON.stringify(requests),/"terms":\["debug","network","latency"\]/);
});
