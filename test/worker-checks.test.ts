import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runChecks, validateChecks } from '../extensions/orchestrator/checks.ts';

const signal = new AbortController().signal;
function fixture(t: TestContext) {
  const root = mkdtempSync('/tmp/pi-check-fixture-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('allowlist requires bounded explicit paths, not options, patterns or shell syntax', () => {
  validateChecks(['node --test ./test/one.test.ts src/two.mjs', 'go test ./cmd/tool ./pkg/v2']);
  for (const command of ['node --test', 'node test/a.js', 'node --test --watch a.js', 'node --test a.js --import x.js',
    'node --test test/*.ts', 'node --test /tmp/a.js', 'node --test ../a.js', 'node --test a/../b.js', 'node --test .git/a.js',
    'node --test $(id).js', 'node --test a.js;id.js', 'node --test a.js\nb.js', 'node --test x\\a.js', 'node --test a.json',
    'go test', 'go test .', 'go test ./...', 'go test ./pkg/...', 'go test ./pkg -run Test', 'go test example.org/pkg',
    'go test ./pkg@latest', 'go test ./pkg//bad', 'go test ./-x', 'bash -c true', 'node --test ' + 'x'.repeat(1024) + '.js']) {
    assert.throws(() => validateChecks([command]), command);
  }
  for (const invalid of [[], new Array(1), Array(5).fill('go test ./pkg'), [null], ['node --test' + ' a.ts'.repeat(9)]]) {
    assert.throws(() => validateChecks(invalid));
  }
});

test('preflights the entire plan, including file types and symlink ancestors, before running anything', async t => {
  const root = fixture(t);
  writeFileSync(join(root, 'first.cjs'), `require('node:fs').writeFileSync('executed','yes')`);
  mkdirSync(join(root, 'pkg'));
  writeFileSync(join(root, 'pkg/test.js'), '');
  symlinkSync('pkg', join(root, 'link'));
  symlinkSync('first.cjs', join(root, 'alias.js'));
  for (const bad of ['go test ./link', 'node --test link/test.js', 'node --test alias.js', 'go test ./first.cjs',
    'node --test absent.ts', 'node --test x.js;echo bad']) {
    await assert.rejects(runChecks(root, ['node --test first.cjs', bad], signal));
  }
  assert.equal(existsSync(join(root, 'executed')), false);
});

test('runs approved files with a clean environment, reports failure and skips later checks', async t => {
  const root = fixture(t);
  const old = process.env;
  process.env = { ...old, FIXTURE_SECRET: 'not-for-child', NODE_OPTIONS: '--invalid', GOFLAGS: '-invalid' };
  t.after(() => { process.env = old; });
  writeFileSync(join(root, 'pass.mjs'), `import assert from 'node:assert/strict';
    for (const k of ['FIXTURE_SECRET','GOFLAGS','NODE_OPTIONS']) assert.equal(process.env[k], undefined);
    console.log('passed fixture');`);
  writeFileSync(join(root, 'fail.cjs'), `console.error('failure fixture');process.exitCode=2`);
  const commands = ['node --test pass.mjs', 'node --test ./fail.cjs', 'node --test pass.mjs'];
  const results = await runChecks(root, commands, signal);
  assert.deepEqual(results.map(r => [r.command, r.ok]), [[commands[0], true], [commands[1], false]]);
  assert.match(results[0].output, /passed fixture/);
  assert.match(results[1].output, /failure fixture/);
});

test('bounds reports and fails closed on excessive output', async t => {
  const root = fixture(t);
  writeFileSync(join(root, 'report.js'), `console.log('x'.repeat(9000))`);
  writeFileSync(join(root, 'flood.js'), `console.log('y'.repeat(500000))`);
  const [report, flood] = await runChecks(root, ['node --test report.js', 'node --test flood.js'], signal);
  assert.equal(report.ok, true);
  assert.ok(report.output.length <= 4096);
  assert.match(report.output, /truncated/);
  assert.equal(flood.ok, false);
  assert.match(flood.output, /limit/);
});

test('cancellation interrupts a hung test and does not report success', { timeout: 5000 }, async t => {
  const root = fixture(t);
  writeFileSync(join(root, 'hang.js'), 'setInterval(() => {}, 1000)');
  const checks = ['node --test hang.js'];
  await assert.rejects(runChecks(root, checks, AbortSignal.abort()), /abort/i);
  await assert.rejects(runChecks(root, checks, AbortSignal.timeout(200)), /timeout/i);
});

test('runs a local Go package without downloading dependencies', { skip: !existsSync('/usr/bin/go') }, async t => {
  const root = fixture(t);
  writeFileSync(join(root, 'go.mod'), 'module example.invalid/fixture\n\ngo 1.20\n');
  mkdirSync(join(root, 'pkg'));
  writeFileSync(join(root, 'pkg/main.go'), 'package pkg\nconst Value = 1\n');
  const [result] = await runChecks(root, ['go test ./pkg'], signal);
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /example.invalid\/fixture\/pkg/);
});
