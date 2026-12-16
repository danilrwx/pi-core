import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { collectEvidence } from '../extensions/orchestrator/evidence.ts';

const signal = new AbortController().signal;
const sha = 'a'.repeat(40);
const patch = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-before\n+after\n';
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Only the fixture executable is on PATH. It cannot fall through to a real glab.
function fakeGlab(t: TestContext) {
  const cwd = fixture(t);
  const prior = process.env;
  process.env = { ...prior, PATH: cwd, HOME: cwd, GITLAB_TOKEN: 'fixture-only', GITLAB_HOST: 'invalid',
    GLAB_TOKEN: 'fixture-only', GITLAB_REPO: 'override', GIT_DIR: '/invalid', GLAB_CONFIG_DIR: cwd, XDG_CONFIG_HOME: cwd };
  t.after(() => { process.env = prior; });
  writeFileSync(join(cwd, 'glab'), `#!${process.execPath}
const fs = require('node:fs');
if (process.env.GITLAB_TOKEN || process.env.GLAB_TOKEN || process.env.GITLAB_REPO || process.env.GITLAB_HOST || process.env.GIT_DIR) process.exit(5);
const args = process.argv.slice(2);
fs.appendFileSync('calls', JSON.stringify(args)+'\\n');
const {view, diff, fail, changed} = JSON.parse(fs.readFileSync('fixture.json','utf8'));
if (fail) { console.error('private diagnostic'); process.exit(4); }
if (args[1] === 'view') {
  if (changed && fs.existsSync('seen')) view.sha = 'b'.repeat(40);
  fs.writeFileSync('seen','');
  process.stdout.write(JSON.stringify(view));
} else process.stdout.write(diff);
`, { mode: 0o700 });
  const set = (overrides: object = {}) => writeFileSync(join(cwd, 'fixture.json'), JSON.stringify({
    view: { iid: 42, sha, title:'Review', description: 'token=redacted-example', author: {email: 'not-shared'} }, diff: patch, ...overrides,
  }));
  set();
  return { cwd, set };
}

test('current-project MR uses fixed argv, checks stable head and discards private metadata', async t => {
  const { cwd } = fakeGlab(t);
  const evidence = await collectEvidence(cwd, { mr: 42 }, signal);
  assert.deepEqual(evidence, { revision: sha, files: { 'mr.json': JSON.stringify({ iid:42, sha, title:'Review', description:'[omitted: unsafe content]' }), 'diff.patch': patch } });
  const view = ['mr', 'view', '42', '--output', 'json'];
  assert.deepEqual(readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n').map(s => JSON.parse(s)),
    [view, ['mr', 'diff', '42', '--raw', '--color', 'never'], view]);
});

test('rejects invalid source and cancellation before starting commands', async t => {
  const { cwd } = fakeGlab(t);
  for (const source of [{}, {mr: 0}, {mr: -1}, {mr: 1.5}, {mr: Number.MAX_SAFE_INTEGER+1}, {mr: '1 --repo evil'},
    {mr: 42, repo: 'other'}, {mr:42, base:sha, head:sha}, {base:'HEAD', head:sha}, {base:sha, head:'--help'}]) {
    await assert.rejects(collectEvidence(cwd, source as {mr:number}, signal));
  }
  await assert.rejects(collectEvidence(cwd, {mr:42}, AbortSignal.abort()), /abort/i);
  assert.equal(existsSync(join(cwd, 'calls')), false);
});

test('never returns partial, mismatched, sensitive or unsafe MR evidence or raw errors', async t => {
  const { cwd, set } = fakeGlab(t);
  const collect = () => collectEvidence(cwd, {mr:42}, signal);
  set({ changed:true });
  await assert.rejects(collect(), /head changed/);
  for (const view of [{iid:42, sha:'short'}, {iid:43, sha}, {iid:42, sha, diff_refs:{head_sha:'b'.repeat(40)}}]) {
    set({view});
    await assert.rejects(collect(), /Invalid MR/);
  }
  for (const diff of ['', 'not a patch', patch+'\0', patch+'\x1b[0m', patch+'+password = "fixture-only"',
    patch.replaceAll('a.ts','.env'), patch+'+-----BEGIN PRIVATE KEY-----', patch+'x'.repeat(4*1024*1024)]) {
    set({diff});
    await assert.rejects(collect(), /diff|evidence|credentials/);
  }
  set({fail:true});
  await assert.rejects(collect(), {message:'glab evidence unavailable, invalid or too large'});
});

test('local diff uses only full commit IDs and ignores dirty changes, replacement refs and external drivers', async t => {
  const cwd = fixture(t);
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding:'utf8', env: {
    PATH:'/usr/bin:/bin', GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1', GIT_AUTHOR_NAME:'Test',
    GIT_AUTHOR_EMAIL:'test@example.invalid', GIT_COMMITTER_NAME:'Test', GIT_COMMITTER_EMAIL:'test@example.invalid',
  } }).trim();
  git('init','-q');
  writeFileSync(join(cwd,'.gitattributes'), '*.ts diff=unsafe\n');
  const commit = (text:string) => {
    writeFileSync(join(cwd,'a.ts'),text+'\n');
    git('add','.'); git('commit','-qm','test');
    return git('rev-parse','HEAD');
  };
  const base = commit('before'), head = commit('after');
  writeFileSync(join(cwd,'a.ts'),'dirty\n');
  git('config','diff.unsafe.command','touch invoked');
  git('config','diff.unsafe.textconv','touch invoked');
  git('replace',head,base);
  const evidence = await collectEvidence(cwd,{base,head},signal);
  assert.deepEqual(Object.keys(evidence.files), ['diff.patch']);
  assert.equal(evidence.revision,head);
  assert.match(evidence.files['diff.patch'], /-before\n\+after/);
  assert.doesNotMatch(evidence.files['diff.patch'], /dirty/);
  assert.equal(existsSync(join(cwd,'invoked')),false);
  for (const bad of [head.slice(0,8), git('rev-parse','HEAD:a.ts'), '0'.repeat(40)]) {
    await assert.rejects(collectEvidence(cwd,{base,head:bad},signal), /commit/);
  }
});
