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
  assert.deepEqual(complete('').map(item => item.value), ['auto','on','off','shadow','status','show']);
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
  assert.match(notes.at(-1),/would omit/);
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE|warning: keep|echo/);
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
  for (probability of [0.2,NaN,null]) assert.equal(await hook(event,ctx),undefined);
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
