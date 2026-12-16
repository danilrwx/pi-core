import { strict as assert } from 'node:assert';
import { mkdtempSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { featureConfig, classifierConfig, saveClassifier, configPath, setFeatureMode } from '../extensions/lib/classifier-config.ts';
import { classify } from '../extensions/lib/classifier.ts';
import { classifierStats } from '../extensions/lib/classifier-stats.ts';
import register from '../extensions/classifier/index.ts';
import { compare, summarize } from '../benchmarks/jev/compare.ts';

function isolate(t:TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'features-'));
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old; });
  assert.equal(configPath(),join(dir,'classifier.json'));
}

test('legacy session settings do not disable Jev', t => {
  isolate(t);
  writeFileSync(configPath(),JSON.stringify({order:['demo'],features:{sessions:'auto',memory:'off'}}));
  assert.deepEqual(classifierConfig(),{order:['demo'],features:{memory:'off'}});
});

test('feature overrides are independent and invalid settings fail closed', async t => {
  isolate(t);
  await saveClassifier({order:['demo'],threshold:0.72,outputFilter:'shadow', features:{memory:'shadow',background:{mode:'off',threshold:0.93,timeoutMs:350,order:['other']}}});
  for (const name of ['memory','skills'] as const) assert.deepEqual(featureConfig(name).order,['demo']);
  await setFeatureMode('background','shadow');
  assert.deepEqual(featureConfig('background'),{mode:'shadow',order:['other'],threshold:0.93,timeoutMs:350});
  assert.deepEqual(featureConfig('output'),{mode:'shadow',order:['demo'],threshold:0.72,timeoutMs:2500});
  for (const features of [{typo:'on'},{skills:{mode:'typo'}},{memory:null},{output:{mode:'on',order:[]}},{memory:{mode:'on',threshold:2}},{skills:{mode:'on',extra:true}}]) {
    writeFileSync(configPath(),JSON.stringify({order:['demo'],features}));
    assert.equal(classifierConfig(),undefined);
    assert.deepEqual(featureConfig('output').order,[]);
  }
});

test('recommendations never load skills, never transmit raw prompts and require shadow for the same policy',async t=>{
  isolate(t);
  await saveClassifier({order:['global'],features:{skills:'off'}});
  const hooks:any = {},commands:any = {}, notices:string[] = [], requests:any[] = [];
  register({on:(n:string,h:unknown)=>hooks[n]=h,registerCommand:(n:string,c:unknown)=>commands[n]=c,
    getCommands:()=>[{source:'skill',name:'skill:tracing',description:'Debug network latency in logs'}]} as any);
  const ctx = {ui:{notify:(text:string)=>notices.push(text)},modelRegistry:{
    getModelsOfType:(_:string,provider:string)=>[{provider,id:'jev-demo'}], getProviderAuthStatus:()=>({configured:true}),
    classify:async (model:any,body:any)=>{requests.push({model,body});return {stopReason:'stop',answers:{s0:{type:'bool',probability:.91}}};},
  }};
  const run = (s:string)=>commands.jev.handler('feature skills '+s,ctx);
  const event = {messageType:'user',prompt:'private.customer asks about network latency',systemPromptOptions:{skills:[{name:'tracing'}],sections:{required:'always'}}};
  const suggest = (prompt=event.prompt)=>hooks.before_agent_start({...event,prompt},ctx);
  await suggest(); await run('shadow demo');
  await suggest('/skill:tracing network'); await suggest('use tracing for network'); await suggest('unrelated');
  assert.equal(requests.length,0);
  await run('on'); assert.equal(featureConfig('skills').mode,'shadow');
  await suggest();
  assert.equal(requests[0].model.provider,'demo');
  assert.doesNotMatch(JSON.stringify(requests),/private.customer/);
  assert.deepEqual(event.systemPromptOptions.sections,{required:'always'});
  await run('shadow other'); await run('on'); assert.equal(featureConfig('skills').mode,'shadow');
  await suggest(); await run('on'); await suggest();
  assert.match(JSON.stringify(event.systemPromptOptions.sections),/skill:tracing/);
  const stats = classifierStats().find(x=>x.feature==='skills')!;
  assert.equal(stats.applied,1); assert.equal(stats.calls,3); assert.equal(stats.cost,undefined);
});

test('comparison requires consent, pins providers and does not alter settings or retry failed calls',async t=>{
  isolate(t); await saveClassifier({order:['global']});
  const calls:string[] = [], notes:string[] = [];
  let allow = false;
  const ctx:any={hasUI:true,ui:{confirm:async()=>allow,notify:(s:string)=>notes.push(s)},modelRegistry:{
    getModelsOfType:(_:string,provider:string)=>[{provider,id:'jev'}],getProviderAuthStatus:()=>({configured:true}),
    classify:async(m:any)=>{calls.push(m.provider);if(m.provider==='other')throw Error('offline');return {stopReason:'stop',answers:{decision:{type:'bool',probability:.9}}};},
  }};
  await compare(ctx,'demo,other',2500); assert.equal(calls.length,0);
  allow=true; await compare(ctx,'demo,other',2500);
  assert.deepEqual(calls,[...Array(40).fill('demo'),'other']);
  assert.match(notes.at(-1)!,/40 unanswered/);
  assert.deepEqual(classifierConfig(),{order:['global']});
});

test('aborting a hung provider settles the call and does not retry',async t=>{
  isolate(t);await saveClassifier({order:['demo','other'],timeoutMs:250});
  let calls=0;
  const ctx:any={modelRegistry:{getModelsOfType:(_:string,provider:string)=>[{provider,id:'jev'}],getProviderAuthStatus:()=>({configured:true}),classify:()=>{calls++;return new Promise(()=>{});}}};
  const controller = new AbortController();
  const result = classify(ctx,{state:{},questions:{}},controller.signal,'background');
  controller.abort(); await assert.rejects(result); assert.equal(calls,1);
  const pending = classify(ctx,{state:{},questions:{}},new AbortController().signal,'background');
  // Check with a separate bounded provider deadline, even when the SDK ignores abort.
  const keepAlive = setTimeout(()=>{},4000);
  try { await assert.rejects(pending); assert.equal(calls,2); } finally {clearTimeout(keepAlive);}
});

test('automatic LSP grouping preserves every location and sends only counts', async t => {
  isolate(t);
  const {groupDiagnostics} = await import('../extensions/code-intelligence/group-diagnostics.ts');
  const lines = Array.from({length:45},(_,i)=>`ERROR [${i+1}:2] private missing field`);
  lines.push('WARN [46:2] private missing field','ERROR [47:2] other');
  const requests:any[] = [];
  const ctx:any = {ui:{notify(){}},modelRegistry:{getModelsOfType:()=>[{provider:'demo',id:'jev-demo'}],getProviderAuthStatus:()=>({configured:true}),
    classify:async (_:unknown, body:unknown)=>{requests.push(body);return {stopReason:'stop',answers:{group:{type:'bool',probability:.99}}};}}};
  await saveClassifier({order:['demo'],features:{output:'shadow'}});
  assert.equal(await groupDiagnostics(ctx,lines),lines.join('\n'));
  await setFeatureMode('output','on');
  const compact = await groupDiagnostics(ctx,lines);
  assert.equal(requests.length,2);
  assert.doesNotMatch(JSON.stringify(requests),/private|missing field/);
  assert.deepEqual(compact.match(/\[\d+:2\]/g),lines.join('\n').match(/\[\d+:2\]/g));
  assert.equal(compact.split('\n').length,3);
  ctx.modelRegistry.classify = async ()=>{throw Error('offline')};
  assert.equal(await groupDiagnostics(ctx,lines),lines.join('\n'));
});

test('automatic defaults include all five features and honor explicit opt-outs',async t=>{
  isolate(t);
  for (const name of ['output','background','orchestrator','skills','memory'] as const) {
    assert.equal(featureConfig(name).mode,'auto');
  }
  await saveClassifier({order:['demo'],memory:false,outputFilter:'off',features:{background:'off'}});
  for (const name of ['memory','output','background'] as const) assert.equal(featureConfig(name).mode,'off');
  await saveClassifier({order:['demo']});
  for (const name of ['memory','skills'] as const) assert.deepEqual(featureConfig(name).order,['demo']);
  for (const name of ['output','background'] as const) assert.deepEqual(featureConfig(name).order,['demo']);
  writeFileSync(configPath(),'{');
  assert.equal(featureConfig('output').mode,'off');
});

test('benchmark sets are balanced, independent and preserve the original five cases',async()=>{
  const {cases,holdout} = await import('../benchmarks/jev/cases.ts');
  assert.equal(cases.filter(c=>c.original).length,5);
  assert.equal(new Set([...cases,...holdout].map(c=>c.text)).size,60);
  for (const [samples,count] of [[cases,2],[holdout,1]] as const) {
    const groups = new Map<string,number>();
    for (const c of samples) {
      const key = `${c.feature}/${c.language}/${c.expected}`;
      groups.set(key,(groups.get(key)??0)+1);
    }
    assert.equal(groups.size,20);
    assert.ok([...groups.values()].every(n=>n===count));
  }
  const rows = cases.map(c=>({...c,probability:0.5,ms:1}));
  assert.deepEqual(summarize(rows,.5),{correct:20,fp:20,fn:0});
  assert.deepEqual(summarize(rows,.8),{correct:20,fp:0,fn:20});
});

test('validation pins one call per cloud example; no calibration retries or labels on wire',async t=>{
  isolate(t);
  const payloads:any[] = [], notes:string[]=[];
  const ctx:any={hasUI:true,ui:{confirm:async()=>true,notify:(s:string)=>notes.push(s)},modelRegistry:{
    getModelsOfType:()=>[{provider:'demo',id:'jev'}],getProviderAuthStatus:()=>({configured:true}),
    classify:async(_:unknown,request:any)=>{payloads.push(request);return {stopReason:'stop',answers:{decision:{type:'bool',probability:.6}}};},
  }};
  await compare(ctx,'demo',2500,true);
  assert.equal(payloads.length,20);
  for(const payload of payloads) assert.deepEqual(Object.keys(payload.state),['text']);
  assert.match(notes.at(-1)!,/20\/20 answered.*0 unanswered/);
  assert.match(notes.at(-1)!,/FP 10 · FN 0/);
  assert.match(notes.at(-1)!,/FP 0 · FN 10/);
});

test('all five features share the selected Jev; legacy allowlists are retired and private requests never replay',async t=>{
  isolate(t);
  const {features}=await import('../extensions/lib/classifier-config.ts');
  const {classifiers}=await import('../extensions/lib/classifier.ts');
  const registry=[{provider:'primary',id:'other'},{provider:'primary',id:'typesafe/jev-1.13'},{provider:'backup',id:'typesafe/jev-1.14'}];
  const messages:string[]=[],calls:string[]=[];
  const commands:any={};
  register({on(){},registerCommand:(n:string,c:unknown)=>commands[n]=c} as any);
  const ctx:any={ui:{notify:(text:string)=>messages.push(text)},modelRegistry:{
    getModelsOfType:(_:string,p?:string)=>registry.filter(m=>!p || p===m.provider),
    getProviderAuthStatus:()=>({configured:true}),
    classify:async(m:{id:string},_:unknown,opts:any)=>{calls.push(m.id);opts.onResponse({status:402});return {stopReason:'error'};},
  }};
  assert.equal(commands.classifier, undefined);
  const complete = (prefix:string) => commands.jev.getArgumentCompletions(prefix)?.map((item:{value:string}) => item.value);
  assert.deepEqual(complete('p'), ['pin']);
  assert.deepEqual(complete('feature sk'), ['feature skills']);
  assert.deepEqual(complete('feature skills sh'), ['feature skills shadow']);
  assert.deepEqual(complete('benchmark q'), ['benchmark quantiles']);
  assert.deepEqual(complete('compare fl'), ['compare flant']);
  assert.equal(complete('jev'), undefined);
  const run=(s:string)=>commands.jev.handler(s,ctx);
  await saveClassifier({order:['primary','backup'],features:{output:{mode:'auto',order:['backup']}}});
  for (const name of ['memory','skills'] as const) {
    await assert.rejects(classify(ctx,{state:{},questions:{}},AbortSignal.timeout(1000),name));
    assert.deepEqual(calls.splice(0),['typesafe/jev-1.13']);
  }
  await run('pin');
  const pinned=classifierConfig()!;
  assert.deepEqual(pinned.order,['primary/typesafe/jev-1.13']);
  writeFileSync(configPath(),JSON.stringify({...pinned,privateFallback:['backup']}));
  assert.deepEqual(classifierConfig(),pinned);
  for(const name of features) {
    assert.equal(featureConfig(name).mode,'auto');
    assert.deepEqual(classifiers(ctx,name).map(t=>t.key),pinned.order);
  }
  await assert.rejects(classify(ctx,{state:{},questions:{}},AbortSignal.timeout(1000),'background'));
  assert.deepEqual(calls,['typesafe/jev-1.13']);
  for (const bad of ['feature output shadow backup','local','flash','primary/other','llama.cpp/jev']) {
    await run(bad);
    assert.deepEqual(classifierConfig(),pinned);
  }
  registry.splice(1,1);
  for(const name of features) assert.deepEqual(classifiers(ctx,name),[]);
});

test('retired local-first profiles never silently start paid inference',async t=>{
  isolate(t);
  assert.deepEqual(classifierConfig()?.order,['openrouter','flant']);
  for(const order of [['local'],['local','demo'],['demo/other'],['llama.cpp']]) {
    writeFileSync(configPath(),JSON.stringify({order}));
    assert.equal(classifierConfig(),undefined);
    assert.equal(featureConfig('output').mode,'off');
  }
  writeFileSync(configPath(),JSON.stringify({order:['openrouter','flant','local']}));
  assert.deepEqual(classifierConfig()?.order,['openrouter','flant']);
});
