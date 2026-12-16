import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { repositoryTools } from '../extensions/orchestrator/repository.ts';

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), 'pi-repo-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: {
    PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  } }).trim();
  const write = (name: string, value: string) => writeFileSync(join(cwd, name), value);
  git('init', '-q');
  mkdirSync(join(cwd, 'src'));
  write('src/a.ts', 'one\ntwo.*\nthree\n');
  write('outside.ts', 'outside content');
  git('add', '.');
  git('commit', '-qm', 'base');
  return { cwd, git, write };
}

async function call(tools: ToolDefinition[], name: string, args: object, signal?: AbortSignal) {
  const tool = tools.find(t => t.name === name);
  assert.ok(tool);
  const { content } = await tool.execute('test', args, signal, undefined, {} as ExtensionToolContext);
  assert.ok(content[0].type === 'text');
  return content[0].text;
}

test('pins committed paths, never the index, checkout, untracked data or a later HEAD', async t => {
  const { cwd, git, write } = fixture(t);
  const head = git('rev-parse', 'HEAD');
  write('src/a.ts', 'staged');
  git('add', 'src/a.ts');
  write('src/a.ts', 'dirty');
  write('src/new.ts', 'untracked');
  const grants = ['src'];
  const tools = await repositoryTools(join(cwd, 'src'), grants);
  grants.push('outside.ts');
  git('commit', '-qm', 'next');
  assert.deepEqual(tools.map(tool => tool.name), ['repo_list','repo_read','repo_search']);
  for (const tool of tools) assert.ok(tool.description.includes(head));
  assert.equal(await call(tools, 'repo_list', {}), 'src/a.ts');
  assert.equal(await call(tools, 'repo_read', { path: 'src/a.ts', start: 2, limit: 1 }), '2: two.*');
  assert.equal(await call(tools, 'repo_search', { query: '.*' }), 'src/a.ts:2:two.*');
  assert.equal(await call(tools, 'repo_search', { query: 'outside' }), 'No matches');
  const pinned = await repositoryTools(cwd, ['src/a.ts'], head);
  assert.match(await call(pinned, 'repo_read', { path: 'src/a.ts' }), /two/);
  for (const bad of ['HEAD', 'main', head.slice(0, 8), '--help', git('rev-parse', 'HEAD:outside.ts'), '0'.repeat(40)]) {
    await assert.rejects(repositoryTools(cwd, ['src'], bad));
  }
  for (const path of ['outside.ts', 'src/new.ts', 'src/../outside.ts', 'src/a.ts\0', '/etc/passwd']) {
    await assert.rejects(call(tools, 'repo_read', { path }));
  }
});

test('rejects root, traversal, pathspecs, links, gitlinks, hidden or sensitive paths and non-source types', async t => {
  const { cwd, git, write } = fixture(t);
  const denied = ['src/.env', 'src/.hidden.ts', 'src/credentials.json', 'src/secrets.yaml', 'src/id_rsa.txt', 'src/app.pem', 'src/image.png', 'src/a.ts.bak'];
  for (const path of denied) write(path, 'denied');
  symlinkSync('../outside.ts', join(cwd, 'src/link.ts'));
  git('add', '.');
  git('update-index', '--add', '--cacheinfo', `160000,${git('rev-parse','HEAD')},src/sub`);
  git('commit', '-qm', 'unsafe');
  const tools = await repositoryTools(cwd, ['src']);
  assert.equal(await call(tools, 'repo_list', {}), 'src/a.ts');
  for (const path of ['', '/', '.', './', '..', 'src/..', 'src//a.ts', 'src\\a.ts', ':(glob)**', '*', '--help', 'src/link.ts', 'src/sub', 'src/sub/outside.ts', ...denied]) {
    await assert.rejects(repositoryTools(cwd, [path]), path);
  }
  await assert.rejects(repositoryTools(cwd, []));
  await assert.rejects(repositoryTools(cwd, Array(17).fill('src')));
});

test('filters whole blobs before exposing ranges or search hits, limits work and validates every invocation', async t => {
  const { cwd, git, write } = fixture(t);
  write('src/large.ts', 'x'.repeat(131073));
  write('src/binary.ts', 'blocked\0data');
  write('src/config.ts', 'blocked\npassword = "fictional-password"');
  write('src/long.ts', ('many ' + 'x'.repeat(300) + '\n').repeat(150));
  for (let i = 0; i < 90; i++) write(`src/z${i}.ts`, 'test');
  git('add', '.'); git('commit', '-qm', 'limits');
  const tools = await repositoryTools(cwd, ['src']);
  for (const path of ['src/large.ts','src/config.ts','src/binary.ts']) await assert.rejects(call(tools, 'repo_read', { path, limit: 1 }));
  assert.match(await call(tools, 'repo_list', {}), /Next offset: 80/);
  assert.match(await call(tools, 'repo_list', { offset: 80 }), /src\/z99?\.ts/);
  assert.equal(await call(tools, 'repo_search', { query: 'blocked' }), 'No matches\nNext offset: 32');
  const read = await call(tools, 'repo_read', { path: 'src/long.ts' });
  assert.ok(Buffer.byteLength(read) <= 8192);
  assert.match(read, /truncated/);
  assert.match(await call(tools, 'repo_search', { query: 'many' }), /truncated/);
  for (const bad of [{start: 0}, {limit: 201}, {limit: -1}, {start: 1.5}]) await assert.rejects(call(tools, 'repo_read', { path: 'src/a.ts', ...bad }));
  for (const query of ['', 'a\nb', 'x'.repeat(257)]) await assert.rejects(call(tools, 'repo_search', { query }));
  await assert.rejects(call(tools, 'repo_list', { offset: -1 }));
  await assert.rejects(call(tools, 'repo_read', Object.create({ path: 'src/a.ts' })));
  await assert.rejects(call(tools, 'repo_search', { query: 'one' }, AbortSignal.abort()), /abort/i);
});
