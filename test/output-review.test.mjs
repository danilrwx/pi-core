import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';

const { candidate } = await jiti.import('../extensions/output/compact.ts');
const { default: filter } = await jiti.import('../extensions/output/filter.ts');
const { classifierStats } = await jiti.import('../extensions/lib/classifier-stats.ts');
const rows = fn => Array.from({length:50}, (_, i) => fn(i)).join('\n');

for (const [command, kind, example, keep] of [
  ['git status --short', 'status', i => ` M private/pkg${i}.go`, 'UU private/conflict.go\n D private/old.go\nA  private/added.go'],
  ['git status', 'status', i => `\tmodified:   private/pkg${i}.go`, '\tboth modified:   private/file.go'],
  ['golangci-lint run ./...', 'lint', i => `private/pkg${i}.go:12:8: duplicate name (stylecheck)`, 'private/x.go:12:8: other name (stylecheck)\nprivate/x.go:13:8: duplicate name (other)'],
  ['kubectl get pods -A', 'healthy', i => `private pod-${i}   2/2  Running   0   12m`, 'private partial 1/2 Running 0 12m\nprivate old 2/2 Running 1 12m\nprivate dying 0/1 CrashLoopBackOff 4 2m'],
  ['kubectl apply -f manifests', 'healthy', i => `deployment.apps/private-${i} unchanged`, 'deployment.apps/new configured'],
  ['helm list -A', 'healthy', i => `private-${i}\tns\t3\t2026-03-24 13:15:12.123 +0000 UTC\tdeployed\tapp-0.1.0\t1.2`, 'other\tns\t1\tfailed'],
  ['gh run watch 101', 'healthy', i => `  ✓ Build private-${i}`, '  X Build package\n  ✓ warning: private job\n  - skipped'],
]) {
  test(`${command}: only consecutive matching successes or repeated findings`, () => {
    const text = `${rows(example)}\n${keep}\n${rows(example)}\nsummary: 100\n`;
    const plan = candidate(text, command);
    assert.deepEqual(plan?.kindsPresent, [kind]);
    assert.equal(plan.state[kind], 96);
    assert.doesNotMatch(JSON.stringify([plan.questions, plan.state]), /private|stylecheck/);
    const {output} = plan.render(new Set([kind]));
    assert.ok(output.startsWith(example(0)) && output.endsWith(example(49) + '\nsummary: 100\n'));
    assert.ok(output.includes(keep));
    assert.equal(candidate(text, `cat log`), undefined);
    assert.equal(candidate(text, `${command} | cat`), undefined);
  });
}

test('no patch grouping without exact overview opt-in; preserve normal source, headers and diagnostics', () => {
  const patch = file => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,50 +1,51 @@\n`;
  const body = rows(i => `+  private dependency entry ${i}`);
  const original = patch('src/main.ts') + rows(() => '+  identical private source line');
  const text = `${patch('web/package-lock.json')}${body}\n+  error: preserve\n${body}\n${original}`;
  for (const command of ['git diff', 'git diff --stat', 'git diff -- overview', 'git diff | cat # overview', 'git diff # overview please', 'cat patch']) {
    assert.equal(candidate(text,command), undefined);
  }
  const plan = candidate(text, 'git diff --cached # overview');
  assert.deepEqual(plan.kindsPresent, ['generated']);
  const {output} = plan.render(new Set(['generated']));
  assert.ok(output.startsWith(patch('web/package-lock.json')));
  assert.ok(output.endsWith(original));
  assert.match(output, /error: preserve/);
  assert.doesNotMatch(output, /dependency entry 30/);
});

test('feature route, threshold, savings and private session-local review with eviction', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-review-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir, {recursive:true, force:true});
  });
  writeFileSync(join(dir,'classifier.json'),JSON.stringify({order:['unused'],features:{output:{mode:'on',order:['demo'],threshold:0.97}}}));
  let hook, session = 'one', probability = 0.96;
  const commands = {}, viewed = [], notes = [], requests = [];
  filter({on(name, fn) { if (name === 'tool_result') hook = fn; }, registerCommand(name, cmd) { commands[name] = cmd.handler; }});
  const ctx = {sessionManager:{getSessionId:() => session}, ui:{notify:msg => notes.push(msg), editor:(_, text) => viewed.push(text)}, modelRegistry:{
    getModelsOfType:(_, provider) => provider === 'demo' ? [{provider,id:'jev-test'}] : [],
    getProviderAuthStatus:() => ({configured:true}),
    async classify(_, body) {
      requests.push(body);
      return {stopReason:'stop',answers:{status:{type:'bool',probability}}};
    },
  }};
  const text = rows(i => ` M private/entry${i}.go`);
  const run = () => hook({toolName:'bash',input:{command:'git status -s'},content:[{type:'text',text}],structuredContent:{output:text,exit_code:0,truncated:false}},ctx);
  assert.equal(await run(),undefined);
  probability = 1;
  const out = await run();
  const id = out.content[0].text.match(/\/output show ([\w-]+)/)[1];
  const stats = classifierStats().find(row => row.feature === 'output');
  assert.equal(stats.applied,1);
  assert.equal(stats.savedChars,text.length - out.content[0].text.length);
  assert.doesNotMatch(JSON.stringify(out), /entry26/);
  assert.doesNotMatch(JSON.stringify([requests, stats]), /private|git status -s/);
  await commands.output(`show ${id}`,ctx);
  assert.deepEqual(viewed,[text]);
  session = 'two';
  await commands.output(`show ${id}`,ctx);
  assert.match(notes.at(-1), /unavailable/);
  session = 'one';
  for (let i=0;i<12;i++) await run();
  await commands.output(`show ${id}`,ctx);
  assert.equal(notes.length,2);
  for (const args of ['show', 'show one two']) {
    await commands.output(args,ctx);
    assert.equal(notes.at(-1),'Use /output show ID');
  }
  writeFileSync(join(dir,'classifier.json'), '{}');
  await commands.output('status',ctx);
  assert.match(notes.at(-1), /\/jev status/);
  assert.deepEqual(viewed,[text]);
});
