import type { Memory } from "./store.ts";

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
