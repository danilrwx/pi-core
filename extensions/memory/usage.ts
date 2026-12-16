import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { withFileMutationQueue } from '@earendil-works/pi-coding-agent';
import { MAX_MEMORIES, scopeDir, type Memory, type MemoryScope } from './store.ts';

type Counter = 'recalls' | 'yes' | 'no';
type Entry = Record<Counter, number> & { revision: string };
const scopes: MemoryScope[] = ['global', 'project'];
const sidecar = (cwd: string, scope: MemoryScope) => join(scopeDir(scope, cwd), '.usage.json');
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const hashPattern = /^[0-9a-f]{64}$/;

// IDs can be slugs derived from the lesson. Persist neither IDs nor note fields.
function counters(entries: Map<string, Entry>, note: Memory): Entry {
  const revision = digest(JSON.stringify([
    note.updatedAt, note.text, note.trigger, note.description, note.tags, note.type,
  ]));
  const entry = entries.get(digest(note.id));
  return entry?.revision === revision ? entry : { revision, recalls: 0, yes: 0, no: 0 };
}

async function readUsage(path: string): Promise<Map<string, Entry>> {
  const entries = new Map<string, Entry>();
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > MAX_MEMORIES * 256) return entries;
    const data = JSON.parse(await readFile(path, 'utf8'));
    if (data?.version !== 1 || !data.entries || typeof data.entries !== 'object') return entries;
    for (const [id, raw] of Object.entries(data.entries)) {
      if (!hashPattern.test(id) || !raw || typeof raw !== 'object') continue;
      const { revision, recalls, yes, no } = raw as Entry;
      if (typeof revision !== 'string' || !hashPattern.test(revision)) continue;
      if (![recalls, yes, no].every(n => Number.isSafeInteger(n) && n >= 0)) continue;
      entries.set(id, { revision, recalls, yes, no });
    }
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return entries;
}

async function record(cwd: string, notes: Memory[], field: Counter): Promise<void> {
  for (const scope of scopes) {
    const batch = new Map(notes.filter(note => note.scope === scope).map(note => [digest(note.id), note]));
    if (!batch.size) continue;
    const path = sidecar(cwd, scope);
    await withFileMutationQueue(path, async () => {
      const entries = await readUsage(path);
      for (const [id, note] of batch) {
        const entry = counters(entries, note);
        entry[field] = Math.min(Number.MAX_SAFE_INTEGER, entry[field] + 1);
        entries.delete(id);
        entries.set(id, entry);
      }
      // Drop least recently recorded counters, never the notes themselves.
      const latest = Object.fromEntries([...entries].slice(-MAX_MEMORIES));
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const temp = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, JSON.stringify({ version: 1, entries: latest }), { flag: 'wx', mode: 0o600 });
        await rename(temp, path);
      } finally { await unlink(temp).catch(() => {}); }
    });
  }
}

/** Pass only notes actually injected into this turn, not search or shadow candidates. */
export async function recordRecall(cwd: string, notes: Memory[]): Promise<void> {
  await record(cwd, notes, 'recalls');
}

export async function recordFeedback(cwd: string, note: Memory, useful: boolean): Promise<void> {
  if (typeof useful !== 'boolean') throw new TypeError('Expected explicit yes/no feedback');
  await record(cwd, [note], useful ? 'yes' : 'no');
}

export async function usageReport(cwd: string, notes: Memory[]): Promise<string> {
  if (!notes.length) return 'No memories found.';
  const review: string[] = [], other: string[] = [];
  for (const scope of scopes) {
    const scoped = notes.filter(note => note.scope === scope);
    if (!scoped.length) continue;
    const entries = await readUsage(sidecar(cwd, scope));
    for (const note of scoped) {
      const { recalls, yes, no } = counters(entries, note);
      const line = `${scope}/${note.id} · recalls ${recalls} · yes ${yes} · no ${no}`;
      if (no >= 3 && !yes) review.push(`${line} · review: possibly stale`);
      else if (recalls >= 8 && !yes && !no) review.push(`${line} · review: unverified (no feedback)`);
      else other.push(line);
    }
  }
  return [`Memory usage · ${review.length} flagged for review`, ...review, ...other].join('\n');
}
