import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isAbsolute } from 'node:path';
import type { Memory } from './store.ts';
import { rankNotes, rankRules } from './triggers.ts';
import { RECALL_LIMIT } from './jev.ts';

// Compare local policies on the same snapshot. No classifier, writes or prompt changes.
const ignore = new Set(('как что это вот мне для или тут еще давай сделай проверь дальше почему нужно надо ' +
  'the and for this that how what can you please with from are fix check use').split(' '));
function terms(text: string) {
  return new Set((text.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(t => !ignore.has(t) && (t.length >= 3 || ['go','ci','mr','pr','ui','ts','js'].includes(t))));
}

export function previewRecall(notes: Memory[], queries: string[], secret: (text: string) => boolean) {
  const safe = notes.filter(n => ![n.id, n.description, n.text, n.trigger ?? '', ...n.tags].some(secret));
  const stable = safe.filter(n => !n.trigger && n.tags.includes('stable') && n.text.length <= 240)
    .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3);
  const pool = safe.filter(n => !stable.includes(n));
  const ordinary = pool.filter(n => !n.trigger).map(note => ({ note,
    title: terms([note.description, ...note.tags].join(' ')), body: terms(note.text) }));
  const baseline = notes.filter(n => !n.trigger);
  const seen = new Set(stable.map(n => n.text.trim().toLowerCase()));
  const turns = queries.map(query => {
    const keywords = [...terms(query)];
    const ranked = ordinary.map(({note,title,body}) => {
      const head = keywords.filter(t => title.has(t)).length;
      const hits = keywords.filter(t => body.has(t) || title.has(t)).length;
      return { note, score: head || hits >= 2 ? head + hits : 0 };
    }).filter(row => row.score > 0).sort((a,b) => b.score - a.score || b.note.updatedAt.localeCompare(a.note.updatedAt));
    const dynamic: Memory[] = [];
    let repeated = 0;
    for (const {note} of [...rankRules(pool, query), ...ranked].slice(0, 3)) {
      const key = note.text.trim().toLowerCase();
      if (seen.has(key)) { repeated++; continue; }
      dynamic.push(note);
      seen.add(key);
    }
    return { baseline: Math.min(rankNotes(baseline, query).length, RECALL_LIMIT), dynamic, repeated };
  });
  return { stable, turns };
}

export function previewReport(notes: Memory[], queries: string[], secret: (text: string) => boolean) {
  const { stable, turns } = previewRecall(notes, queries, secret);
  const labels = (items: Memory[]) => items.map(n => `${n.scope}/${n.id.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 64)}`).join(', ') || 'none';
  return [
    `Memory preview · read-only · ${turns.length} prompts · current notes, no Jev`,
    `Local keyword matches: ${turns.reduce((sum,t) => sum + t.baseline, 0)}`,
    `Stable once: ${labels(stable)}`,
    `Dynamic: ${turns.reduce((sum,t) => sum + t.dynamic.length, 0)} · repeats skipped: ${turns.reduce((sum,t) => sum + t.repeated, 0)}`,
    ...turns.slice(-5).map((t,i) => `#${Math.max(0,turns.length - 5) + i + 1}: ${labels(t.dynamic)}`),
    'Simulation only. Assumes prior notes remain visible; does not measure usefulness.',
  ].join('\n');
}

/** Explicit comparison only. Never redirect writes or combine scopes by matching repository names. */
export async function primaryWorktree(cwd: string): Promise<string | undefined> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  try {
    const { stdout } = await promisify(execFile)('git', ['worktree', 'list', '--porcelain', '-z'],
      { cwd, env, timeout: 2000, maxBuffer: 256 * 1024 });
    const [location, kind] = stdout.split('\0', 2);
    if (!location.startsWith('worktree ') || !kind?.startsWith('HEAD ')) return;
    const primary = location.slice(9);
    if (primary !== cwd && isAbsolute(primary) && !/[\p{Cc}]/u.test(primary)) return primary;
  } catch { /* No Git or no repository: leave the local comparison available. */ }
}
