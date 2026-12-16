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

test('large reads reconstruct a single 4 MiB Unicode line with byte-bounded, resumable pages', async () => {
  const text = 'λ𐐀abc'.repeat(466033) + '1234567';
  assert.equal(Buffer.byteLength(text), 4 * 1024 * 1024);
  const tools = snapshotTools({ big: text, over: text + 'x' }, [], new Map(), true);
  let offset = 0;
  const chunks: string[] = [];
  while (offset < text.length) {
    const page = await call(tools, 'snapshot_read', offset ? { path: 'big', offset } : { path: 'big' });
    assert.ok(Buffer.byteLength(page) <= 32768);
    const header = /^\[offset=(\d+) total=(\d+) next=(end|\d+)\]\n/.exec(page)!;
    assert.equal(+header[1], offset);
    assert.equal(+header[2], text.length);
    const body = page.slice(header[0].length);
    assert.ok(body.length > 0);
    chunks.push(body);
    offset += body.length;
    assert.equal(header[3], offset === text.length ? 'end' : String(offset));
  }
  assert.equal(chunks.join(''), text);
  await assert.rejects(call(tools, 'snapshot_read', { path: 'over' }), /not available/);
  assert.equal(await call(tools, 'snapshot_search', { query: '7x' }), 'No matches');
});

test('range and delegate size limits are opt-in, writes remain bounded and ranges respect surrogate pairs', async () => {
  const files = { full: 'я'.repeat(32768), big: '界'.repeat(24000), small: 'A𐐀B' };
  const managed = snapshotTools(files, [], new Map());
  await assert.rejects(call(managed, 'snapshot_read', { path: 'big' }));
  const changes = new Map<string,string>();
  const tools = snapshotTools(files, ['big'], changes, true);
  const read = (args: object) => call(tools, 'snapshot_read', { path: 'small', ...args });
  assert.equal(await read({ path: 'full' }), files.full);
  assert.ok(Buffer.byteLength(await read({ path: 'big' })) <= 32768);
  assert.equal(await read({ limit: 2 }), '[offset=0 total=4 next=1]\nA');
  assert.equal(await read({ offset: 1, limit: 2 }), '[offset=1 total=4 next=3]\n𐐀');
  assert.equal(await read({ offset: 4 }), '[offset=4 total=4 next=end]\n');
  for (const args of [{offset:2}, {offset:5}, {offset:1,limit:1}, {offset:-1}, {offset:0.1}, {limit:0}, {limit:32769}, {limit:'5'}]) {
    await assert.rejects(read(args));
  }
  await assert.rejects(call(tools, 'snapshot_write', { path: 'big', content: files.big }));
  assert.equal(changes.size, 0);
  await call(tools, 'snapshot_write', { path: 'big', content: 'new' });
  assert.equal(await read({ path: 'big' }), 'new');
});

test('literal pagination spans files, overlapping occurrences and repeated hits on a long line', async () => {
  const files = { a: '.*\n'.repeat(40), b: 'prefix\n' + '界'.repeat(50000) + '.*'.repeat(60), c: 'aaa' };
  const tools = snapshotTools(files, [], new Map(), true);
  const search = (args: object) => call(tools, 'snapshot_search', { query: '.*', ...args });
  const all: string[] = [];
  let cursor = 0;
  for (;;) {
    const page = await search({cursor});
    assert.ok(Buffer.byteLength(page) <= 8192);
    const rows = page.split('\n');
    const marker = /^\[cursor=(\d+)\]$/.exec(rows.at(-1)!);
    if (marker) rows.pop();
    all.push(...rows.map(row => row.split(':').slice(0, 3).join(':')));
    if (!marker) break;
    assert.ok(+marker[1] > cursor);
    cursor = +marker[1];
  }
  assert.deepEqual(all, [
    ...Array.from({ length: 40 }, (_, i) => `a:${i + 1}:offset=${3 * i}`),
    ...Array.from({ length: 60 }, (_, i) => `b:2:offset=${50007 + 2 * i}`),
  ]);
  assert.match(await call(tools, 'snapshot_read', { path: 'b', offset: 50007, limit: 2 }), /\n\.\*$/);
  assert.equal(await search({ path: 'c', query: 'aa' }), 'c:1:offset=0:aaa\nc:1:offset=1:aaa');
  assert.equal(await search({ path: 'c' }), 'No matches');
  for (const args of [{path:'../a'}, {path:'toString'}, {path:'missing'}, {cursor:-1}, {cursor:NaN}, {cursor:'2'}]) {
    await assert.rejects(search(args));
  }
});
