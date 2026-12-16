import { localSkillRequest, shortlist, skillDecision } from '../extensions/classifier/skill-match.ts';
import { skillCases } from '../extensions/classifier/skill-cases.ts';
import { strict as assert } from 'node:assert';
import { mkdtempSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { featureConfig, classifierConfig, saveClassifier, configPath, setFeatureMode } from '../extensions/lib/classifier-config.ts';
import { classify } from '../extensions/lib/classifier.ts';
import { classifierStats } from '../extensions/lib/classifier-stats.ts';
import register from '../extensions/classifier/index.ts';
import { compare, summarize } from '../extensions/classifier/compare.ts';

function isolate(t:TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'features-'));
  const old = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => { if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old; });
  assert.equal(configPath(),join(dir,'classifier.json'));
}

test('feature overrides are independent, private by default and fail closed', async t => {
  isolate(t);
  await saveClassifier({order:['demo'],threshold:0.72,outputFilter:'shadow', features:{memory:'shadow',sessions:'shadow',background:{mode:'off',threshold:0.93,timeoutMs:350,order:['other']}}});
  for (const name of ['sessions','memory','skills'] as const) assert.deepEqual(featureConfig(name).order,['local']);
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
  const run = (s:string)=>commands.classifier.handler('feature skills '+s,ctx);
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
  assert.deepEqual(calls,[...Array(48).fill('demo'),'other']);
  assert.match(notes.at(-1)!,/48 unanswered/);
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

test('automatic defaults keep private consumers local and honor explicit opt-outs',async t=>{
  isolate(t);
  for (const name of ['output','memory','background','sessions','skills','orchestrator'] as const) {
    assert.equal(featureConfig(name).mode,'auto');
  }
  await saveClassifier({order:['demo'],memory:false,outputFilter:'off',features:{background:'off'}});
  for (const name of ['memory','output','background'] as const) assert.equal(featureConfig(name).mode,'off');
  await saveClassifier({order:['demo']});
  for (const name of ['memory','skills','sessions'] as const) assert.deepEqual(featureConfig(name).order,['local']);
  for (const name of ['output','background'] as const) assert.deepEqual(featureConfig(name).order,['demo']);
  writeFileSync(configPath(),'{');
  assert.equal(featureConfig('output').mode,'off');
});

test('benchmark sets are balanced, independent and preserve the original six cases',async()=>{
  const {cases,holdout} = await import('../extensions/classifier/cases.ts');
  assert.equal(cases.filter(c=>c.original).length,6);
  assert.equal(new Set([...cases,...holdout].map(c=>c.text)).size,72);
  for (const [samples,count] of [[cases,2],[holdout,1]] as const) {
    const groups = new Map<string,number>();
    for (const c of samples) {
      const key = `${c.feature}/${c.language}/${c.expected}`;
      groups.set(key,(groups.get(key)??0)+1);
    }
    assert.equal(groups.size,24);
    assert.ok([...groups.values()].every(n=>n===count));
  }
  const rows = cases.map(c=>({...c,probability:0.5,ms:1}));
  assert.deepEqual(summarize(rows,.5),{correct:24,fp:24,fn:0});
  assert.deepEqual(summarize(rows,.8),{correct:24,fp:0,fn:24});
});

test('validation pins one call per cloud example; no calibration retries or labels on wire',async t=>{
  isolate(t);
  const payloads:any[] = [], notes:string[]=[];
  const ctx:any={hasUI:true,ui:{confirm:async()=>true,notify:(s:string)=>notes.push(s)},modelRegistry:{
    getModelsOfType:()=>[{provider:'demo',id:'jev'}],getProviderAuthStatus:()=>({configured:true}),
    classify:async(_:unknown,request:any)=>{payloads.push(request);return {stopReason:'stop',answers:{decision:{type:'bool',probability:.6}}};},
  }};
  await compare(ctx,'demo',2500,true);
  assert.equal(payloads.length,24);
  for(const payload of payloads) assert.deepEqual(Object.keys(payload.state),['text']);
  assert.match(notes.at(-1)!,/24\/24 answered.*0 unanswered/);
  assert.match(notes.at(-1)!,/FP 12 · FN 0/);
  assert.match(notes.at(-1)!,/FP 0 · FN 12/);
});

test('local-first skill prefilter rejects weak overlaps without loading a model or fallback', async t => {
  isolate(t);
  await saveClassifier({order:['local','demo'],features:{skills:{order:['local','demo'],mode:'auto'}}});
  let hook:any;
  register({on:(name:string,fn:unknown)=>{ if (name==='before_agent_start') hook=fn; },registerCommand(){},
    getCommands:()=>[{source:'skill',name:'skill:tracing',description:'Debug network latency in logs'}]} as any);
  let lookups=0;
  const ctx={modelRegistry:{getModelsOfType:()=>{lookups++;return [];}}};
  for (const prompt of ['network network','network logs','logs','unrelated']) {
    await hook({messageType:'user',prompt,systemPromptOptions:{skills:[{name:'tracing'}],sections:{}}},ctx);
  }
  assert.equal(lookups,0);
});

test('strong RU and EN matches preview before suggesting; manual, hidden and explicit skills stay out',async t=>{
  isolate(t);
  await saveClassifier({order:['local'],features:{skills:'auto'}});
  let hook:any;
  const notices:string[] = [];
  register({on:(name:string,fn:unknown)=>{if(name==='before_agent_start')hook=fn;},registerCommand(){},
    getCommands:()=>['web-search','github','agent-browser'].map(name=>({name:'skill:'+name,source:'skill'}))} as any);
  const ctx={ui:{notify:(text:string)=>notices.push(text)}};
  const run = async (prompt:string,skills:any[]|undefined) => {
    const sections:Record<string,string> = {required:'keep'};
    await hook({messageType:'user',prompt,systemPromptOptions:{skills,sections}},ctx);
    assert.equal(sections.required,'keep');
    return sections.skill_suggestions;
  };
  const query = 'Найди в интернете дату релиза';
  const visible = [{name:'web-search'},{name:'github'}];
  assert.equal(await run(query,undefined),undefined);
  assert.equal(await run(query,[{name:'web-search',disableModelInvocation:true}]),undefined);
  assert.equal(await run('Open a website and click submit',visible),undefined);
  assert.equal(await run('use github for PR #9',visible),undefined);
  assert.equal(await run('/skill:github PR #9',visible),undefined);
  assert.equal(notices.length,0);
  assert.equal(await run(query,visible),undefined);
  assert.match(notices[0],/shadow.*skill:web-search/);
  assert.match(await run('Use gh to check PR #9',visible),/skill:github/);
  assert.equal(await run('Review a GitLab MR, not a PR',visible),undefined);
});

test('short technical terms, bounded local queries and valid choices only',()=>{
  const skills = [{name:'skill:api-review',description:'API MR review for VM resources'}];
  const candidates = shortlist(skills,'MR for API');
  assert.equal(candidates.length,1);
  assert.equal(candidates[0].strong,false);
  assert.equal(shortlist(skills,'MR MR').length,0);
  const request = localSkillRequest('x'.repeat(800),candidates,'choice');
  assert.deepEqual(request.state,{query:'x'.repeat(640)});
  const answer = (choice:string,confidence:number) => ({type:'choice' as const,choice,confidence,probabilities:{s0:1,none:0}});
  assert.deepEqual(skillDecision(answer('s0',0.8),candidates,0.8),{name:skills[0].name,uncertain:false});
  assert.deepEqual(skillDecision(answer('s0',0.5),candidates,0.8),{name:undefined,uncertain:true});
  assert.deepEqual(skillDecision(answer('s0',0.2),candidates,0.8),{name:undefined,uncertain:false});
  assert.equal(skillDecision(answer('none',1),candidates,0.8).name,undefined);
  assert.throws(()=>skillDecision(answer('s9',1),candidates,0.8));
  assert.throws(()=>skillDecision(answer('s0',NaN),candidates,0.8));
  assert.equal(new Set(skillCases.map(([q])=>q)).size,99);
  assert.equal(skillCases.filter(([,label])=>!label).length,30);
});

test('one exact classifier is shared across features; aliases never fall back or expand privacy consent',async t=>{
  isolate(t);
  const {features}=await import('../extensions/lib/classifier-config.ts');
  const {classifiers}=await import('../extensions/lib/classifier.ts');
  const jev={provider:'primary',id:'typesafe/jev-1.13'};
  const flash={provider:'cpu',id:'SupersonicLabs/Julia-2-Flash'};
  const registry=[{provider:'backup',id:'typesafe/jev-1.14'},jev,{provider:'cpu',id:'pplx-decider-flash-latest'}];
  const messages:string[]=[],calls:string[]=[];
  const commands:any={};
  register({on(){},registerCommand:(n:string,c:unknown)=>commands[n]=c} as any);
  const ctx:any={ui:{notify:(text:string)=>messages.push(text)},modelRegistry:{
    getModelsOfType:(_:string,p?:string)=>registry.filter(m=>!p || p===m.provider),
    getProviderAuthStatus:()=>({configured:true}),
    classify:async(m:typeof jev,_:unknown,opts:any)=>{calls.push(m.id);opts.onResponse({status:402});return {stopReason:'error'};},
  }};
  const run=(s:string)=>commands.classifier.handler(s,ctx);
  await saveClassifier({order:['primary'],privateFallback:['primary'],features:{
    output:{mode:'shadow',order:['local']},orchestrator:{mode:'auto',order:['local','backup']},
  }});
  await run('jev');
  const pinned=classifierConfig();
  assert.deepEqual(pinned?.order,['primary/typesafe/jev-1.13']);
  for(const name of features) assert.deepEqual(classifiers(ctx,name).map(t=>t.key),pinned?.order);
  await assert.rejects(classify(ctx,{state:{},questions:{}},AbortSignal.timeout(1000),'background'));
  assert.deepEqual(calls,[jev.id]);
  await run('feature output shadow backup');
  await run('flash');
  assert.match(messages.at(-1)!,/Julia-2 Flash.*unchanged/);
  assert.deepEqual(classifierConfig(),pinned);
  registry.push(flash);
  await run('flash');
  const id='cpu/SupersonicLabs/Julia-2-Flash';
  assert.deepEqual(classifierConfig()?.order,[id]);
  for(const name of ['sessions','memory','skills'] as const) {
    assert.equal(featureConfig(name).mode,'off');
    assert.deepEqual(classifiers(ctx,name),[]);
    await run(`feature ${name} shadow ${id}`);
  }
  for(const name of features) assert.deepEqual(classifiers(ctx,name).map(t=>t.key),[id]);
  registry.pop();
  for(const name of features) assert.deepEqual(classifiers(ctx,name),[]);
  await run('auto');
  assert.deepEqual(featureConfig('output').order,['local']);
});
