import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti, sdk } from './host.mjs';

const filter = await jiti.import('../extensions/output/filter.ts');
const {outputEnabled, setOutputEnabled} = await jiti.import('../extensions/output/settings.ts');

test('job starts keep the handle, log and mode warning without changing nested calls or other actions', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-job-output-'));
  t.mock.property(process, 'env', {...process.env, PI_CODING_AGENT_DIR:dir});
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const {localSavings} = await jiti.import('../extensions/lib/local-savings.ts');
  const hooks = {};
  filter.default({on(name,fn){hooks[name]=fn;}, registerCommand(){}});
  const ctx = {sessionManager:{getSessionId:()=>dir}};
  const details = {name:'check', log:'/tmp/тест.log', command:'echo private', pid:42, ownerPid:12};
  const warning = '\nNon-interactive mode warning.\n';
  const raw = JSON.stringify(details,null,2) + '\n' + warning;
  const event = {toolName:'background_job',input:{action:'start'},details,content:[{type:'text',text:raw}]};
  const run = patch => hooks.tool_result({...event,...patch},ctx);
  const text = JSON.stringify({name:details.name,log:details.log}) + '\n' + warning;
  assert.deepEqual(await run(),{content:[{type:'text',text}]});
  for (const patch of [{isError:true},{parentToolCallId:'outer'},{structuredContent:details},{details:null},
    {input:{action:'status'}},{input:{action:'stop'}},{content:[{type:'text',text:'custom result'}]}]) {
    assert.equal(await run(patch),undefined);
  }
  setOutputEnabled(false);
  assert.equal(await run(),undefined);
  assert.deepEqual(localSavings(dir),[{category:'Background jobs',count:1,bytes:Buffer.byteLength(raw)-Buffer.byteLength(text)}]);
});

test('output toggles local filtering immediately and leaves unsupported or mixed plans raw', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-filter-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir, {recursive:true, force:true});
  });
  const hooks = {}, commands = {}, notes = [], viewed = [];
  filter.default({on(name,fn){hooks[name]=fn;}, registerCommand(name,cmd){commands[name]=cmd;}});
  assert.deepEqual(Object.keys(commands), ['output']);
  const {handler:command, getArgumentCompletions:complete} = commands.output;
  assert.deepEqual(complete('').map(item => item.value), ['on','off','status','show']);
  assert.deepEqual(complete('sh').map(item => item.value), ['show']);
  assert.equal(complete('show '),null);
  const ctx = {ui:{notify:msg => notes.push(msg),editor:(_,text) => viewed.push(text)},sessionManager:{getSessionId:()=>dir}};
  const hook = hooks.tool_result;
  assert.equal(outputEnabled(),true);
  await command('off',ctx);
  const input = {command:`for i in {1..100}; do echo 'PRIVATE duplicate'; done; echo 'warning: keep'; for i in {1..100}; do echo "Progress: $i%"; done; echo done`};
  const result = await sdk.createBashToolDefinition(dir).execute('test', input);
  const event = {toolName:'bash',input,...result};
  await command('',ctx);
  assert.match(notes.at(-1), /Output filter: off/);
  await command('status',ctx);
  assert.equal(notes.at(-1), notes.at(-2));
  for (const invalid of ['on extra', 'status extra', 'unknown', 'local', 'shadow', 'auto']) {
    await command(invalid,ctx);
    assert.match(notes.at(-1), /Use \/output /);
    assert.equal(outputEnabled(), false);
  }
  assert.equal(await hook(event,ctx),undefined);
  await command('on',ctx);
  assert.equal(outputEnabled(),true);
  for (const extra of [{isError:true},{parentToolCallId:'nested'},{structuredContent:{...result.structuredContent,exit_code:1}},{structuredContent:{...result.structuredContent,truncated:true}}]) {
    assert.equal(await hook({...event,...extra},ctx),undefined);
  }
  const filtered = await hook(event,ctx);
  const output = filtered.content[0].text;
  assert.equal(filtered.structuredContent.output,output);
  const id = output.match(/\/output show ([\w-]+)/)[1];
  assert.equal(output, 'PRIVATE duplicate\n[98 identical lines omitted]\nPRIVATE duplicate\nwarning: keep\nProgress: 1%\n[98 progress updates omitted]\nProgress: 100%\ndone\n\n[Original: /output show '+id+' (last 12, 30 min)]');
  const run = (command,text) => hook({...event,input:{command},content:[{type:'text',text}],structuredContent:{...event.structuredContent,output:text}},ctx);
  const build = rows(i => 'Compiling private-'+i+' v1.2.3')+'\nwarning: keep\nArtifact ID: X';
  assert.match((await run('make build',build)).content[0].text,/58 build steps omitted[\s\S]*warning: keep\nArtifact ID: X/);
  const passing = rows(i => '✔ test '+i+' (21ms)');
  assert.equal(await run('node --test',passing),undefined);
  const successful = passing+'\nℹ tests 60\nℹ suites 0\nℹ pass 60\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 110';
  assert.match((await run('node --test',successful)).content[0].text,/58 passing tests omitted/);
  assert.equal(await run('node --test',result.content[0].text+passing),undefined);
  assert.equal(await run('cargo test',build+'\n'+rows(i => 'test private_'+i+' ... ok')),undefined);
  assert.equal(await run('git status',rows(i => '\tmodified:   private/entry'+i+'.go')),undefined);
  assert.equal(await run('cat file.yaml',rows(i => 'unique line number '+i)),undefined);
  assert.equal(await run('make build # raw',build),undefined);
  await command('off',ctx);
  assert.equal(await hook(event,ctx),undefined);
  await command('show '+id,ctx);
  assert.deepEqual(viewed,[result.content[0].text]);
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
    const {output} = plan.render();
    assert.ok(output.startsWith(example(0)) && output.endsWith(`${example(59)}\nSUMMARY: 120\n`));
    assert.ok(output.includes(protectedText));
    assert.equal(candidate(text,'cat log'),undefined);
    assert.equal(candidate(text,command+' | cat'),undefined);
  });
}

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

test('grep groups paths immediately when enabled; every match can be reconstructed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-group-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir, {recursive:true, force:true});
  });
  const hooks={}, notes=[];
  let status;
  filter.default({on(name,fn){hooks[name]=fn;}, registerCommand(_,cmd){status=cmd.handler;}});
  const ctx = {sessionManager:{getSessionId:()=> 'grep-fixture'},ui:{notify(text){notes.push(text);}}};
  const text = rows(i => `extensions/feature-${i<25?'A':'B'}/private.ts:${i+1}:   код: ${i}  `);
  const event={toolName:'grep',input:{pattern:'код'},content:[{type:'text',text}]};
  const send = patch => hooks.tool_result({...event,...patch},ctx);
  setOutputEnabled(true);
  const compact = (await send()).content[0].text;
  await status('status',ctx);
  assert.match(notes.at(-1),/grep ×1:/);
  assert.doesNotMatch(notes.at(-1),/private|код/);
  ctx.sessionManager.getBranch = () => [{type:'message', message:{role:'assistant',usage:{input:10,output:7,cacheRead:90}}}];
  await status('status',ctx);
  assert.match(notes.at(-1), /cache hit unknown · cost unknown/);
  ctx.sessionManager.getBranch = () => [{type:'message',message:{role:'assistant',usage:{input:10,output:7,cacheRead:90,cacheWrite:0,cost:{total:0.01}}}}];
  await status('status',ctx);
  assert.match(notes.at(-1), /cache hit 90.0% · cost USD 0.010000/);
  for (const patch of [{isError:true},{parentToolCallId:'script'},{details:{linesTruncated:true}},
    {structuredContent:{}},{input:{context:1}},{input:{limit:20}},{content:[{type:'text',text:text+'\nunknown'}]}]) {
    assert.equal(await send(patch),undefined);
  }
  let path;
  const restored = compact.split('\n').flatMap(line => {
    if (line.startsWith('File: ')) {path=line.slice(6);return [];}
    return [path+':'+line];
  }).join('\n');
  assert.equal(restored,text);
  assert.equal(event.content[0].text,text);
  setOutputEnabled(false);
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
    const result=candidate(text,command).render();
    assert.match(result.output,/FAIL src\/problem.test.ts/);
    assert.equal(candidate(text,'cat results'),undefined);
    assert.equal(candidate(text,command+' | cat'),undefined);
  }
});
