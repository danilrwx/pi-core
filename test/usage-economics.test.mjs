import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';

const { contextEconomics, collectUsage, summarize } = await jiti.import('../extensions/usage/data.ts');
const { renderUsage, showUsage } = await jiti.import('../extensions/usage/view.ts');
const theme = { fg: (_, text) => text, bold: text => text };
const usage = { input: 123, output: 9, cacheRead: 800, cacheWrite: 5,
  cost: { input: .25, output: .125, cacheRead: .0625, cacheWrite: .0625, total: .75, totalFromProvider: true } };
const assistant = (stopReason = 'stop', content = []) => ({ type: 'message', message: { role: 'assistant', stopReason, content, usage } });
const compact = { type: 'compaction', usage };
const call = (id, command) => ({ type: 'toolCall', id, name: 'bash', arguments: { command } });
const tool = (toolName, toolCallId, text) => ({ type: 'message', message: { role: 'toolResult', toolName, toolCallId,
  content: [{ type: 'text', text }, { type: 'image', data: 'not counted' }], details: { text: 'not counted' } } });

test('SDK split is independent of billed totals; compaction subsets skip failures and never double count a request', () => {
  const data = contextEconomics([assistant(),compact,compact,assistant('aborted'),assistant('error'),
    {type:'branch_summary',usage}, {type:'usage',usage}, assistant('toolUse'),assistant(),compact,assistant('stop'),compact]);
  assert.equal(data.records,12);
  assert.deepEqual(Object.values(data.split).map(s => s.cost),[3,.75,1.5,.75]);
  assert.deepEqual(data.compactions,{count:4,cost:3,unknownCosts:0});
  assert.deepEqual(data.following,{count:2,cost:1.5,unknownCosts:0,input:246,missingInput:0});
});

test('missing and unpriced fields stay unknown; a later priced request does not replace the first success', () => {
  const economics = contextEconomics([{type:'compaction'}, {type:'message', message:{role:'assistant',stopReason:'stop',
    usage:{cacheRead:9,cost:{cacheRead:0,total:0}}}}, assistant()]);
  const text = renderUsage({current:summarize([]),economics},100,theme).join('\n');
  assert.match(text,/cache read \$0\.0625 \+ \?/);
  assert.match(text,/compactions ×1: unknown/);
  assert.match(text,/×1: unknown · uncached input unknown tokens/);
  assert.doesNotMatch(text,/undefined|NaN/);
  assert.equal(economics.following.count,1);
});

test('top five families count UTF-8 text only, associate out-of-order results and never expose names, commands or content', () => {
  const rows = [assistant('toolUse',[call('a','rg private'),call('b','kubectl get secret'),call('c','glab mr view 123'),call('d','private-tool')]),
    tool('bash','b','ж'.repeat(10)),tool('bash','c','x'.repeat(18)),tool('bash','a','private text'),tool('bash','d','x'),
    tool('codemode','e','🙂'.repeat(4)),tool('private-tool','f','x'.repeat(10)),tool('read','g','xx'),tool('grep','h','x')];
  const economics = contextEconomics(rows);
  assert.deepEqual(economics.tools.map(t=>[t.family,t.bytes]),[['kubectl',20],['glab',18],['codemode',16],['rg',12],['other',10]]);
  assert.doesNotMatch(JSON.stringify(economics),/private|secret|mr view|not counted/);
});

test('session print and TUI show only active-branch economics, even when sibling usage exists on disk', async t => {
  const dir = mkdtempSync(join(tmpdir(),'usage-economics-'));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir,{recursive:true,force:true});
  });
  const file = join(dir,'fixture.jsonl');
  writeFileSync(file, [{type:'session',id:'fixture'}, {...compact,id:'sibling'}].map(e=>JSON.stringify(e)).join('\n'));
  let branch = [], text;
  const ctx = {hasUI:false, modelRegistry:{find(){}}, getContextUsage:()=>undefined,
    sessionManager:{getSessionFile:()=>file,getSessionId:()=>'fixture',getBranch:()=>branch},
    ui:{custom(factory){ text=factory({terminal:{rows:80}},theme,{},()=>{}).render(100).join('\n'); }}};
  const empty = await collectUsage(ctx);
  assert.equal(empty.current.messages,0);
  assert.equal(empty.all.messages,1);
  branch = [{...compact,id:'compact'},{...assistant('toolUse',[call('id','rg private')]),id:'assistant'},tool('bash','id','hidden')];
  const data = await collectUsage(ctx);
  assert.equal(data.current.cost,1.5);
  assert.doesNotMatch(renderUsage(data,100,theme,'all').join('\n'),/Context economics/);
  for (const hasUI of [false,true]) {
    text = '';
    await showUsage({sendMessage(message){text=message.content;}},{...ctx,hasUI},'session',()=> '');
    assert.match(text,/Context economics · active branch/);
    assert.match(text,/cache read \$0\.125 · fresh input \$0\.500/);
    assert.match(text,/output \$0\.250 · cache write \$0\.125/);
    assert.match(text,/Subsets, not extra charges · compactions ×1: \$0\.750/);
    assert.match(text,/uncached input 123 tokens/);
    assert.match(text,/rg 6 B/);
    assert.doesNotMatch(text,/private|hidden/);
  }
});

test('output groups count each assistant once and never add reasoning to output', () => {
  const a = assistant('toolUse',[call('a','rg x'),call('b','rg y')]);
  a.message.usage = {...usage,reasoning:4};
  const zero = assistant();
  zero.message.usage = {...usage,reasoning:0};
  const missing = assistant();
  delete missing.message.usage;
  const economics = contextEconomics([a,compact,assistant('error'),assistant('aborted'),zero,missing]);
  const text = renderUsage({current:summarize([]),economics},120,theme).join('\n');
  assert.match(text,/with tool calls ×1: 9 tokens · includes reasoning 4/);
  assert.match(text,/without tool calls ×2: 9 \+ \? tokens · includes reasoning 0 \+ \?/);
  assert.match(renderUsage({current:summarize([]),economics:contextEconomics([assistant()])},120,theme).join('\n'),/includes reasoning unknown/);
});
