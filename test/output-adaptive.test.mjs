import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti, sdk } from './host.mjs';

const { default: headTail } = await jiti.import('../extensions/output/head-tail.ts');

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'pi-adaptive-'));
  const env = process.env;
  process.env = {...env, PI_CODING_AGENT_DIR:dir};
  t.after(async () => { process.env=env; await rm(dir,{recursive:true,force:true}); });
  const path = join(dir,'build.log');
  const configure = mode => writeFile(join(dir,'classifier.json'),JSON.stringify({order:['demo'],features:{output:mode}}));
  await configure('local');
  let hook;
  headTail({on(name,fn){if(name==='tool_result') hook=fn;}});
  const rows = Array.from({length:300},(_,i)=>'progress '+(i+1));
  async function render(extra={}) {
    await writeFile(path,rows.join('\n'));
    const event = {toolName:'bash',input:{command:'cat build.log'},content:[{type:'text',text:rows.slice(-10).join('\n')}],
      details:{fullOutputPath:path,truncation:{truncated:true,totalLines:rows.length,outputLines:10}},...extra};
    await hook(event);
    return event.content[0].text;
  }
  return {dir,path,configure,hook,rows,render};
}

test('real Pi spool: surface middle failures once, retaining the native tail, metadata and original', async t => {
  const {dir,path,hook} = await fixture(t);
  const rows = Array.from({length:5000},(_,i)=>'completed operation '+(i+1));
  rows[2]='warning: early';
  rows[799]='src/foo.ts:9:4: error TS2322: unexpected type';
  rows[1099]='Ошибка: неверный формат';
  rows[4998]='warning: late';
  const raw=rows.join('\n');
  await writeFile(path,raw);
  const input={command:'cat build.log'};
  const result=await sdk.createBashToolDefinition(dir).execute('log',input);
  const spool=result.details.fullOutputPath;
  assert.ok(spool);
  t.after(()=>rm(spool,{force:true}));
  const event={toolName:'bash',input,...result};
  const tail=event.content[0].text;
  const original=structuredClone(event.structuredContent);
  await hook(event);
  const text=event.content[0].text;
  assert.match(text,/\[selected middle diagnostics\]\n800: src\/foo.ts:9:4: error TS2322: unexpected type\n1100: Ошибка: неверный формат/);
  assert.equal(text.match(/warning: (?:early|late)/g).length,2);
  assert.ok(text.endsWith(tail));
  assert.ok(text.includes(spool));
  assert.deepEqual(event.structuredContent,original);
  assert.equal(await readFile(spool,'utf8'),raw);
  await hook(event);
  assert.equal(event.content[0].text,text);
});

test('bounded samples favor failures, remove ANSI, deduplicate and skip private or truncated lines',async t=>{
  const {rows,render}=await fixture(t);
  for(let i=80;i<160;i++) rows[i]='WARN noisy '+i;
  rows[160]='ERROR password=private-marker';
  rows[161]='panic: '+ '界'.repeat(200);
  rows[162]='error: hidden\u202emarker';
  rows[163]='\x1b[31m--- FAIL: TestOrder\x1b[0m';
  rows[164]='--- FAIL: TestOrder';
  rows[289]='fatal: last omitted line';
  const text=await render({isError:true});
  assert.match(text,/164: --- FAIL: TestOrder\n290: fatal: last omitted line/);
  assert.equal(text.match(/FAIL: TestOrder/g).length,1);
  assert.doesNotMatch(text,/private-marker|界|hidden|\x1b/);
  assert.equal(text.match(/^\d+: /gm).length,6);
  assert.ok(text.includes('WARN noisy 80'));
});

test('no additional diagnostics for quiet logs, sources, nested calls, disabled modes or incomplete records',async t=>{
  const {path,rows,render,configure,hook}=await fixture(t);
  rows[86]='ℹ fail 0';
  rows[87]='0 failed, 0 errors, 0 warnings';
  rows[88]='error: 0';
  assert.doesNotMatch(await render(),/middle diagnostics/);
  rows[120]='ERROR middle';
  assert.doesNotMatch(await render({input:{command:'cat src/app.ts'}}),/ERROR middle/);
  assert.equal(await render({parentToolCallId:'outer'}),rows.slice(-10).join('\n'));
  for(const mode of ['off','shadow']) {
    await configure(mode);
    assert.doesNotMatch(await render(),/ERROR middle/);
  }
  await configure('local');
  rows[110]='binary\0';
  assert.doesNotMatch(await render(),/ERROR middle/);
  rows[110]='x'.repeat(1024*1024);
  assert.doesNotMatch(await render(),/ERROR middle/);
  const event={toolName:'bash',content:[{type:'text',text:'tail'}],details:{fullOutputPath:path+'.link',truncation:{truncated:true,totalLines:300,outputLines:10}}};
  await hook(event);
  assert.equal(event.content[0].text,'tail');
  await symlink(path,event.details.fullOutputPath);
  await hook(event);
  assert.equal(event.content[0].text,'tail');
});
