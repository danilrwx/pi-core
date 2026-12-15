import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';

const { default: memory } = await jiti.import('../extensions/memory/index.ts');
const { jevBreakerReset } = await jiti.import('../extensions/memory/jev.ts');
const store = await jiti.import('../extensions/memory/store.ts');
const { classifierStats } = await jiti.import('../extensions/lib/classifier-stats.ts');
const applied = () => classifierStats().find(row => row.feature === 'memory')?.applied ?? 0;

async function fixture(t, mode) {
  const dir = await mkdtemp(join(tmpdir(), 'memory-fixture-'));
  const previous = process.env;
  process.env = { ...previous, PI_CODING_AGENT_DIR: dir, PI_MEMORY_DIR: dir };
  t.after(async () => {
    process.env = previous;
    jevBreakerReset();
    await rm(dir, {recursive: true, force: true});
  });
  const options = {mode, order: ['demo'], threshold: 0.9, timeoutMs: 250};
  await writeFile(join(dir, 'classifier.json'), JSON.stringify({order: ['other'], features: {memory: options}}));
  const hooks = {}, notices = [], requests = [];
  let command;
  memory({
    on(name, fn) { hooks[name] = fn; }, registerTool() {},
    registerCommand(name, spec) { if (name === 'memory') command = spec.handler; },
  });
  const ctx = {
    cwd: '/fixture', ui: {notify(message) { notices.push(message); }},
    modelRegistry: {
      getModelsOfType(type, provider) { return provider === 'demo' ? [{provider, id: 'jev-test'}] : []; },
      getProviderAuthStatus() { return {configured: true}; },
      async classify(_model, request) {
        requests.push(request);
        const answers = await api.answer(request);
        return {stopReason: 'stop', answers};
      },
    },
  };
  const api = {
    notices, requests, cwd: ctx.cwd,
    configure: mode => writeFile(join(dir, 'classifier.json'), JSON.stringify({order: ['other'], features: {memory: {...options, mode}}})),
    confirm: fn => { ctx.ui.confirm = fn; },
    command: args => command(args, ctx),
    async recall(prompt) {
      const sections = {long_term_memory: 'stale'};
      await hooks.before_agent_start({messageType: 'user', prompt, systemPromptOptions: {sections}}, ctx);
      return sections.long_term_memory;
    },
    answer: () => ({}),
  };
  return api;
}

const relevance = probability => ({state}) => Object.fromEntries(state.candidates.map((candidate, i) =>
  [`c${i}`, {type: 'bool', probability: probability(candidate, i)}]));

test('local ranking spans both scopes beyond 50, sends at most 12 summaries and recalls 0–5 notes', async t => {
  const f = await fixture(t, 'on');
  const global = store.scopeDir('global', f.cwd);
  await mkdir(global, {recursive: true});
  for (let i = 0; i < 75; i++) {
    await writeFile(join(global, `note${i}.md`), `---\nname: note${i}\ndescription: Deploy ${i}\n---\nPrivate body ${i}`);
  }
  await store.addMemory(f.cwd, {id: 'note0', description: 'Deploy staging', text: 'Private body from project'});
  f.answer = relevance((candidate, i) => candidate.id === 'project/note0' ? 1 : 0.91 + i / 200);
  const output = await f.recall('Deploy staging');
  assert.equal(f.requests[0].state.candidates.length, 12);
  assert.equal(f.requests[0].state.candidates[0].id, 'project/note0');
  assert.doesNotMatch(JSON.stringify(f.requests), /Private body/);
  assert.equal(output.split('\n- ').length - 1, 5);
  assert.match(output, /Private body from project/);
  assert.doesNotMatch(output, /Private body 0\b/);
  assert.equal(await f.recall('staging Deploy'), output);
  assert.equal(f.requests.length, 1);
  f.answer = relevance(() => 0.85);
  assert.equal(await f.recall('Deploy'), undefined, 'zero is a valid result, not a failure');
  assert.equal(await f.recall('Deploy'), undefined);
  assert.equal(await f.recall('unrelated'), undefined);
  assert.equal(f.requests.length, 2);
});

test('session override requires successful shadow; shadow never changes keyword recall or applied stats', async t => {
  const f = await fixture(t, 'shadow');
  const before = applied();
  await store.addMemory(f.cwd, {text: 'Deploy with staging'});
  await f.command('jev on');
  assert.match(f.notices.at(-1), /shadow/);
  assert.match(await f.recall('Deploy now'), /staging/, 'missing response falls back to local keywords');
  await f.command('jev on');
  assert.match(f.notices.at(-1), /shadow/);
  f.answer = relevance(() => 0.01);
  assert.match(await f.recall('Deploy now'), /staging/);
  assert.match(f.notices.at(-1), /would recall no notes/);
  assert.equal(applied(), before);
  await f.command('jev on');
  assert.equal(await f.recall('Deploy now'), undefined);
  assert.equal(applied(), before + 1);
  await f.command('jev off');
  assert.match(await f.recall('Deploy now'), /staging/);
  await f.command('jev clear-cache');
  await f.command('jev status');
  assert.match(f.notices.at(-1), /Jev recall: off.*\n.*\ncache: 0 entries/);
  assert.equal(f.requests.length, 2);
});

test('live feature changes override session mode, with no unsolicited requests or oversized recall', async t => {
  const f = await fixture(t, 'off');
  for (let i = 0; i < 6; i++) {
    await store.addMemory(f.cwd, {id: `note${i}`, text: `Deploy ${i} ${'x'.repeat(2000)}`,
      description: 'd'.repeat(240), tags: Array.from({length: 12}, (_, n) => `${n}${'t'.repeat(60)}`)});
  }
  let confirmed = false;
  f.confirm(() => { confirmed = true; return false; });
  await f.command('jev shadow');
  assert.equal(confirmed, true);
  const keyword = await f.recall('Deploy');
  assert.ok(keyword.length <= 4000);
  assert.equal(keyword.split('\n- ').length - 1, 5);
  assert.equal(f.requests.length, 0);
  await f.command('jev off');
  await f.configure('shadow');
  f.answer = relevance(() => 0.1);
  assert.equal(await f.recall('Deploy'), keyword);
  assert.equal(f.requests.length, 1);
  assert.match(f.notices.at(-1), /would recall no notes/);
  await f.configure('on');
  assert.equal(await f.recall('Deploy'), undefined);
  await f.recall('Deploy password: abcdefghijklmnop');
  assert.equal(f.requests.length, 1);
  await f.configure('off');
  assert.equal(await f.recall('Deploy'), keyword);
});

test('timeout and invalid probabilities fall back to keywords without caching failures', async t => {
  const f = await fixture(t, 'on');
  await store.addMemory(f.cwd, {text: 'Deploy with staging'});
  f.answer = () => new Promise(() => {});
  assert.match(await f.recall('Deploy'), /staging/);
  f.answer = relevance(() => -1);
  assert.match(await f.recall('Deploy'), /staging/);
  f.answer = relevance(() => 0);
  assert.equal(await f.recall('Deploy'), undefined);
  assert.equal(f.requests.length, 3);
});

test('explicit review suggests duplicates, contradictions and outdated notes without mutating files', async t => {
  const f = await fixture(t, 'on');
  for (const id of ['one', 'two', 'three']) {
    await store.addMemory(f.cwd, {id, description: `Deploy ${id}`, text: `Private body ${id}`});
  }
  const directory = store.projectMemoryDir(f.cwd);
  const snapshot = async () => Promise.all((await readdir(directory)).sort().map(async name => [name, await readFile(join(directory, name), 'utf8')]));
  const before = await snapshot();
  f.answer = () => Object.fromEntries(['duplicate', 'contradiction', 'outdated'].map((choice, i) =>
    [`r${i}`, {type: 'choice', choice, probabilities: {[choice]: 0.99}, confidence: 0.98}]));
  await f.command('review Deploy');
  assert.match(f.notices.at(-1), /Possible duplicate: project\/.*\nPossible contradiction: project\/.*\nPossible outdated: project\//);
  assert.doesNotMatch(JSON.stringify(f.requests), /Private body/);
  await f.command('jev off');
  await f.command('review');
  assert.equal(f.requests.length, 1);
  assert.deepEqual(await snapshot(), before);
});
