import { constants, open, realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { parseSessionEntries, SessionManager, type ExtensionContext } from '@earendil-works/pi-coding-agent';

// A path in the question, tool arguments or a pasted handoff prompt is not
// permission. Use only the runtime's handoff link or a fresh UI confirmation.
export async function previousSession(ctx: ExtensionContext, path: string, signal?: AbortSignal) {
  if (!isAbsolute(path) || !path.endsWith('.jsonl') || /[\x00-\x1f\x7f]/.test(path)) return;
  const active = ctx.sessionManager.getSessionFile();
  const parent = ctx.sessionManager.getHeader()?.parentSession;
  const target = await realpath(path);
  if (!target.endsWith('.jsonl') || target === active) return;
  const info = await stat(target);
  if (!info.isFile() || !info.size) return;
  if (active) {
    const current = await stat(active).catch(() => undefined); // Not yet persisted after handoff.
    if (current?.dev === info.dev && current.ino === info.ino) return;
  }
  if (parent !== target && (!ctx.hasUI || !await ctx.ui.confirm('Query previous session?',
    `Allow reading ${JSON.stringify(target)} and sending its conversation to the answer model for this query?`))) return;
  signal?.throwIfAborted();
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await file.stat();
    if (opened.dev !== info.dev || opened.ino !== info.ino) return;
    const entries = parseSessionEntries(await file.readFile({encoding:'utf8', signal}));
    const header = entries[0];
    if (header?.type !== 'session' || !header.id || header.id === ctx.sessionManager.getSessionId()) return;
    // SessionManager.open can rewrite older sessions during migration.
    return SessionManager.inMemory(ctx.cwd, undefined, entries);
  } finally {
    await file.close();
  }
}
