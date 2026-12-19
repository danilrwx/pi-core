import { createHash } from 'node:crypto';
import type { ExtensionAPI, ExtensionContext, ToolResultEvent } from '@earendil-works/pi-coding-agent';
import { previewPath, readPreview } from './read-preview.ts';

// Strict provider schemas encode omitted range arguments as null.
const unpaged = (args:Record<string,unknown>) => Object.keys(args).every(key =>
  key === 'path' || ((key === 'offset' || key === 'limit') && args[key] == null));
const digest = (text:string) => createHash('sha256').update(text).digest('hex');

type Read = { path:string; hash:string; base?:string | null };

// A single replacement between the common prefix and suffix. Include both
// sides verbatim, including an empty final line when the newline changed.
function compact(before:string, after:string) {
  const retry = 'Use offset=1 for the native read.';
  if (before === after) return `[Unchanged from the preceding full read of this path. ${retry}]`;
  const old = before.split('\n'), fresh = after.split('\n');
  let start = 0, end = old.length, next = fresh.length;
  while (start < end && start < next && old[start] === fresh[start]) start++;
  while (end > start && next > start && old[end-1] === fresh[next-1]) { end--; next--; }
  if (end + next - 2*start > 40) return;
  const range = (stop:number) => `${start + Number(stop > start)},${stop-start}`;
  const patch = [`[Changes since the preceding full read of this path. ${retry}]`,
    `@@ -${range(end)} +${range(next)} @@`,
    ...old.slice(start,end).map(line => '-' + line), ...fresh.slice(start,next).map(line => '+' + line)].join('\n');
  const size = Buffer.byteLength(patch);
  if (size <= 4096 && size * 2 <= Buffer.byteLength(after)) return patch;
}

export function repeatedReads(pi:ExtensionAPI, saved:(session:string,before:string,after:string) => void, active:() => boolean) {
  // Keep only provenance, never a cached file. Pi's journal remains untouched.
  const live = new Map<string,Read>();
  let session:string | undefined;
  const reset = () => live.clear();
  pi.on('agent_start',reset);
  pi.on('session_compact',reset);
  pi.on('message_start',event => { if (event.message.role === 'user') reset(); });
  pi.on('context_with_system',({messages},ctx) => {
    if (!session || session !== ctx.sessionManager?.getSessionId() || live.size < 2) return;
    if (!active()) return reset();
    let user = messages.length - 1;
    while (user >= 0 && messages[user].role !== 'user') user--;
    if (user < 0) return;
    const calls = new Map<string,{path:string;read?:Read}>();
    const full = new Map<string,{id:string;text:string}>();
    let changed:typeof messages | undefined;
    for (let i = user + 1; i < messages.length; i++) {
      const message = messages[i];
      if (message.role === 'assistant') {
        for (const part of message.content) {
          if (part.type !== 'toolCall' || part.name !== 'read') continue;
          const path = part.arguments.path;
          if (typeof path !== 'string') continue;
          const read = live.get(part.id);
          calls.set(part.id,{path,read:read?.path === path && unpaged(part.arguments) ? read : undefined});
        }
      }
      if (message.role !== 'toolResult' || message.toolName !== 'read') continue;
      const id = message.toolCallId, call = calls.get(id);
      calls.delete(id);
      // A newer range, preview or otherwise ineligible result must not be
      // mistaken for the full version referenced by the following hunk.
      if (!call) { full.clear(); continue; }
      const {read} = call;
      if (!read) { full.delete(call.path); continue; }
      const part = message.content[0];
      if (message.isError || message.details != null || message.content.length !== 1 || part.type !== 'text' ||
          'structuredContent' in message || digest(part.text) !== read.hash) {
        full.delete(read.path);
        continue;
      }
      const previous = full.get(read.path);
      // Freeze the first decision. A missing/replaced base always fails open;
      // a later read cannot retroactively shorten an earlier request prefix.
      const first = read.base === undefined;
      const text = previous && (first || read.base === previous.id) && compact(previous.text,part.text);
      if (!previous || !text) {
        if (first) read.base = null;
        full.set(read.path,{id,text:part.text});
        continue;
      }
      if (first) {
        read.base = previous.id;
        saved(session,part.text,text);
      }
      changed ??= messages.slice();
      changed[i] = {...message,content:[{...part,text}]};
    }
    if (changed) return {messages:changed};
  });

  return (event:ToolResultEvent,ctx:ExtensionContext):void => {
    const current = ctx.sessionManager?.getSessionId();
    if (!current || !event.toolCallId || event.toolName !== 'read' || event.parentToolCallId !== undefined ||
        event.isError || event.details != null || event.content.length !== 1 || event.content[0].type !== 'text') return;
    const {path} = event.input, {text} = event.content[0];
    if (!previewPath(path) || !unpaged(event.input) || event.structuredContent !== text ||
        text.includes('\0') || Buffer.byteLength(text) < 2000 || readPreview(event)) return;
    if (current !== session) { reset(); session = current; }
    if (live.size >= 256) return;
    live.set(event.toolCallId,{path,hash:digest(text)});
  };
}
