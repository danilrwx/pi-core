import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';
import { parseTasks } from './graph.ts';

const short = Type.String({ minLength: 1, maxLength: 64 });
export const delegation = Type.Object({
  context: Type.String({ minLength: 1, maxLength: 8192, description: 'Shared goal, constraints and relevant evidence only. No secrets or chat history.' }),
  source: Type.Optional(Type.Object({
    mr:Type.Optional(Type.Integer({minimum:1})), base:Type.Optional(Type.String({maxLength:64})), head:Type.Optional(Type.String({maxLength:64})),
  },{additionalProperties:false,description:'Collect a shared patch once: {mr: numeric GitLab IID in this project} with UI confirmation, OR {base,head} full local commit hashes. Omit on resume.'})),
  resume: Type.Optional(Type.String({description:'One-use continuation ID returned by delegate. Supply tasks: [] and new evidence for blocked checks only.'})),
  paths: Type.Optional(Type.Array(Type.String({minLength:1,maxLength:512}), {minItems:1,maxItems:16,uniqueItems:true,
    description:'Narrow repository-relative files or directories for read-only access to committed code only. Never include secrets or unrelated paths.'})),
  revision: Type.Optional(Type.String({pattern:'^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$',description:'Full local commit for paths; defaults to HEAD. For MR code use the verified MR head SHA, not an unrelated checkout.'})),
  commands: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 2048 }), {
    maxItems: 4, uniqueItems: true, description: 'Exact successful bash commands since the latest user message only. For a diff from an earlier turn omit commands and use source instead.',
  })),
  tasks: Type.Array(Type.Object({
    id: short,
    role: Type.Union([Type.Literal('explorer'), Type.Literal('reviewer'), Type.Literal('tester')]),
    goal: Type.String({ minLength: 1, maxLength: 2000 }),
    dependsOn: Type.Optional(Type.Array(short, { maxItems: 15 })),
  }, { additionalProperties: false }), { minItems: 0, maxItems: 16 }),
}, { additionalProperties: false });

type BashOutput = {text:string; details?:unknown; timestamp?:number};
const maxBytes = 4 * 1024 * 1024;

// A path printed by a command is never authority to read a file. Only accept Pi's
// own private log, with the recorded byte count and tail, for this tool result.
function completeOutput(output: BashOutput) {
  const d = output.details as {partial?:boolean; fullOutputPath?:string; truncation?:{truncated:boolean; totalBytes:number; content:string}} | undefined;
  if (d?.partial) return;
  if (!d?.truncation?.truncated) return Buffer.byteLength(output.text) <= 65536 && !d?.fullOutputPath ? output.text : undefined;
  const {content, totalBytes} = d.truncation;
  const path = d.fullOutputPath;
  if (!path || typeof path !== 'string' || path !== join(tmpdir(),basename(path)) || !/^pi-bash-[0-9a-f]{16}\.log$/.test(basename(path)) ||
      !Number.isSafeInteger(totalBytes) || totalBytes < 1 || totalBytes > maxBytes || typeof content !== 'string' || !content ||
      !output.text.includes(path) || !output.text.includes(content)) return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || stat.mode & 0o077 || stat.size !== totalBytes ||
        !Number.isFinite(output.timestamp) || stat.mtimeMs > output.timestamp! + 1000) return;
    const bytes = Buffer.alloc(totalBytes);
    if (readSync(fd,bytes,0,totalBytes,0) !== totalBytes || fstatSync(fd).mtimeMs !== stat.mtimeMs) return;
    const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    if (text.endsWith(content) || text.endsWith(content+'\n') || text.endsWith(content+'\r\n')) return text;
  } finally { closeSync(fd); }
}

// Reference only explicit, successful bash results since the last user message.
// Never run a command, expose tool details, or fall back to an older matching result.
function attachments(ctx: ExtensionContext, commands: string[]) {
  const files: Record<string, string> = {};
  if (!commands.length) return files;
  const branch = ctx.sessionManager.getBranch();
  const selected = new Map<string, BashOutput | undefined>();
  const outputs = new Map<string, BashOutput>();
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry.type !== 'message') continue;
    const msg = entry.message;
    if (msg.role === 'user') break;
    if (msg.role === 'toolResult' && msg.toolName === 'bash' && !msg.isError) {
      outputs.set(msg.toolCallId, {text:msg.content.map(c => c.type === 'text' ? c.text : '').join('\n'), details:msg.details, timestamp:msg.timestamp});
    }
    if (msg.role !== 'assistant') continue;
    for (const call of [...msg.content].reverse()) {
      if (call.type !== 'toolCall' || call.name !== 'bash') continue;
      const command = call.arguments.command;
      if (typeof command === 'string' && commands.includes(command) && !selected.has(command)) {
        selected.set(command, outputs.get(call.id));
      }
      outputs.delete(call.id);
    }
  }
  for (const [i, command] of commands.entries()) {
    if (!selected.has(command)) {
      const hint = /^glab mr diff [1-9]\d*$/.test(command)
        ? ' For this MR use source:{base,head} with verified local commits or source:{mr:IID} with confirmation. For code alone use paths and revision.' : '';
      throw new Error(`No matching bash result ${i+1} since the latest user message. No agents started. Omit the missing command.${hint}`);
    }
    const output = selected.get(command);
    let text: string | undefined;
    try { if (output) text = completeOutput(output); } catch { /* Missing or unverifiable log: never substitute the preview. */ }
    if (!text?.trim() || /[\0\p{Cs}]/u.test(text)) {
      throw new Error(`Failed, incomplete or oversized bash result ${i+1}. Provide a complete, focused excerpt or scoped repository paths instead.`);
    }
    files[`result-${i+1}.txt`] = text;
  }
  return files;
}

export function prepareDelegation(ctx: ExtensionContext, args: Static<typeof delegation>) {
  if (!args.context.trim() || args.context.length > 8192 || (args.commands?.length ?? 0) > 4) throw new Error('Invalid delegation context');
  if (!args.tasks.length) throw new Error('Expected 1 to 16 tasks or a valid continuation');
  if (args.revision && !args.paths?.length) throw new Error('revision requires repository paths');
  const tasks = parseTasks(JSON.stringify(args.tasks.map(t => ({...t, dependsOn:t.dependsOn ?? [], write:[]}))), [], 16);
  const files = attachments(ctx, args.commands ?? []);
  const brief = JSON.stringify({context:args.context, repository:args.paths && {paths:args.paths,revision:args.revision ?? (args.source ? 'source head' : 'HEAD')}, files:Object.keys(files).map((path,i) => ({path, bytes:Buffer.byteLength(files[path]), command:args.commands![i]}))});
  return {tasks, files, brief};
}

type Args = Static<typeof delegation>;
type Finding = {id:string; summary:string};
type Issue = {id:string; status:string; reason:string; required?:string};

// One short-lived continuation per session. Never replay a command or a model
// failure. The parent must explicitly grant new evidence for a missing input.
function fingerprints(files: Record<string,string>) {
  return Object.values(files).map(text=>createHash('sha256').update(text).digest('hex'));
}
export function continuations<T>() {
  const pending = new Map<string, {id:string; call:string; monitor:T; hashes:string[]; args:Args; route:string; until:number; findings:Finding[]; issues:Issue[]}>();
  function offer(session:string, call:string, args:Args, route:string, until:number, findings:Finding[], issues:Issue[], monitor:T, files:Record<string,string>) {
    pending.delete(session);
    if (args.resume || until <= Date.now() || !issues.some(i=>i.status==='blocked' && i.required) ||
        issues.some(i=>i.status!=='skipped' && !(i.status==='blocked' && i.required))) return;
    const id = randomUUID();
    pending.set(session,{id,call,args,route,until,findings,issues,monitor,hashes:fingerprints(files)});
    const timer = setTimeout(()=>{if (pending.get(session)?.id===id) pending.delete(session);},until-Date.now());
    timer.unref();
    return id;
  }
  function take(ctx:ExtensionContext, args:Args, route:string) {
    const session = ctx.sessionManager.getSessionId();
    const old = pending.get(session);
    if (!args.resume) { pending.delete(session); return; }
    if (args.source) throw new Error('Cannot change the source on continuation');
    if (!old || old.id!==args.resume || old.route!==route || old.until<=Date.now() || args.tasks.length) throw new Error('Invalid or expired delegation continuation');
    const last = ctx.sessionManager.getBranch().findLast(e=>e.type==='message' && (e.message.role==='user' ||
      (e.message.role==='toolResult' && e.message.toolName==='delegate')));
    if (last?.type!=='message' || last.message.role!=='toolResult' || last.message.toolCallId!==old.call || last.message.isError) throw new Error('Continuation outside original request');
    const paths = [...new Set([...(old.args.paths??[]),...(args.paths??[])])];
    const commands = [...new Set([...(old.args.commands??[]),...(args.commands??[])])];
    if (paths.length<=(old.args.paths?.length??0) && commands.length<=(old.args.commands?.length??0)) throw new Error('New evidence required for continuation');
    if (old.args.revision && args.revision && args.revision.toLowerCase()!==old.args.revision) throw new Error('Changed repository revision');
    const done = new Set(old.findings.map(f=>f.id));
    const tasks = old.args.tasks.filter(t=>!done.has(t.id)).map(t=>({...t,dependsOn:t.dependsOn?.filter(id=>!done.has(id))}));
    pending.delete(session);
    function verify(files:Record<string,string>, candidates:string[] = []) {
      const hashes = fingerprints(files);
      if (old!.hashes.some((hash,i)=>hash!==hashes[i])) throw new Error('Original attachment changed');
      const expanded = candidates.some(path=>!old!.args.paths?.some(scope=>path===scope || path.startsWith(scope+'/')));
      if (!expanded && hashes.every(hash=>old!.hashes.includes(hash))) throw new Error('No new evidence in scope or attachments');
    }
    return {verify,monitor:old.monitor,until:old.until, findings:old.findings, previous:{context:old.args.context, findings:old.findings.map(({id,summary})=>({id,summary})), issues:old.issues},
      args:{...args,tasks,commands,paths:paths.length ? paths : undefined,revision:old.args.revision ?? args.revision}};
  }
  return {offer,take,clear:(session:string)=>pending.delete(session)};
}
