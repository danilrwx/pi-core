import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti, sdk } from './host.mjs';

const filter = await jiti.import('../extensions/output/filter.ts');
const settings = await jiti.import('../extensions/lib/classifier-config.ts');

test('bash filter: shadow before activation, counts only, fail open', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-filter-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir, {recursive:true, force:true});
  });
  assert.equal(settings.configPath(), join(dir,'classifier.json'));
  writeFileSync(settings.configPath(), JSON.stringify({order:['demo'],features:{output:'off'}}), {flag:'wx'});
  let hook, command, probability = 0.96;
  const requests = [], notes = [];
  const commands = {};
  filter.default({on(name, fn) { hook = fn; }, registerCommand(name, cmd) { commands[name] = cmd; }});
  assert.deepEqual(Object.keys(commands), ['output']);
  command = commands.output.handler;
  const complete = commands.output.getArgumentCompletions;
  assert.deepEqual(complete('').map(item => item.value), ['local','auto','on','off','shadow','status','show','sift']);
  assert.deepEqual(complete('sh').map(item => item.value), ['shadow','show']);
  assert.equal(complete('show '), null);
  const ctx = {ui:{notify: msg => notes.push(msg)}, modelRegistry:{
    getModelsOfType: () => [{provider:'demo',id:'jev-test'}], getProviderAuthStatus: () => ({configured:true}),
    async classify(model, body) {
      requests.push(body);
      if (probability === null) throw new Error('offline');
      return {stopReason:'stop',answers:Object.fromEntries(Object.keys(body.questions).map(k => [k,{type:'bool',probability}]))};
    },
  }};
  const input = {command:`for i in {1..100}; do echo 'PRIVATE duplicate'; done; echo 'warning: keep'; for i in {1..100}; do echo "Progress: $i%"; done; echo done`};
  const result = await sdk.createBashToolDefinition(dir).execute('test', input);
  const event = {toolName:'bash',input,...result};
  await command('',ctx);
  assert.match(notes.at(-1), /Output filter: off/);
  await command('status',ctx);
  assert.equal(notes.at(-1), notes.at(-2));
  for (const invalid of ['on extra', 'status extra', 'unknown']) {
    await command(invalid,ctx);
    assert.match(notes.at(-1), /Use \/output /);
    assert.equal(settings.featureConfig('output').mode, 'off');
  }
  await command('auto',ctx);
  assert.equal(settings.featureConfig('output').mode, 'auto');
  await command('off',ctx);
  await command('on',ctx);
  assert.match(notes.at(-1),/\/output shadow/);
  assert.equal(await hook(event,ctx),undefined);
  await command('shadow',ctx);
  for (const extra of [{isError:true},{parentToolCallId:'nested'},{structuredContent:{...result.structuredContent,exit_code:1}},{structuredContent:{...result.structuredContent,truncated:true}}]) {
    assert.equal(await hook({...event,...extra},ctx),undefined);
  }
  assert.equal(requests.length,0);
  assert.equal(await hook(event,ctx),undefined);
  assert.match(notes.at(-1),/^local: would omit/);
  assert.equal(requests.length,0);
  await command('on',ctx);
  assert.equal(settings.featureConfig('output').mode,'shadow', 'local preview is not a Jev sample');
  const log = `${result.content[0].text}\n${rows(i => `✔ PRIVATE test ${i} (21ms)`)}`;
  const review = () => hook({...event, input:{command:'node --test'}, content:[{type:'text',text:log}],
    structuredContent:{...event.structuredContent,output:log}},ctx);
  assert.equal(await review(),undefined);
  assert.match(notes.at(-1),/^demo\/jev-test: would omit/);
  assert.equal(requests.length,1);
  assert.deepEqual(Object.keys(requests[0].questions),['duplicates','progress','tests']);
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE|warning: keep|node --test/);
  assert.equal(requests[0].state.progress,98);
  const saved = settings.classifierConfig();
  await settings.saveClassifier({...saved, order:['other']});
  await command('on',ctx);
  assert.equal(settings.featureConfig('output').mode,'shadow');
  await settings.saveClassifier(saved);
  await command('on',ctx);
  const out = await hook(event,ctx);
  assert.equal(out.content[0].text,out.structuredContent.output);
  assert.match(out.content[0].text,/98 identical lines omitted[\s\S]*warning: keep[\s\S]*98 progress updates omitted[\s\S]*done/);
  assert.equal(out.structuredContent.exit_code,0);
  assert.equal(requests.length,1);
  assert.match((await review()).content[0].text,/98 identical lines omitted[\s\S]*98 progress updates omitted[\s\S]*58 passing tests omitted/);
  for (probability of [0.2,NaN,null]) assert.equal(await review(),undefined);
  assert.equal(requests.length,5);
  const build = rows(i => 'Compiling private-'+i+' v1.2.3')+'\nwarning: keep\nArtifact ID: X';
  const built = await hook({...event,input:{command:'make build'},content:[{type:'text',text:build}],
    structuredContent:{...event.structuredContent,output:build}},ctx);
  assert.match(built.content[0].text,/58 build steps omitted[\s\S]*warning: keep\nArtifact ID: X/);
  assert.equal(requests.length,5);
  const mixed = [rows(i => `   Compiling private-${i} v1.0.0`), rows(i => `test private_${i} ... ok`)].join('\n');
  const run = () => hook({...event, input:{command:'cargo test'}, content:[{type:'text',text:mixed}],
    structuredContent:{...event.structuredContent,output:mixed}},ctx);
  const answers = {tests:{type:'bool',probability:0.99},build:{type:'bool',probability:0.1}};
  ctx.modelRegistry.classify = async (_, body) => {
    requests.push(body);
    return {stopReason:'stop',answers};
  };
  const filtered = await run();
  assert.match(filtered.content[0].text,/Compiling private-30/);
  assert.doesNotMatch(filtered.content[0].text,/test private_30/);
  assert.deepEqual(Object.keys(requests.at(-1).questions),['build','tests']);
  assert.doesNotMatch(JSON.stringify(requests.at(-1)),/private|cargo test/);
  delete answers.build;
  assert.equal(await run(),undefined);
  await command('off',ctx);
  const count = requests.length;
  assert.equal(await hook(event,ctx),undefined);
  assert.equal(requests.length,count);
});

const { candidate } = await jiti.import('../extensions/output/compact.ts');
const rows = fn => Array.from({length: 60}, (_, i) => fn(i)).join('\n');
for (const [command, kind, example] of [
  ['go test ./...', 'tests', i => `ok  private.example/pkg${i}  0.001s`],
  ['node --test test/*.test.ts', 'tests', i => `✔ private test number ${i} (1.25ms)`],
  ['cargo build', 'build', i => `   Compiling private-${i} v1.2.3`],
  ['cmake --build build', 'build', i => `[ ${i}%] Building CXX object private/${i}.o`],
  ['go mod download', 'dependencies', i => `go: downloading private.example/pkg${i} v1.2.3`],
  ['npm ci', 'dependencies', i => `npm http fetch GET 200 https://private.example/${i} 60ms (cache hit)`],
  ['npm install', 'diagnostics', i => `npm timing private:${i} Completed in 10ms`],
]) {
  test(`${command}: limit grouping to known status lines and preserve diagnostics`, () => {
    const protectedText = 'WARN deprecated package\nnot ok 7 - check\n# skipped 1\nunknown diagnostic\n';
    const text = `${rows(example)}\n${protectedText}${rows(example)}\nSUMMARY: 120\n`;
    const plan = candidate(text,command);
    assert.deepEqual(plan.kindsPresent,[kind]);
    assert.doesNotMatch(JSON.stringify([plan.questions,plan.state]),/private/);
    assert.equal(plan.render(new Set()),undefined);
    const {output} = plan.render(new Set([kind]));
    assert.ok(output.startsWith(example(0)) && output.endsWith(`${example(59)}\nSUMMARY: 120\n`));
    assert.ok(output.includes(protectedText));
    assert.equal(plan.state[kind],116);
    assert.equal(candidate(text,'cat log'),undefined);
    assert.equal(candidate(text,command+' | cat'),undefined);
  });
}

test('Jev receives only counts and fixed questions for single and mixed categories', () => {
  const plan = candidate(rows(i => `✔ private test ${i} (21ms)`),'node --test');
  const request = plan.request();
  assert.deepEqual(request.state,{lines:60,eligible:58});
  assert.deepEqual(Object.keys(request.questions),['tests']);
  const mixed = candidate(rows(i => `   Compiling private-${i} v1.0.0`)+'\n'+rows(i => `test private_${i} ... ok`),'cargo test');
  assert.deepEqual(mixed.request(),{state:mixed.state,questions:mixed.questions});
  assert.ok(Object.values(mixed.request().state).every(Number.isSafeInteger));
  assert.doesNotMatch(JSON.stringify([request, mixed.request()]),/private|cargo test/);
});

test('output status separates UTF-8 bytes from shadow repeats; new turns and separate sessions do not share hashes', async () => {
  const {outputMeter} = await jiti.import('../extensions/output/meter.ts');
  const meter = outputMeter();
  const text = 'я'.repeat(1000);
  const event = {toolName:'read',input:{path:'private.ts'},structuredContent:text,content:[{type:'text',text}]};
  const before = structuredClone(event);
  meter.record('alpha',event);
  meter.record('beta',event);
  meter.reset();
  meter.record('alpha',event);
  for (const patch of [{isError:true},{input:{...event.input,offset:1}},{input:{...event.input,limit:10}},
    {details:{truncated:true}},{structuredContent:{raw:text}},{input:{path:'SKILL.md'}},{parentToolCallId:'a'}]) {
    for (let n=0;n<2;n++) meter.record('alpha',{...event,...patch});
  }
  assert.doesNotMatch(meter.report('alpha'),/repeat|private|я/);
  meter.record('alpha',event);
  assert.match(meter.report('alpha'),/repeat \(shadow\) 2000/);
  assert.deepEqual(event,before);
  assert.match(meter.report('beta'),/read ×1: 2000 → 2000$/);
  assert.equal(meter.report('unknown'),'');
});

test('grep groups paths only after preview and opt-in; every match can be reconstructed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-group-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir, {recursive:true, force:true});
  });
  const config = mode => writeFileSync(settings.configPath(), JSON.stringify({order:['demo'],features:{output:mode}}));
  const hooks={}, notes=[];
  let status;
  filter.default({on(name,fn){hooks[name]=fn;}, registerCommand(_,cmd){status=cmd.handler;}});
  const ctx = {sessionManager:{getSessionId:()=> 'grep-fixture'},ui:{notify(text){notes.push(text);}}};
  const text = rows(i => `extensions/feature-${i<25?'A':'B'}/private.ts:${i+1}:   код: ${i}  `);
  const event={toolName:'grep',input:{pattern:'код'},content:[{type:'text',text}]};
  const send = patch => hooks.tool_result({...event,...patch},ctx);
  config('auto');
  assert.equal(await send(),undefined);
  assert.equal(await send(),undefined);
  await status('status',ctx);
  assert.match(notes.at(-1),/grep preview/);
  assert.doesNotMatch(notes.at(-1),/private|код/);
  ctx.sessionManager.getBranch = () => [{type:'message', message:{role:'assistant',usage:{input:10,output:7,cacheRead:90}}}];
  await status('status',ctx);
  assert.match(notes.at(-1), /cache hit unknown · cost unknown/);
  ctx.sessionManager.getBranch = () => [{type:'message',message:{role:'assistant',usage:{input:10,output:7,cacheRead:90,cacheWrite:0,cost:{total:0.01}}}}];
  await status('status',ctx);
  assert.match(notes.at(-1), /cache hit 90.0% · cost USD 0.010000/);
  config('on');
  for (const patch of [{isError:true},{parentToolCallId:'script'},{details:{linesTruncated:true}},
    {structuredContent:{}},{input:{context:1}},{input:{limit:20}},{content:[{type:'text',text:text+'\nunknown'}]}]) {
    assert.equal(await send(patch),undefined);
  }
  const compact = (await send()).content[0].text;
  let path;
  const restored = compact.split('\n').flatMap(line => {
    if (line.startsWith('File: ')) {path=line.slice(6);return [];}
    return [path+':'+line];
  }).join('\n');
  assert.equal(restored,text);
  assert.equal(event.content[0].text,text);
  config('off');
  assert.equal(await send(),undefined);
});

test('range overlap is shadow only and requires matching session, turn, line, path and text', async () => {
  const {outputMeter} = await jiti.import('../extensions/output/meter.ts');
  const meter = outputMeter();
  const read = (offset,text,path='src.ts',session='a') => meter.record(session, {toolName:'read',input:{path,offset,limit:2},content:[{type:'text',text}]});
  read(2,'first\nкод\n\n[10 more lines in file. Use offset=4 to continue.]');
  read(3,'код\nlast','src.ts','b');
  read(3,'код\nlast','other.ts');
  read(4,'код\nlast');
  read(3,'changed');
  assert.doesNotMatch(meter.report('a'), /line overlap/);
  const row = read(3,'код');
  assert.equal(row.overlap,6);
  assert.equal(row.raw,row.sent);
  meter.reset();
  read(3,'код');
  assert.match(meter.report('a'), /line overlap \(shadow\) 6$/);
  assert.match(meter.report('a'), /reduced 0 \(0.0%\)/);
  assert.doesNotMatch(meter.report('a'), /src.ts|код/);
});

test('Unicode grep paths use UTF-8 byte deltas; estimates and restores are counted separately', async () => {
  const {outputMeter,groupMatches,reduction} = await jiti.import('../extensions/output/meter.ts');
  const meter = outputMeter();
  const text = rows(i => `частный путь/длинное имя.ts:${i+1}: найдено`);
  const event = {toolName:'grep',input:{},content:[{type:'text',text}]};
  const grouped = groupMatches(event);
  assert.ok(grouped.startsWith('File: частный путь/длинное имя.ts'));
  reduction(meter.record('s',event),text,grouped);
  for (const isError of [false,true]) meter.record('s',{toolName:'output_read',isError,content:[{type:'text',text:'page'}]});
  const report = meter.report('s');
  assert.ok(report.includes(`Total: ${Buffer.byteLength(text)+8} → ${Buffer.byteLength(grouped)+8}`));
  assert.ok(report.includes(`${Math.ceil((text.length+8)/4)} → ${Math.ceil((grouped.length+8)/4)}`));
  assert.match(report,/Original pages: 1/);
});

test('only successful Jest and Vitest suite rows are grouped, never failures or arbitrary scripts', () => {
  for (const [command,example] of [['npx jest',i=>`PASS src/components/widget-${i}.test.ts`],['vitest run',i=>` ✓ src/components/widget-${i}.spec.ts (5 tests) ${i+1}ms`]]) {
    const text=rows(i=>i===30?'FAIL src/problem.test.ts':example(i));
    const result=candidate(text,command).render(new Set(['tests']));
    assert.match(result.output,/FAIL src\/problem.test.ts/);
    assert.equal(candidate(text,'cat results'),undefined);
    assert.equal(candidate(text,command+' | cat'),undefined);
  }
});
