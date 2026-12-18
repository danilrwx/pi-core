import { createHash } from 'node:crypto';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { Memory } from './store.ts';

type Branch = ReturnType<ExtensionContext['sessionManager']['getBranch']>;
type Lesson = { source: 'correction' | 'recovery'; text: string; turn: number; repeated: number; manager?: string; observed?: string; conflict?: boolean };
// Only positive, unambiguous preferences. Observing a command is not proof of intent.
export function manager(text: string) {
  return /^(?:(?:нет|no)[,!: ]+)?(?:используй(?:те)?|у нас принято использовать|use) (pnpm|npm|yarn|bun)(?: (?:instead of|вместо) (?:npm|pnpm|bun|yarn))?[.!]?$/iu.exec(text)?.[1].toLowerCase();
}
export function packageCommand(cmd: string) {
  return /^(pnpm|npm|yarn|bun) (?:install|add|test|run|ci)(?: [\w./:@=-]+)*$/u.exec(cmd.trim())?.[1];
}
const correction = /^(?:нет|не,|не используй|не так|не надо|не нужно|больше не|никогда не|вместо|лучше используй|у нас принято|no|instead of|don't|do not|never|use .+ instead of)(?=[\s,.:!—-])/iu;
const policyChange = /^(?:по умолчанию |для .{1,100} теперь |from now on |by default |we now use |our standard is )/iu;
const temporary = /(?:в этот раз|на этот раз|сейчас|пока что|только сегодня|this time|for now|just today)/iu;
const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|https?:|@|(?:парол|секрет|токен|bearer|password|credential|api[-_ ]?key|token|secret)/iu;
const normalize = (s: string) => s.trim().replace(/\s+/gu, ' ').toLowerCase().replace(/[.!]+$/, '');
const check = /^(go test|npm test|pnpm test|yarn test|node --test|cargo test|npm run (?:test|typecheck|lint))(?= |$)(?: [\w./:@=-]+)*$/;

// Read one branch on demand. Never copy shell arguments, tool output or assistant prose into a lesson.
export function lessonCandidates(branch: Branch, notes: Memory[], secret: (s: string) => boolean) {
  const known = new Set(notes.filter(n => !n.trigger).map(n => normalize(n.text)));
  const found = new Map<string, Lesson>();
  const calls = new Map<string, { name: string; command?: string; batch: number }>();
  const failed = new Map<string, number>();
  const recovered = new Map<string, string>();
  let preference: Lesson | undefined;
  let turn = 0, batch = 0, edits = 0, knownCount = 0;
  function add(source: Lesson['source'], text: string) {
    const key = normalize(text);
    if (known.has(key)) { knownCount++; return; }
    const repeated = (found.get(key)?.repeated ?? 0) + 1;
    found.delete(key);
    const item: Lesson = { source, text, turn, repeated };
    if (source === 'correction') {
      const preferred = manager(text);
      if (preferred) {
        item.manager = preferred;
        item.conflict = [...notes, ...found.values()].some(n => {
          if ('trigger' in n && n.trigger) return false;
          const other = manager(n.text);
          return other && other !== preferred;
        });
        preference = item;
      }
    }
    found.set(key, item);
  }
  function finish() {
    for (const name of new Set(recovered.values())) add('recovery', `${name}: failed, edited, then the same check passed. Review the fix.`);
    calls.clear(); failed.clear(); recovered.clear(); edits = 0;
  }
  for (const entry of branch.slice(-500)) {
    if (entry.type !== 'message') continue;
    const msg = entry.message;
    if (msg.role === 'user') {
      finish(); turn++; preference = undefined;
      const raw = typeof msg.content === 'string' ? msg.content :
        msg.content.length === 1 && msg.content[0].type === 'text' ? msg.content[0].text : '';
      const text = raw.trim();
      if (text.length >= 10 && text.length <= 240 && !text.endsWith('?') && (correction.test(text) || policyChange.test(text) || manager(text)) &&
          !temporary.test(text) && !unsafe.test(text) && !secret(text)) add('correction', text);
    } else if (turn && msg.role === 'assistant') {
      batch++;
      for (const part of msg.content) if (part.type === 'toolCall') {
        const cmd = part.arguments.command;
        calls.set(part.id, { batch, name: part.name, command: typeof cmd === 'string' ? cmd.trim() : undefined });
      }
    } else if (turn && msg.role === 'toolResult') {
      const call = calls.get(msg.toolCallId);
      calls.delete(msg.toolCallId);
      if (!call || call.name !== msg.toolName) continue;
      if ((call.name === 'edit' || call.name === 'write') && msg.isError === false) edits = call.batch;
      const cmd = call.command;
      if (call.name !== 'bash' || !cmd || cmd.length > 300) continue;
      const invoked = packageCommand(cmd);
      if (preference && invoked && msg.isError === false) preference.observed = invoked;
      const name = check.exec(cmd)?.[1];
      if (!name) continue;
      if (msg.isError === true) { failed.set(cmd, call.batch); recovered.delete(cmd); }
      if (msg.isError === false && call.batch > edits && edits > (failed.get(cmd) ?? Infinity)) recovered.set(cmd, name);
    }
  }
  finish();
  const candidates = [...found.values()].slice(-8).reverse().map(item => ({ ...item,
    id: createHash('sha256').update(JSON.stringify(item)).digest('hex').slice(0, 12) }));
  return { candidates, knownCount };
}

export function lessonReport({ candidates, knownCount }: ReturnType<typeof lessonCandidates>) {
  return [
    `Lessons · local preview · last 500 branch entries · ${knownCount} already stored`,
    ...candidates.map(c => [
      c.id + ' · ' + c.source + ' ×' + c.repeated + ': ' + c.text,
      ...(c.conflict ? ['Possible package manager conflict; review manually.'] : []),
      ...(c.manager ? ['Last successful package command in this turn: ' + (c.observed ?? 'unknown')] : []),
    ].join('\n  ')),
    ...(candidates.length ? ['Review before saving with /memory lessons save <id> <topic>.'] : ['No candidates.']),
    'No notes changed. A passing retry does not establish cause.',
  ].join('\n');
}
