import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { collapseEligible } from '../extensions/lib/routine-rules.ts';
import { classifierStats, hasSample } from '../extensions/lib/classifier-stats.ts';
import { jiti } from './host.mjs';

const { default: outputFilter } = await jiti.import('../extensions/output/filter.ts');
const { policyKey } = await jiti.import('../extensions/lib/classifier-config.ts');

test('only safe integer counts can cross the output threshold', () => {
  for (const n of [-1, 0, 4, 5.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.equal(collapseEligible(n), false);
  for (const n of [5, 6, 5000]) assert.equal(collapseEligible(n), true);
});

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'routine-rules-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir, { recursive: true, force: true });
  });
  const configure = (mode: string, order = ['demo']) => {
    const options = { mode, order };
    writeFileSync(join(dir, 'classifier.json'), JSON.stringify({ order: ['demo'], features: { output: options } }));
  };
  const notices: string[] = [], calls: string[] = [];
  const ctx = {
    ui: { notify: (text: string) => notices.push(text) },
    modelRegistry: {
      getModelsOfType(_kind, provider) { calls.push(provider); return provider === 'missing' ? [] : [{ provider, id: 'jev-demo' }]; },
      getProviderAuthStatus: () => ({ configured: true }),
      async classify(_model, request) {
        calls.push('classify');
        return { stopReason: 'stop', answers: Object.fromEntries(Object.keys(request.questions).map(k => [k, { type: 'bool', probability: 1 }])) };
      },
    },
  };
  let hook;
  outputFilter({ on(name, fn) { if (name === 'tool_result') hook = fn; }, registerCommand() {} });
  const output = (text: string, extra = {}) => hook({ toolName: 'bash', input: { command: 'node --test' },
    content: [{ type: 'text', text }], structuredContent: { exit_code: 0, truncated: false, output: text }, ...extra }, ctx);
  return { configure, calls, notices, output };
}

const repeated = (n: number) => Array(n).fill('worker ' + 'x'.repeat(160)).join('\n');

const passing = Array.from({ length: 7 }, (_, i) => `ok ${i + 1} - ${'y'.repeat(150)}`).join('\n');

test('auto previews once, then applies Jev decisions', async t => {
  const f = fixture(t);
  f.configure('auto');
  const text = passing;
  assert.equal(await f.output(text), undefined);
  assert.match(f.notices[0], /demo\/jev-demo: would omit/);
  assert.ok(hasSample('output', policyKey('output')));
  assert.match((await f.output(text)).structuredContent.output, /5 passing tests omitted/);
  const stats = classifierStats().find(row => row.feature === 'output')!;
  assert.equal(stats.model, 'demo/jev-demo');
  assert.equal(stats.cost, undefined);
  assert.equal(stats.calls, stats.applied + 1);
  assert.ok(stats.savedChars > 0);
  assert.equal(f.calls.filter(c => c === 'classify').length, 2);
});

test('duplicates and progress are local in every mode and never warm up Jev', async t => {
  const f = fixture(t);
  const progress = Array.from({ length: 100 }, (_, i) => `Progress: ${i}%`).join('\n');
  const before = classifierStats();
  for (const mode of ['local', 'auto', 'on', 'shadow', 'off']) {
    f.configure(mode);
    for (const text of [repeated(7), progress, `${repeated(7)}\n${progress}`]) {
      const notices = f.notices.length;
      const result = await f.output(text);
      if (mode === 'local' || mode === 'auto' || mode === 'on') {
        assert.ok(result, `${mode} should compact on the first call`);
        const compact = result.structuredContent.output;
        if (text.includes('worker')) assert.match(compact, /5 identical lines omitted/);
        if (text.includes('Progress')) assert.match(compact, /98 progress updates omitted/);
        assert.equal(result.content[0].text, compact);
      } else assert.equal(result, undefined);
      assert.equal(f.notices.length, notices + Number(mode === 'shadow'));
      if (mode === 'shadow') assert.match(f.notices.at(-1)!, /^local: would omit/);
      assert.equal(hasSample('output', policyKey('output')), false);
    }
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(classifierStats(), before);
});

test('off and shadow do not alter results; on preserves excluded output', async t => {
  const f = fixture(t);
  f.configure('off');
  assert.equal(await f.output(passing), undefined);
  assert.deepEqual(f.notices, []);
  f.configure('shadow');
  for (let i = 0; i < 2; i++) {
    assert.equal(await f.output(passing), undefined);
  }
  assert.equal(f.notices.length, 2);
  f.configure('on');
  assert.equal(await f.output(repeated(6)), undefined);
  assert.equal(await f.output(repeated(7), { isError: true }), undefined);
  assert.equal(await f.output(repeated(7), { parentToolCallId: 'nested' }), undefined);
  const text = `${repeated(6)}\nwarning: keep\n${passing}`;
  const result = await f.output(text);
  assert.ok(result.structuredContent.output.startsWith(`${repeated(6)}\nwarning: keep\n`));
  assert.match(result.content[0].text, /5 passing tests omitted/);
  assert.equal(f.calls.filter(c => c === 'classify').length, 3);
});

test('missing Jev preserves output', async t => {
  const f = fixture(t);
  f.configure('on', ['missing']);
  assert.equal(await f.output(passing), undefined);
  assert.deepEqual(f.calls, ['missing']);
});

test('successful Go package lists and complete Node summaries are local, not Jev samples', async t => {
  const f = fixture(t);
  const packages = Array.from({length:60},(_,i)=>`ok\texample.org/project/pkg${i}\t(cached)`).join('\n');
  const footer = '\nℹ tests 7\nℹ suites 0\nℹ pass 7\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 36.2\n';
  for (const [command,text] of [['go test ./...',packages],['node --test',passing+footer]]) {
    for (const mode of ['off','shadow','on','auto','local']) {
      f.configure(mode);
      const result = await f.output(text,{input:{command}});
      if (mode === 'off' || mode === 'shadow') assert.equal(result,undefined);
      else {
        assert.match(result.structuredContent.output,/passing tests omitted/);
        assert.ok(result.structuredContent.output.includes(command.startsWith('node') ? footer : 'pkg59'));
      }
    }
  }
  assert.deepEqual(f.calls,[]);
  f.configure('on');
  for (const suffix of [footer.replace('pass 7','pass 6'),footer.replace('skipped 0','skipped 1'),footer+'more'])
    await f.output(passing+suffix);
  assert.equal(f.calls.filter(c=>c==='classify').length,3);
});

test('short Git status groups paths reversibly, never hides entries or falls back to lossy grouping', async t => {
  const f = fixture(t);
  f.configure('auto');
  const rows = Array.from({length:100},(_,i)=>[' M','M ',' D','??','AM'][i%5]+` src/nested/path/file${i}.ts`);
  rows.splice(40,0,'?? other/',' D project/root.go','M  go.mod');
  const text = rows.join('\n')+'\n';
  for (const command of ['git status --short','git status -s']) {
    const input = {command};
    const result = await f.output(text,{input});
    const output = result.structuredContent.output.split('\n[Original:')[0];
    let prefix = '';
    const decoded = output.split('\n').flatMap(line=>{
      if (!line) return [line];
      if (line.startsWith('Dir: ')) { prefix = line.slice(5).replace(/^\.\//,''); return []; }
      return [line.slice(0,3)+prefix+line.slice(3)];
    });
    assert.equal(decoded.join('\n'), text);
    for (const unusual of ['UU both.go','R  a -> b','?? "a b"','?? a\0b','?? ./x'])
      assert.equal(await f.output(text+unusual,{input}),undefined);
    assert.equal(await f.output(text,{input,parentToolCallId:'nested'}),undefined);
    assert.equal(await f.output(text,{input,isError:true}),undefined);
  }
  assert.deepEqual(f.calls,[]);
});

test('no profile and explicit local both leave uncertain output untouched without provider discovery', async t => {
  const f = fixture(t);
  for (const configure of [false,true]) {
    if (configure) f.configure('local');
    assert.equal(await f.output(passing), undefined);
    assert.match((await f.output(repeated(7))).structuredContent.output, /5 identical lines omitted/);
  }
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.notices, []);
});
