import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withFileMutationQueue } from '@earendil-works/pi-coding-agent';
import { looksLikeSecret } from '../extensions/memory/index.ts';
import { INDEX, MAX_MEMORIES, loadAll, loadDir, projectMemoryDir, projectSlug, reservedLessonId,
  serialize, updateIndex, type Memory } from '../extensions/memory/store.ts';

// Import only absent notes. Never replace local edits or versioned histories.
export async function importClaude(cwd: string): Promise<number> {
  const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const notes = await loadDir(join(config, 'projects', projectSlug(cwd), 'memory'), 'project');
  if (!notes.length) return 0;
  const dir = projectMemoryDir(cwd);
  let changed = 0;
  await withFileMutationQueue(join(dir, INDEX), async () => {
    const existing = await loadDir(dir, 'project');
    await mkdir(dir, {recursive: true, mode: 0o700});
    for (const note of notes) {
      if (existing.length >= MAX_MEMORIES) break;
      if (reservedLessonId(note.id) || note.id + '.md' === INDEX || existing.some(m => m.id === note.id ||
          (m.text.toLowerCase() === note.text.toLowerCase() && m.trigger?.toLowerCase() === note.trigger?.toLowerCase()))) continue;
      try {
        await writeFile(join(dir, note.id + '.md'), serialize({...note, importedFrom: 'claude'}), {flag: 'wx', mode: 0o600});
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw error;
      }
      existing.push(note);
      changed++;
    }
    if (changed) await updateIndex(dir);
  });
  return changed;
}

const MAX_SHOWN = 8;
const condition = /^(?:if|when|before|after|during|если|когда|при|перед|после)\s+(.+)$/iu;
const separator = /(?:,\s+(?:(?:then|то)\s+)?|:\s+|\s+(?:=>|→|—|–|then|то)\s+)/iu;
const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

function clip(text: string, limit: number): string {
  const chars = Array.from(text);
  return chars.length <= limit ? text : chars.slice(0, limit - 1).join("") + "…";
}

/** Inspect plain notes only. No store access, model requests, or automatic conversion. */
export function migrationPreview(notes: Memory[], looksLikeSecret: (text: string) => boolean): string {
  const shown: string[] = [];
  let candidates = 0;
  for (const note of notes) {
    if (note.trigger !== undefined || unsafe.test(note.text) || unsafe.test(note.id)) continue;
    if ([note.text, note.id, note.description, ...note.tags].some(value => looksLikeSecret(value))) continue;

    const text = note.text.trim().replace(/\s+/gu, " ");
    const parts = text.split(separator, 3);
    if (parts.length !== 2) continue;
    const [trigger, lesson] = parts.map(part => part.trim());
    const subject = condition.exec(trigger)?.[1];
    if (!subject || trigger.length > 240 || !/[\p{L}\p{N}]/u.test(subject) || !/[\p{L}\p{N}]/u.test(lesson)) continue;
    if (/[.!?;](?:\s|$)/u.test(trigger) || condition.test(lesson) || /^(?:then|то)$/iu.test(lesson)) continue;
    if (looksLikeSecret(trigger) || looksLikeSecret(lesson)) continue;

    candidates++;
    if (shown.length < MAX_SHOWN) {
      shown.push(`[${note.scope}] ${clip(note.id, 48)}\n  Trigger: ${clip(trigger, 100)}\n  Lesson: ${clip(lesson, 160)}`);
    }
  }
  return [
    `Memory migration preview (read-only) · Candidates: ${candidates} · Skipped: ${notes.length - candidates} · Shown: ${shown.length}`,
    ...shown,
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cwd = process.cwd();
  const action = process.argv.length === 3 && process.argv[2];
  if (action === 'import-claude') console.log('Imported:', await importClaude(cwd));
  else if (action === 'migrate-preview') console.log(migrationPreview(await loadAll(cwd), looksLikeSecret));
  else { console.error('Usage: node scripts/memory.ts import-claude|migrate-preview'); process.exitCode = 1; }
}
