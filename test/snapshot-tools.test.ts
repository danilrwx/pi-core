import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExtensionToolContext, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { snapshotTools } from '../extensions/orchestrator/snapshot-tools.ts';

async function call(tools: ToolDefinition[], name: string, args: object, signal?: AbortSignal) {
  const tool = tools.find(t => t.name === name);
  assert.ok(tool);
  const { content } = await tool.execute('test', args, signal, undefined, {} as ExtensionToolContext);
  assert.equal(content.length, 1);
  const first = content[0];
  assert.ok(first.type === 'text');
  return first.text;
}

test('read-only view copies own data and never consults host paths, getters or the output map', async () => {
  const files = Object.assign(Object.create({ inherited: 'private' }), { a: 'original', '/etc/passwd': 'private' });
  Object.defineProperty(files, 'getter', { enumerable: true, get() { throw Error('unexpected getter'); } });
  const changes = new Map([['foreign', 'private']]);
  const tools = snapshotTools(files, [], changes);
  assert.deepEqual(tools.map(t => t.name), ['snapshot_read', 'snapshot_search']);
  files.a = 'private';
  files.added = 'private';
  assert.equal(await call(tools, 'snapshot_read', { path: 'a' }), 'original');
  for (const path of ['inherited', 'getter', 'foreign', 'added', 'toString', '__proto__', '/etc/passwd', '../a']) {
    await assert.rejects(call(tools, 'snapshot_read', { path }), /not available/);
  }
  await assert.rejects(call(tools, 'snapshot_read', Object.create({ path: 'a' })));
  assert.equal(await call(tools, 'snapshot_search', { query: 'private' }), 'No matches');
});

test('write stages complete replacements and explicit new files, never expands its grant', async () => {
  const files = Object.freeze({ 'src/a': 'original', b: 'read only' });
  const grants = ['src/a', 'new/file'];
  const changes = new Map<string, string>();
  const tools = snapshotTools(files, grants, changes);
  grants.splice(0, 2, 'b');
  const write = (path: string, content: string) => call(tools, 'snapshot_write', { path, content });
  for (const path of ['src', 'src/other', 'src//a', './src/a', 'src/../b', 'SRC/a', 'b']) {
    await assert.rejects(write(path, 'denied'), /not writable/);
  }
  await write('src/a', 'replacement');
  await write('src/a', '');
  await write('new/file', 'first\nnew.*line');
  assert.equal(files['src/a'], 'original');
  assert.deepEqual([...changes], [['src/a', ''], ['new/file', 'first\nnew.*line']]);
  assert.equal(await call(tools, 'snapshot_read', { path: 'src/a' }), '');
  assert.equal(await call(tools, 'snapshot_search', { query: '.*' }), 'new/file:2:new.*line');
  assert.equal(await call(tools, 'snapshot_search', { query: 'original' }), 'No matches');
});

test('unsafe grants and inherited fields do not authorize a write', async () => {
  const invalid = ['/tmp/x', 'C:\\work', 'C:/work', '../x', 'a/./b', '~/.config', '.git/config', 'a\0b', '__proto__', 'constructor'];
  const changes = new Map<string, string>();
  assert.ok(!snapshotTools({}, invalid, changes).some(t => t.name === 'snapshot_write'));
  const tools = snapshotTools({}, ['ok', ...invalid], changes);
  for (const path of invalid) await assert.rejects(call(tools, 'snapshot_write', { path, content: 'bad' }));
  await assert.rejects(call(tools, 'snapshot_write', Object.create({ path: 'ok', content: 'bad' })));
  await assert.rejects(call(tools, 'snapshot_write', { path: 'ok', content: 'bad' }, AbortSignal.abort()));
  assert.equal(changes.size, 0);
});

test('UTF-8 byte limit is inclusive and failed writes preserve staged text', async () => {
  const changes = new Map<string, string>();
  const tools = snapshotTools({}, ['a'], changes);
  const full = 'я'.repeat(32768);
  await call(tools, 'snapshot_write', { path: 'a', content: full });
  for (const content of [full + 'x', '\0', '\ud800', 42]) {
    await assert.rejects(call(tools, 'snapshot_write', { path: 'a', content }));
  }
  assert.equal(changes.get('a'), full);
  assert.equal(await call(tools, 'snapshot_read', { path: 'a' }), full);
});

test('literal search bounds match count and byte output, including long lines', async () => {
  const tools = snapshotTools({ a: 'hit\n'.repeat(200), b: ('界'.repeat(200) + 'target\n').repeat(100) }, [], new Map());
  const search = (query: string) => call(tools, 'snapshot_search', { query });
  assert.equal((await search('hit')).split('\n').length, 41);
  const long = await search('target');
  assert.ok(Buffer.byteLength(long) <= 8192);
  assert.match(long, /target[\s\S]*\[truncated\]$/);
  for (const query of ['', 'a\nb', 'x'.repeat(257)]) await assert.rejects(search(query));
});
