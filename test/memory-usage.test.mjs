import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';

const { addMemory, loadAll, MAX_MEMORIES, scopeDir } = await jiti.import('../extensions/memory/store.ts');
const { recordRecall, recordFeedback, usageReport } = await jiti.import('../extensions/memory/usage.ts');

async function isolated(t) {
  const root = await mkdtemp(join(tmpdir(), 'memory-usage-'));
  const previous = process.env.PI_MEMORY_DIR;
  process.env.PI_MEMORY_DIR = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_MEMORY_DIR;
    else process.env.PI_MEMORY_DIR = previous;
    await rm(root, {recursive: true, force: true});
  });
  return {root, cwd: join(root, 'work')};
}

const note = {
  id: 'private-slug', scope: 'project', type: 'feedback', tags: ['private-tag'],
  trigger: 'When private condition applies', description: 'Private summary', text: 'Private lesson',
  createdAt: '2026-01-01', updatedAt: '2026-02-01', originSessionId: 'private-session',
};

test('empty recalls and reports create nothing, even for notes without counters', async t => {
  const {root, cwd} = await isolated(t);
  await recordRecall(cwd, []);
  assert.match(await usageReport(cwd, []), /No memories/);
  assert.match(await usageReport(cwd, [note]), /recalls 0 · yes 0 · no 0/);
  assert.deepEqual(await readdir(root), []);
});

test('queued injections and explicit votes stay independent across scopes and projects', async t => {
  const {cwd} = await isolated(t);
  const global = {...note, scope: 'global'};
  await Promise.all([
    ...Array.from({length: 12}, () => recordRecall(cwd, [note, global, note])),
    recordFeedback(cwd, note, true), recordFeedback(cwd, global, false),
  ]);
  const report = await usageReport(cwd, [global, note]);
  assert.match(report, /global\/private-slug · recalls 12 · yes 0 · no 1/);
  assert.match(report, /project\/private-slug · recalls 12 · yes 1 · no 0/);
  const elsewhere = await usageReport(`${cwd}-other`, [note, global]);
  assert.match(elsewhere, /global\/private-slug · recalls 12 · yes 0 · no 1/);
  assert.match(elsewhere, /project\/private-slug · recalls 0 · yes 0 · no 0/);
  await assert.rejects(recordFeedback(cwd, note, undefined), /explicit/);
  for (const scope of ['global', 'project']) {
    const dir = scopeDir(scope, cwd);
    assert.deepEqual(await readdir(dir), ['.usage.json']);
    const file = join(dir, '.usage.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.doesNotMatch(await readFile(file, 'utf8'), /private|2026|feedback/i);
  }
});

test('review thresholds distinguish negative votes from unverified recalls and never alter notes', async t => {
  const {cwd} = await isolated(t);
  const {memory} = await addMemory(cwd, note);
  const snapshot = await loadAll(cwd);
  for (let i = 0; i < 7; i++) await recordRecall(cwd, [memory]);
  assert.doesNotMatch(await usageReport(cwd, snapshot), /unverified|stale/);
  await recordRecall(cwd, [memory]);
  const report = await usageReport(cwd, snapshot);
  assert.match(report, /recalls 8 .*unverified/);
  assert.doesNotMatch(report, /unused|stale/);
  for (let i = 0; i < 2; i++) await recordFeedback(cwd, memory, false);
  assert.doesNotMatch(await usageReport(cwd, snapshot), /unverified|stale/);
  await recordFeedback(cwd, memory, false);
  assert.match(await usageReport(cwd, snapshot), /no 3 .*possibly stale/);
  await recordFeedback(cwd, memory, true);
  assert.doesNotMatch(await usageReport(cwd, snapshot), /unverified|stale/);
  assert.deepEqual(await loadAll(cwd), snapshot);
});

test('changes invalidate prior counters without rewriting the sidecar on report', async t => {
  const {cwd} = await isolated(t);
  await recordRecall(cwd, [note]);
  await recordFeedback(cwd, note, false);
  const file = join(scopeDir('project', cwd), '.usage.json');
  const before = await stat(file, {bigint: true});
  for (const patch of [{text: 'new'}, {trigger: 'changed'}, {description: 'new'}, {updatedAt: 'later'}, {tags: []}, {type: 'user'}]) {
    assert.match(await usageReport(cwd, [{...note, ...patch}]), /recalls 0 · yes 0 · no 0/);
  }
  const after = await stat(file, {bigint: true});
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  const changed = {...note, trigger: 'new situation'};
  await recordFeedback(cwd, changed, true);
  assert.match(await usageReport(cwd, [changed]), /recalls 0 · yes 1 · no 0/);
  assert.match(await usageReport(cwd, [note]), /recalls 0 · yes 0 · no 0/);
});

test('sidecars are bounded and malformed data is not repaired by a report', async t => {
  const {cwd} = await isolated(t);
  const notes = Array.from({length: MAX_MEMORIES + 1}, (_, i) => ({...note, id: `row-${i}`}));
  await recordRecall(cwd, notes);
  const file = join(scopeDir('project', cwd), '.usage.json');
  const data = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(Object.keys(data.entries).length, MAX_MEMORIES);
  assert.match(await usageReport(cwd, [notes[0]]), /recalls 0/);
  assert.match(await usageReport(cwd, [notes.at(-1)]), /recalls 1/);
  await writeFile(file, '{broken');
  assert.match(await usageReport(cwd, [note]), /recalls 0/);
  assert.equal(await readFile(file, 'utf8'), '{broken');
  await recordRecall(cwd, [note]);
  assert.match(await usageReport(cwd, [note]), /recalls 1/);
});
