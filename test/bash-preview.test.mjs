import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti, sdk } from './host.mjs';

const { sourceDump, sourcePreview } = await jiti.import('../extensions/output/bash-preview.ts');
const { default: headTail } = await jiti.import('../extensions/output/head-tail.ts');
const { default: filter } = await jiti.import('../extensions/output/filter.ts');
const { originalStore } = await jiti.import('../extensions/output/originals.ts');
const code = n => Array.from({length:n}, (_,i) => `const example_${i} = ${i};`).join('\n');

test('source previews only apply to plain source dumps with bounded ends', () => {
  for (const command of ['cat a.go', "rg -n -w 'QuotaRemaining' .; cat go.mod; cat quota.go; ls -a", 'cat -- ./lib/a.ts']) {
    assert.ok(sourceDump(command), command);
  }
  for (const command of ['cat build.log','cat a.go | sort','cat a.go; go test','cat docs/a.go','cat a.go; git diff',
    'cat skills/demo/a.ts','cat a.go; cat x.patch','cat a.go > a.txt', 'cat a.go && bash deploy.sh',undefined]) {
    assert.equal(sourceDump(command),false,command);
  }
  for (const text of [code(10), 'x'.repeat(20000), code(900)+'\0', 'a'.repeat(9000)+'\n'+code(900)]) {
    assert.equal(sourcePreview(text),undefined);
  }
});

test('real Pi Bash: source previews preserve recovery and never affect nested or failed calls', async t => {
  const dir = await mkdtemp(join(tmpdir(),'pi-bash-preview-'));
  const env = process.env;
  process.env = {...env, PI_CODING_AGENT_DIR:dir};
  t.after(async () => {process.env=env; await rm(dir,{recursive:true,force:true});});
  const configure = mode => writeFile(join(dir,'classifier.json'),JSON.stringify({order:['demo'],features:{output:mode}}));
  await configure('auto');
  const store = originalStore();
  t.after(() => store.clear());
  const hooks = [];
  const pi = {registerCommand(){},on(name,fn){if (name==='tool_result') hooks.push(fn);}};
  headTail(pi);
  filter(pi,store);
  const ctx = {sessionManager:{getSessionId:()=> 's'},ui:{notify(){}}};
  const input = {command:'cat sample.go'};
  const run = async n => {
    await writeFile(join(dir,'sample.go'),code(n));
    const result = await sdk.createBashToolDefinition(dir).execute('source',input);
    return {toolName:'bash',toolCallId:'source',input,...result};
  };
  const raw = Array.from({length:100},(_,i) => 'src/transport.go:'+(i+1)+':\tRoundTrip()').join('\n')+'\n';
  const search = {toolName:'bash',toolCallId:'matches',input:{command:'rg -n RoundTrip .'},
    content:[{type:'text',text:raw}],structuredContent:{output:raw,exit_code:0,truncated:false}};
  const grouped = await hooks[1](search,ctx);
  assert.match(grouped.structuredContent.output,/^File: src\/transport.go\n1:\tRoundTrip/);
  assert.equal(grouped.content[0].text,grouped.structuredContent.output);
  const original = grouped.content[0].text.match(/\/output show ([\w-]+)/)[1];
  assert.equal(store.get(original,'s').text,raw);
  for (const change of [{parentToolCallId:'nested'},{isError:true},{structuredContent:{...search.structuredContent,truncated:true}}]) {
    assert.equal(await hooks[1]({...search,...change},ctx),undefined);
  }
  const small = await run(900);
  const page = await hooks[1](small,ctx);
  const text = page.content[0].text;
  assert.equal(page.structuredContent.output,text);
  assert.match(text,/780 lines omitted/);
  assert.doesNotMatch(text,/example_500 /);
  const id = text.match(/\/output show ([\w-]+)/)[1];
  assert.equal(store.get(id,'s').text,code(900));
  const large = await run(4000);
  const path = large.details.fullOutputPath;
  assert.ok(path);
  t.after(() => rm(path,{force:true}));
  for (const event of [small,large]) {
    const nested = structuredClone({...event,parentToolCallId:'parent'});
    for (const hook of hooks) assert.equal(await hook(nested,ctx),undefined);
    assert.deepEqual(nested.content,event.content);
    const failed = structuredClone({...event,isError:true});
    for (const hook of hooks) assert.equal(await hook(failed,ctx),undefined);
    assert.doesNotMatch(failed.content[0].text,/Source preview/);
  }
  const copy = structuredClone(large);
  await hooks[0](copy,ctx);
  assert.match(copy.content[0].text,/example_0 .*middle omitted.*example_3999 /s);
  assert.ok(copy.content[0].text.endsWith(`[Full output: ${path}]`));
  assert.ok(copy.content[0].text.length < 5000);
  const { localSavings } = await jiti.import('../extensions/lib/local-savings.ts');
  const delta = (a,b) => Buffer.byteLength(a)-Buffer.byteLength(b);
  const expected = [
    {category:'Bash source', count:2, bytes:delta(code(900),text)+delta(large.content[0].text,copy.content[0].text)},
    {category:'Search', count:1, bytes:delta(raw,grouped.content[0].text)},
  ];
  assert.deepEqual(localSavings('s'),expected);
  assert.deepEqual(localSavings('unrelated'),[]);
  for (const mode of ['off','shadow']) {
    await configure(mode);
    assert.equal(await hooks[1](search,ctx),undefined);
    assert.equal(await hooks[1](small,ctx),undefined);
    const whole = structuredClone(large);
    await hooks[0](whole,ctx);
    assert.ok(whole.content[0].text.endsWith(large.content[0].text));
    assert.deepEqual(localSavings('s'),expected);
  }
});
