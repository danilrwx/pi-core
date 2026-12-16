import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ClassifierContext } from '@earendil-works/pi-ai';
import { CURRENT_SESSION_VERSION, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { configPath, featureConfig } from '../extensions/lib/classifier-config.ts';
import { classifierStats } from '../extensions/lib/classifier-stats.ts';
import register from '../extensions/sessions/query.ts';
import { retrievalPlan } from '../extensions/sessions/retrieval.ts';

const question = 'Which database migration strategy?\nAuthorization: Bearer QUERY_SECRET';
const history = [
  'First unrelated discussion ' + 'other material '.repeat(58),
  'The database migration strategy was initially unsettled.',
  'Prior discussion continues here.',
  'Explanation ' + 'waiting for review '.repeat(45),
  'Preceding evidence: rollback rehearsed.',
  'Database migration approved for Friday. Contact dev@example.org /root/private.txt\nPASSWORD=VERY_PRIVATE',
  'Following evidence: signed by the lead.',
  'Final unrelated discussion ' + 'filler '.repeat(140),
];

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'session-query-'));
  const old = process.env.PI_CODING_AGENT_DIR;
  const oldHome = process.env.HOME;
  process.env.HOME = dir;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = old;
    rmSync(dir, {recursive:true, force:true});
  });
  assert.equal(configPath(), join(dir, 'classifier.json'));
  const configure = (sessions: unknown) => writeFileSync(configPath(), JSON.stringify({ order: ['demo'], features: { sessions } }));
  configure({ mode: 'on', order: ['demo'], threshold: 0.8 });
  const parent = join(dir, 'parent.jsonl');
  const timestamp = new Date().toISOString();
  const entries = history.map((content, i) => ({
    type: 'message', id: `m${i}`, parentId: i ? `m${i-1}` : null, timestamp,
    message: { role: 'user', content, timestamp: Date.now() },
  }));
  entries.splice(3, 0, { ...entries[2], id:'orphan', message: { ...entries[2].message, content:'OTHER_BRANCH database migration strategy' } });
  writeFileSync(parent, [{type:'session', id:'parent', version:CURRENT_SESSION_VERSION, timestamp, cwd:dir}, ...entries].map(e => JSON.stringify(e)).join('\n'));
  const requests: ClassifierContext[] = [];
  const prompts: string[] = [];
  const notices: string[] = [];
  const replies: (string | Error)[] = [];
  const controller = new AbortController();
  const registry = {
    getModelsOfType: () => [{provider:'demo', id:'jev-test'}],
    getProviderAuthStatus: () => ({configured:true}),
    getApiKeyAndHeaders: async () => ({ok:true}),
    classify: async (_model: unknown, request: ClassifierContext) => {
      requests.push(request);
      return {stopReason:'stop', answers:{c0:{type:'bool',probability:0.1}, c1:{type:'bool',probability:0.96}}};
    },
    complete: async (_model: unknown, input: {messages:{content:{text:string}[]}[]}) => {
      prompts.push(input.messages[0].content[0].text);
      const answer = replies.shift();
      if (answer instanceof Error) throw answer;
      return { stopReason:'stop', content:[{type:'text',text:answer ?? 'Friday'}] };
    },
  };
  const ctx = {
    cwd:dir, hasUI:false, model:{provider:'demo', id:'answer'}, modelRegistry: registry,
    sessionManager:{ getHeader:()=>({parentSession:parent}), getSessionFile:()=>join(dir,'current.jsonl'), getSessionId:()=> 'active' },
    ui:{confirm:async()=>false, notify:(message:string)=>notices.push(message)},
  };
  type Tool = { execute(id: string, input: {sessionPath:string; question:string; fullSession:boolean}, signal:AbortSignal,
    update:undefined, context:typeof ctx): Promise<{ details:Record<string, unknown> }> };
  let tool: Tool;
  register({registerTool(value:Tool){ tool = value; }} as unknown as ExtensionAPI);
  const run = (fullSession = false) => tool.execute('call', {sessionPath:parent, question, fullSession}, controller.signal, undefined, ctx);
  return {run, configure, requests, prompts, notices, replies, ctx, registry, controller, parent};
}

test('local ranking, Jev reranking and adjacent evidence stay within the approved branch', async t => {
  const {run, requests, prompts} = fixture(t);
  const before = classifierStats().find(s => s.feature === 'sessions')?.applied ?? 0;
  assert.equal((await run()).details.context, 'excerpts');
  assert.equal(requests.length, 1);
  const serialized = JSON.stringify(requests);
  assert.doesNotMatch(serialized, /OTHER_BRANCH|QUERY_SECRET|VERY_PRIVATE|example.org|private.txt|parent.jsonl|unrelated|Preceding evidence/);
  assert.ok(serialized.length < 1500);
  const candidates = requests[0].state.candidates as {snippet:string}[];
  assert.match(candidates[0].snippet, /strategy/);
  assert.match(candidates[1].snippet, /Friday/);
  assert.match(prompts[0], /Preceding evidence.*Friday.*Following evidence/s);
  assert.doesNotMatch(prompts[0], /OTHER_BRANCH|initially unsettled|unrelated/);
  const stats = classifierStats().find(s => s.feature === 'sessions')!;
  assert.equal(stats.applied, before + 1);
  assert.ok(stats.savedChars > 0);
});

test('unauthorized sessions never inherit global provider consent; shadow does not trim', async t => {
  const {configure, run, prompts, requests, notices} = fixture(t);
  for (const mode of ['off', 'shadow', 'on']) {
    configure(mode);
    assert.deepEqual(featureConfig('sessions').order, []);
    assert.equal(featureConfig('sessions').mode, 'off');
    assert.equal((await run()).details.context, 'full');
  }
  assert.equal(requests.length, 0);
  configure({mode:'shadow', order:['demo']});
  assert.equal((await run()).details.context, 'full');
  assert.equal(requests.length, 1);
  assert.match(notices.at(-1)!, /^Session retrieval \(shadow\): would save \d+ characters\.$/);
  configure({mode:'shadow', order:['demo'], threshold:0.99});
  await run();
  assert.equal(notices.at(-1), 'Session retrieval (shadow): keep full context.');
  assert.ok(prompts.every(p => p === prompts[0] && p.includes('Final unrelated') && !p.includes('OTHER_BRANCH')));
});

test('low confidence, incomplete answers and classifier errors preserve the full baseline', async t => {
  const {registry, run, prompts, requests} = fixture(t);
  await run(true);
  assert.equal(requests.length, 0);
  for (const probability of [0.79, 1.01, NaN]) {
    registry.classify = async () => ({stopReason:'stop', answers:{c0:{type:'bool',probability:0}, c1:{type:'bool',probability}}});
    assert.equal((await run()).details.context, 'full');
  }
  registry.classify = async () => { throw Error('unavailable'); };
  assert.equal((await run()).details.context, 'full');
  assert.ok(prompts.every(p => p === prompts[0]));
  const plan = retrievalPlan(history,question)!;
  assert.equal(plan.select({c0:{type:'bool',probability:1}}, 0.8), undefined);
  assert.equal(retrievalPlan(['short chat'],question), undefined);
  assert.equal(retrievalPlan(history,'absentquux'), undefined);
});

test('expand once only on explicit request; do not replay ambiguous provider failures', async t => {
  const {run, replies, prompts, requests} = fixture(t);
  const before = classifierStats().find(s => s.feature === 'sessions')?.applied;
  replies.push('NEED_FULL_SESSION', 'expanded');
  assert.equal((await run()).details.context, 'full');
  assert.doesNotMatch(prompts[0], /Final unrelated/);
  assert.match(prompts[1], /Final unrelated/);
  for (const reply of [new Error('excerpt unavailable'), '']) {
    replies.push(reply);
    assert.equal((await run()).details.error, true);
  }
  await run(true);
  assert.equal(requests.length, 3);
  assert.equal(prompts.length, 5);
  assert.equal(prompts.at(-1), prompts[1]);
  assert.equal(classifierStats().find(s => s.feature === 'sessions')?.applied, before);
});

test('only trusted parent or explicit UI approval grants access; active session is never queried', async t => {
  const {run, ctx, requests, prompts, parent} = fixture(t);
  ctx.sessionManager.getHeader = () => ({parentSession:'other.jsonl'});
  assert.equal((await run()).details.error, true);
  ctx.hasUI = true;
  assert.equal((await run(true)).details.error, true);
  ctx.ui.confirm = async () => true;
  ctx.sessionManager.getSessionFile = () => parent;
  assert.equal((await run()).details.error, true);
  assert.equal(requests.length + prompts.length, 0);
  ctx.sessionManager.getSessionFile = () => parent + '.other';
  assert.equal((await run()).details.context, 'excerpts');
});

test('deadline restores original context even if a classifier ignores its signal', async t => {
  const {run, registry, configure, prompts} = fixture(t);
  configure({mode:'on', order:['demo'], timeoutMs:250});
  const reply = registry.classify;
  registry.classify = async (model, request) => {
    await new Promise(resolve => setTimeout(resolve, 320));
    return reply(model, request);
  };
  assert.equal((await run()).details.context, 'full');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Final unrelated/);
});

test('Jev never receives tool output, credential lines, private key bodies or unrelated snippets', () => {
  const extras = [
    '[Tool result]: database migration rawoutput',
    '[Assistant tool calls]: database migration rawargs',
    'database migration\n-----BEGIN PRIVATE KEY-----\nrawprivate\n-----END PRIVATE KEY-----',
    'unrelated subject\nsecret=database migration',
  ];
  const plan = retrievalPlan([...history, ...extras], question)!;
  const serialized = JSON.stringify(plan.request);
  assert.doesNotMatch(serialized, /rawoutput|rawargs|rawprivate|unrelated subject/);
  const candidates = plan.request.state.candidates as {snippet:string}[];
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every(c => c.snippet.length <= 120 && c.snippet.includes('migration')));
});

test('cancelled classifier cannot trigger a fallback answer', async t => {
  const {run, registry, controller, prompts} = fixture(t);
  registry.classify = async () => { controller.abort(); throw Error('cancelled'); };
  assert.equal((await run()).details.cancelled, true);
  assert.equal(prompts.length, 0);
});
