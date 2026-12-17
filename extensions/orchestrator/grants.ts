import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { Task } from './graph.ts';
import { registeredWorktree } from './worktree.ts';

type Access = { publish?: string; infrastructure?: string; authorization?: string };
const controls = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

function validate(value:string, max:number, multiline=false) {
  if (typeof value !== 'string' || value.length > max || !value.trim() || (!multiline && controls.test(value))) {
    throw new Error('Invalid or oversized native delegation field');
  }
}

// A quote establishes provenance, not intent. The parent must still check scope and later refusals.
function userSaid(ctx:ExtensionContext, quote:string) {
  return ctx.sessionManager.getBranch().some(entry=>{
    if (entry.type!=='message' || entry.message.role!=='user') return false;
    const content=entry.message.content;
    return typeof content==='string' ? content.includes(quote) : content.some(part=>part.type==='text' && part.text.includes(quote));
  });
}

// External scopes belong to one task each, not to all writable sessions.
export function nativeAssignments(tasks:Task[], access:Access) {
  const workers = tasks.filter(t=>t.role==='worker');
  const testers = tasks.filter(t=>t.role==='tester');
  const scopes = new Map<string,{publish?:string; infrastructure?:string}>();
  if (access.publish) {
    if (workers.length!==1) throw new Error('Assign publication to exactly one worker. Separate unrelated changes into different batches.');
    scopes.set(workers[0].id,{publish:access.publish});
  }
  if (access.infrastructure) {
    const candidates = testers.length || access.publish ? testers : workers;
    if (candidates.length!==1) throw new Error('Assign infrastructure to one tester. Keep setup, checks and restoration together.');
    const owner = candidates[0];
    if (access.publish && !owner.dependsOn.includes(workers[0].id)) {
      throw new Error('The infrastructure tester must depend directly on the publishing worker to receive the candidate revision.');
    }
    scopes.set(owner.id,{infrastructure:access.infrastructure});
  }
  return scopes;
}

export async function nativeWorktree(ctx:ExtensionContext, worktree:string|undefined, tasks:Task[], access:Access,
  signal:AbortSignal) {
  signal.throwIfAborted();
  if (!ctx.hasUI || ctx.mode!=='tui') throw new Error('Native agents require an interactive session');
  if (ctx.isProjectTrusted?.() !== true) throw new Error('Native agents require a trusted project');
  if (worktree !== undefined) validate(worktree,1024);
  if (!access || typeof access !== 'object' || ![Object.prototype,null].includes(Object.getPrototypeOf(access)) ||
      Reflect.ownKeys(access).some(key => (key !== 'publish' && key !== 'infrastructure' && key !== 'authorization') || !('value' in Object.getOwnPropertyDescriptor(access,key)!))) {
    throw new Error('Invalid native access request');
  }
  // Task roles, IDs, count and dependencies were validated by parseTasks.
  const external = access.publish !== undefined || access.infrastructure !== undefined;
  if (external) {
    if (!tasks.some(t=>t.role==='worker' || t.role==='tester')) throw new Error('Read-only roles cannot request elevated access');
    if (access.publish !== undefined) validate(access.publish,512);
    if (access.infrastructure !== undefined) validate(access.infrastructure,512);
    const quote = access.authorization?.trim();
    if (!quote || quote.length<8 || quote.length>2048 || !userSaid(ctx,quote)) {
      throw new Error('No matching user instruction for external access. Supply access.authorization from a user message in this branch. If scope is unclear, ask the user in chat before proceeding. No agents started.');
    }
  } else if (access.authorization !== undefined) throw new Error('Unexpected authorization for local work');
  return registeredWorktree(ctx.cwd,worktree,signal);
}

// Validate the full batch before dispatch. Compare canonical roots, not caller spellings, in the scheduler.
export async function nativeWorktrees(ctx:ExtensionContext, worktree:string|undefined, tasks:Task[], access:Access,
  signal:AbortSignal, worktrees:ReadonlyMap<string,string>) {
  signal.throwIfAborted();
  if (worktrees.size && (access.publish !== undefined || access.infrastructure !== undefined)) {
    throw new Error('Per-task worktrees cannot be combined with external access');
  }
  const requests = new Map(worktrees);
  for (const [id,path] of requests) {
    if (!tasks.some(task=>task.id===id)) throw new Error('Unknown worktree task');
    validate(path,1024);
  }
  const base = await nativeWorktree(ctx,worktree,tasks,access,signal);
  const checked = new Map([[worktree,base]]);
  const trees = new Map<string,typeof base>();
  for (const task of tasks) {
    const path = requests.get(task.id) ?? worktree;
    let tree = checked.get(path);
    if (!tree) {
      tree = await registeredWorktree(ctx.cwd,path,signal);
      checked.set(path,tree);
    }
    trees.set(task.id,tree);
  }
  return trees;
}
