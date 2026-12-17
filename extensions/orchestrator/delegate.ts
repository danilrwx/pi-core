import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';
import { parseTasks } from './graph.ts';

const short = Type.String({ minLength: 1, maxLength: 64 });
const agentId = Type.String({pattern:'^[A-Za-z0-9_-]{1,64}$',description:'Agent ID returned by a previous native delegation in this session.'});
const sectionLimit = (key:string) => key==='acceptance' || key==='approach' ? 2048 : 1024;
const section = (key:string, description:string) => Type.String({minLength:1,maxLength:sectionLimit(key),pattern:'\\S',description});
const taskBrief = Type.Object({
  acceptance: section('acceptance', 'State observable conditions for success. Specify the evidence for each condition.'),
  state: Type.Optional(section('state', 'List completed work, known failures and open questions.')),
  evidence: Type.Optional(section('evidence', 'Give relevant paths, revisions and report locations. Do not copy logs.')),
  constraints: Type.Optional(section('constraints', 'List exclusions and actions that must not repeat. Only access can grant external authority.')),
  approach: Type.Optional(section('approach', 'Suggest steps, skills, entry points and checks. Distinguish suggestions from requirements.')),
  failure: Type.Optional(section('failure', 'Specify safe diagnostics, stop conditions and decisions for the parent.')),
  deliverables: Type.Optional(section('deliverables', 'Specify the results and artifact paths to report.')),
},{additionalProperties:false,description:'Use for nontrivial work. Omit irrelevant sections. Do not duplicate shared context.'});
export type TaskBrief = Static<typeof taskBrief>;

export const delegation = Type.Object({
  context: Type.String({ minLength: 1, maxLength: 8192, description: 'Shared goal, constraints and relevant evidence only. No secrets or chat history.' }),
  access: Type.Optional(Type.Object({
    authorization: Type.Optional(Type.String({minLength:8,maxLength:2048,description:'For publish/infrastructure only: verbatim user instruction authorizing the requested work in this chat. No secrets.'})),
    publish: Type.Optional(Type.String({minLength:1,maxLength:512,description:'Exact authorized commit, repository, branch or MR operation.'})),
    infrastructure: Type.Optional(Type.String({minLength:1,maxLength:512,description:'Exact authorized environment, actions and restoration limits.'})),
  },{additionalProperties:false,description:'Native Pi batch. Use {} for local work. Worker/tester get trusted shell and direct edits; explorer/reviewer read only. No batch dialog in a trusted project. Omit for isolated snapshots.'})),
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
  worktree: Type.Optional(Type.String({minLength:1,maxLength:1024,description:'Native batch or scoped workers. Existing registered Git worktree of this repository, default current repository root. Native tasks may override this default.'})),
  close: Type.Optional(Type.Array(agentId,{minItems:1,maxItems:16,uniqueItems:true,description:'Close idle native agents by ID. Supply only context, tasks: [] and close.'})),
  checks: Type.Optional(Type.Array(Type.String({minLength:1,maxLength:512}), {minItems:1,maxItems:4,uniqueItems:true,
    description:'Workers only. After applying changes ask to run exact local checks: node --test test/file.test.ts or go test ./pkg.'})),
  tasks: Type.Array(Type.Object({
    id: short,
    agent: Type.Optional(agentId),
    worktree: Type.Optional(Type.String({minLength:1,maxLength:1024,description:'Local native tasks only. Existing registered Git worktree in this repository. Independent roots may run concurrently. No resume or external grants.'})),
    role: Type.Union([Type.Literal('explorer'), Type.Literal('reviewer'), Type.Literal('tester'), Type.Literal('worker')]),
    write: Type.Optional(Type.Array(Type.String({minLength:1,maxLength:512}),{minItems:1,maxItems:16,uniqueItems:true,
      description:'Worker only: exact clean or new files relative to the worktree root. Include tests. Never assign the same file twice.'})),
    goal: Type.String({ minLength: 1, maxLength: 2000, description:'State one objective in the user’s language. Include the main risk. Model selection uses this field.' }),
    brief: Type.Optional(taskBrief),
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
  if (args.close !== undefined) throw new Error('Close agents separately with context, tasks: [] and close only');
  if (!args.tasks.length) throw new Error('Expected 1 to 16 tasks or a valid continuation');
  // Keep the managed planner's flat graph schema and the progress panel free of task details.
  const briefs = new Map<string,TaskBrief>();
  const agents = new Map<string,string>();
  const worktrees = new Map<string,string>();
  const reused = new Set<string>();
  const graph = args.tasks.map(({brief,agent,worktree,...task}) => {
    if (agent !== undefined) {
      if (!args.access || typeof agent !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(agent) || reused.has(agent)) {
        throw new Error('Invalid or duplicate native agent ID');
      }
      reused.add(agent);
      agents.set(task.id,agent);
    }
    if (worktree !== undefined) {
      if (!args.access || args.resume !== undefined || args.access.publish !== undefined || args.access.infrastructure !== undefined) {
        throw new Error('Per-task worktrees require local native access without resume or external grants');
      }
      if (typeof worktree !== 'string' || !worktree.trim() || worktree.length > 1024 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(worktree)) {
        throw new Error('Invalid task worktree');
      }
      worktrees.set(task.id,worktree);
    }
    if (brief !== undefined) {
      if (!brief || !Object.hasOwn(brief,'acceptance') || Object.entries(brief).some(([key,value])=>{
        if (!Object.hasOwn(taskBrief.properties,key)) return true;
        return typeof value!=='string' || !value.trim() || value.includes('\0') || value.length > sectionLimit(key);
      })) {
        throw new Error('Invalid task brief. Supply nonempty acceptance criteria and valid sections.');
      }
      briefs.set(task.id,brief);
    }
    return {...task,dependsOn:task.dependsOn ?? [],write:task.write ?? []};
  });
  if (args.access !== undefined) {
    if (!args.access || args.resume || args.paths || args.source || args.commands || args.revision || args.checks || args.tasks.some(t=>t.write!==undefined)) {
      throw new Error('Native delegation takes context, tasks, access and optional worktree only. Never combine with snapshot grants.');
    }
    const tasks = parseTasks(JSON.stringify(graph),[],16,true);
    return {tasks, briefs, agents, worktrees, files:{} as Record<string,string>, brief:JSON.stringify({context:args.context}), write:[] as string[]};
  }
  if (args.revision && !args.paths?.length) throw new Error('revision requires repository paths');
  const write = args.tasks.flatMap(t => t.write ?? []);
  if (!write.length && (args.worktree !== undefined || args.checks !== undefined)) throw new Error('Worktree and checks require workers');
  if (write.length && (args.resume || args.source || args.commands?.length || args.revision)) throw new Error('Workers use worktree HEAD only. Separate implementation from review sources.');
  const tasks = parseTasks(JSON.stringify(graph), write, 16);
  const files = attachments(ctx, args.commands ?? []);
  const brief = JSON.stringify({context:args.context, repository:args.paths && {paths:args.paths,revision:args.revision ?? (args.source ? 'source head' : 'HEAD')}, files:Object.keys(files).map((path,i) => ({path, bytes:Buffer.byteLength(files[path]), command:args.commands![i]}))});
  return {tasks, briefs, agents, worktrees, files, brief, write};
}

type Args = Static<typeof delegation>;
type Finding = {id:string; summary:string; evidence?:import('./team.ts').NativeEvidence};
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
    // Only a local decision can continue under the existing user mandate. Never replay
    // a batch that was allowed to publish or interact with infrastructure.
    if (args.close !== undefined || args.access?.publish || args.access?.infrastructure || args.tasks.some(task=>task.worktree !== undefined)) return;
    const kind = args.access ? 'needs_decision' : 'blocked';
    if (args.resume || until <= Date.now() || !issues.some(i=>i.status===kind && i.required) ||
        issues.some(i=>i.status!=='skipped' && !(i.status===kind && i.required))) return;
    const id = randomUUID();
    pending.set(session,{id,call,route,until,findings,issues,monitor,hashes:fingerprints(files), args:structuredClone(args)});
    const timer = setTimeout(()=>{if (pending.get(session)?.id===id) pending.delete(session);},until-Date.now());
    timer.unref();
    return id;
  }
  function take(ctx:ExtensionContext, args:Args, route:string) {
    const session = ctx.sessionManager.getSessionId();
    const old = pending.get(session);
    if (!args.resume) { pending.delete(session); return; }
    if (args.close !== undefined || args.access !== undefined || args.worktree !== undefined || args.checks !== undefined) throw new Error('Cannot add workers on continuation');
    if (args.source) throw new Error('Cannot change the source on continuation');
    if (!old || old.id!==args.resume || old.route!==route || old.until<=Date.now() || args.tasks.length) throw new Error('Invalid or expired delegation continuation');
    const last = ctx.sessionManager.getBranch().findLast(e=>e.type==='message' && (e.message.role==='user' ||
      (e.message.role==='toolResult' && e.message.toolName==='delegate')));
    if (last?.type!=='message' || last.message.role!=='toolResult' || last.message.toolCallId!==old.call || last.message.isError) throw new Error('Continuation outside original request');
    const native = !!old.args.access;
    if (native && (args.paths || args.commands || args.revision || !args.context.trim())) throw new Error('Only a parent decision is allowed on native continuation');
    const paths = [...new Set([...(old.args.paths??[]),...(args.paths??[])])];
    const commands = [...new Set([...(old.args.commands??[]),...(args.commands??[])])];
    if (!native && paths.length<=(old.args.paths?.length??0) && commands.length<=(old.args.commands?.length??0)) throw new Error('New evidence required for continuation');
    if (old.args.revision && args.revision && args.revision.toLowerCase()!==old.args.revision) throw new Error('Changed repository revision');
    const done = new Set(old.findings.map(f=>f.id));
    const tasks = old.args.tasks.filter(t=>!done.has(t.id)).map(t=>({...t,dependsOn:t.dependsOn?.filter(id=>!done.has(id))}));
    pending.delete(session);
    function verify(files:Record<string,string>, candidates:string[] = []) {
      if (native) return;
      const hashes = fingerprints(files);
      if (old!.hashes.some((hash,i)=>hash!==hashes[i])) throw new Error('Original attachment changed');
      const expanded = candidates.some(path=>!old!.args.paths?.some(scope=>path===scope || path.startsWith(scope+'/')));
      if (!expanded && hashes.every(hash=>old!.hashes.includes(hash))) throw new Error('No new evidence in scope or attachments');
    }
    return {verify,monitor:old.monitor,until:old.until, findings:old.findings, previous:{context:old.args.context, findings:old.findings.map(({id,summary,evidence})=>({id,summary,evidence})), issues:old.issues},
      args:native ? {...old.args,tasks,context:args.context} : {...args,tasks,commands,paths:paths.length ? paths : undefined,revision:old.args.revision ?? args.revision}};
  }
  return {offer,take,clear:(session:string)=>pending.delete(session)};
}
