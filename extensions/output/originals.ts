import { releasedOutput } from './release.ts';
import { randomUUID } from 'node:crypto';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';

const ttl = 30 * 60_000;
const capacity = 12;
const maxBytes = 12 * 1024;
type Item = {failed:boolean; session:string | object; call:string; tool:string; text:string; timer:NodeJS.Timeout; expires:number};

// A handle is not a path or a capability: model access also requires the
// original tool result to remain visible in the current session projection.
export function originalStore() {
  const items = new Map<string,Item>();
  function drop(id:string) {
    clearTimeout(items.get(id)?.timer);
    items.delete(id);
  }
  function get(id:string, session:string | object) {
    const item = items.get(id);
    if (!item || item.session !== session) return;
    if (Date.now() >= item.expires) { drop(id); return; }
    return item;
  }
  function save(session:string | object, call:string, text:string, tool:'bash'|'codemode'='bash', failed=false) {
    if (items.size >= capacity) drop(items.keys().next().value!);
    const id = randomUUID();
    const timer = setTimeout(() => drop(id),ttl).unref();
    items.set(id,{failed,session,call,tool,text,timer,expires:Date.now()+ttl});
    return id;
  }
  return {get,save,clear() { for (const id of items.keys()) drop(id); }};
}

const parameters = Type.Object({
  id: Type.String({minLength:36,maxLength:36}),
  start: Type.Optional(Type.Integer({minimum:1,description:'First line (1-based)'})),
  limit: Type.Optional(Type.Integer({minimum:1,maximum:100,description:'Lines or matches; default 40'})),
  search: Type.Optional(Type.String({minLength:1,maxLength:256,description:'Case-sensitive literal, not a regex'})),
  column: Type.Optional(Type.Integer({minimum:1,description:'Resume a long first line at this 1-based Unicode column'})),
}, {additionalProperties:false});

function page(text:string, {start=1,limit=40,search,column=1}:Static<typeof parameters>) {
  const lines = text.split('\n');
  if (!Number.isSafeInteger(start) || start < 1 || start > lines.length || !Number.isSafeInteger(column) || column < 1 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      (search !== undefined && (!search || search.length > 256 || /[\r\n]/.test(search)))) throw new Error('Invalid output range or search.');
  const result:string[] = [];
  let remaining = maxBytes - 128;
  for (let n=start; n<=lines.length; n++) {
    const line = lines[n-1];
    if (search && !line.includes(search)) continue;
    if (result.length >= limit || remaining < 32) return result.join('\n') + `\n[Continue: start=${n}]`;
    const prefix = `${n}: `;
    remaining -= prefix.length + 1;
    const offset = n === start ? column-1 : 0;
    if (offset > 0 && offset >= Array.from(line).length) throw new Error('Invalid output column.');
    let body = '', pos = 0;
    for (const ch of line) {
      if (++pos <= offset) continue;
      remaining -= Buffer.byteLength(ch);
      if (remaining < 0) return [...result,prefix+body,`[Continue: start=${n} column=${pos}]`].join('\n');
      body += ch;
    }
    result.push(prefix+body);
  }
  return result.join('\n') || 'No matching lines.';
}

export function installOriginals(pi:ExtensionAPI, store:ReturnType<typeof originalStore>) {
  pi.on('session_shutdown', () => store.clear());
  pi.registerTool({
    name:'output_read', label:'Read original output', exposure:'model-only', defaultActive:false,
    description:'Read numbered lines or search the original of a condensed Bash result by ID. Never reruns the command. Repeat search when paging.',
    parameters,
    async execute(_call,params,signal,_update,ctx) {
      signal?.throwIfAborted();
      const item = store.get(params.id,ctx.sessionManager.getSessionId());
      if (!item && pi.getActiveTools().includes('bash')) {
        const text = releasedOutput(ctx.sessionManager.buildSessionProjection().entries ?? [], params.id);
        if (text !== undefined) return {content:[{type:'text',text:page(text,params)}],details:{}};
      }
      if (!item?.call || !pi.getActiveTools().includes('bash') || !pi.getActiveTools().includes(item.tool) ||
          !ctx.sessionManager.buildSessionProjection().messages.some(m =>
        m.role === 'toolResult' && m.toolName === item.tool && m.toolCallId === item.call && !!m.isError === item.failed &&
        m.content.some(p => p.type === 'text' && p.text.includes(`[output_read: ${params.id}]`)))) {
        throw new Error('Original unavailable or expired.');
      }
      return {content:[{type:'text',text:page(item.text,params)}],details:{}};
    },
  });
}
