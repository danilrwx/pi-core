import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';

const { candidate } = await jiti.import('../extensions/output/compact.ts');
const { default: filter } = await jiti.import('../extensions/output/filter.ts');
const { localSavings } = await jiti.import('../extensions/lib/local-savings.ts');
const rows = fn => Array.from({length:50}, (_, i) => fn(i)).join('\n');

for (const [command, example, keep] of [
  ['git status', i => `\tmodified:   private/pkg${i}.go`, '\tboth modified:   private/file.go'],
  ['golangci-lint run ./...', i => `private/pkg${i}.go:12:8: duplicate name (stylecheck)`, 'private/x.go:12:8: other name (stylecheck)\nprivate/x.go:13:8: duplicate name (other)'],
  ['kubectl get pods -A', i => `private pod-${i}   2/2  Running   0   12m`, 'private partial 1/2 Running 0 12m\nprivate old 2/2 Running 1 12m\nprivate dying 0/1 CrashLoopBackOff 4 2m'],
  ['kubectl apply -f manifests', i => `deployment.apps/private-${i} unchanged`, 'deployment.apps/new configured'],
  ['helm list -A', i => `private-${i}\tns\t3\t2026-03-24 13:15:12.123 +0000 UTC\tdeployed\tapp-0.1.0\t1.2`, 'other\tns\t1\tfailed'],
  ['gh run watch 101', i => `  ✓ Build private-${i}`, '  X Build package\n  ✓ warning: private job\n  - skipped'],
]) {
  test(`${command}: do not group statuses or identical lines`, () => {
    const text = `${rows(example)}\n${keep}\n${rows(example)}\nsummary: 100\n`;
    assert.equal(candidate(text,command), undefined);
    assert.equal(candidate(rows(() => 'identical long line '.repeat(5)), command), undefined);
    assert.equal(candidate(text, `cat log`), undefined);
    assert.equal(candidate(text, `${command} | cat`), undefined);
  });
}

test('patches never use generic grouping, including the retired overview option', () => {
  const patch = file => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,50 +1,51 @@\n`;
  const body = rows(i => `+  private dependency entry ${i}`);
  const original = patch('src/main.ts') + rows(() => '+  identical private source line');
  const text = `${patch('web/package-lock.json')}${body}\n+  error: preserve\n${body}\n${original}`;
  for (const command of ['git diff', 'git diff --stat', 'git diff -- overview', 'git diff | cat # overview', 'git diff # overview please', 'cat patch']) {
    assert.equal(candidate(text,command), undefined);
  }
  assert.equal(candidate(text, 'git diff --cached # overview'), undefined);
});

test('local savings and private session-local review with eviction', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-review-'));
  const prior = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (prior === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prior;
    rmSync(dir, {recursive:true, force:true});
  });
  writeFileSync(join(dir,'pi-core.json'),JSON.stringify({output:true}));
  let hook, session = 'one';
  const commands = {}, viewed = [], notes = [];
  filter({on(name, fn) { if (name === 'tool_result') hook = fn; }, registerCommand(name, cmd) { commands[name] = cmd.handler; }});
  const ctx = {sessionManager:{getSessionId:() => session}, ui:{notify:msg => notes.push(msg), editor:(_, text) => viewed.push(text)}};
  const text = rows(i => `Compiling private-entry${i} v1.2.3`);
  const run = () => hook({toolName:'bash',input:{command:'cargo build'},content:[{type:'text',text}],structuredContent:{output:text,exit_code:0,truncated:false}},ctx);
  const out = await run();
  const id = out.content[0].text.match(/\/output show ([\w-]+)/)[1];
  assert.deepEqual(localSavings(session),[{category:'Build',count:1,bytes:Buffer.byteLength(text)-Buffer.byteLength(out.content[0].text)}]);
  assert.doesNotMatch(JSON.stringify(out), /entry26/);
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
  await commands.output('status',ctx);
  assert.match(notes.at(-1), /Output filter: on/);
  assert.doesNotMatch(notes.at(-1), /private-entry/);
  assert.deepEqual(viewed,[text]);
});
