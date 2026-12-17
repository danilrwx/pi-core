import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { runChecks, validateChecks } from './checks.ts';
import { workerScope } from './worktree.ts';

// A grant belongs to one batch, one Git checkout and one set of exact files.
// A model cannot grant access, confirm test execution, or resume a write batch.
export async function prepareWorkers(ctx: ExtensionContext, worktree: string | undefined, write: string[],
  checks: string[] | undefined, preset: string, signal: AbortSignal) {
  if (!ctx.hasUI) throw new Error('Workers require interactive approval. Do not edit directly.');
  if (checks !== undefined) validateChecks(checks);
  const scope = await workerScope(ctx.cwd,worktree,write,signal);
  if (/[\p{Cc}\p{Cf}]/u.test(scope.root+preset)) throw new Error('Invalid worktree or model name');
  const files = write.map(path => (Object.hasOwn(scope.files,path) ? 'Edit ' : 'Create ')+path);
  const approved = await ctx.ui.confirm('Allow delegated changes?',[
    scope.root, 'HEAD '+scope.head, 'Share these files with agents ('+preset+') and apply their changes if all tasks finish:',
    ...files, 'No commit. Tests require separate approval.'
  ].join('\n'),{signal});
  signal.throwIfAborted();
  if (!approved) throw new Error('Worker access not approved. Stop. Do not retry or edit directly.');
  async function finish(staged: Map<string,string>, stop: AbortSignal) {
    const result: {worktree:string; applied:string[]; checks?:Awaited<ReturnType<typeof runChecks>>; reason?:string} = {worktree:scope.root, applied:[]};
    if (!staged.size) return {...result,reason:'No worker edits staged'};
    try {
      result.applied = await scope.apply(staged,stop);
    } catch (error) {
      result.reason = 'Could not apply worker changes. Inspect the worktree before retrying. '+(error instanceof Error ? error.message : '');
      return result;
    }
    if (!checks?.length) return result;
    try {
      stop.throwIfAborted();
      if (!await ctx.ui.confirm('Run tests in this trusted worktree?',[
        scope.root,'These tests can execute arbitrary code as your user. They are not sandboxed.',
        'Changed: '+result.applied.join(', '),...checks
      ].join('\n'),{signal:stop})) {
        result.reason='Changes applied. Tests not approved. Do not retry.';
        return result;
      }
      result.checks = await runChecks(scope.root,checks,stop);
      if (result.checks.length!==checks.length || result.checks.some(c=>!c.ok)) result.reason='Changes applied. Local checks did not pass.';
    } catch {
      result.reason='Changes applied. Local checks could not finish. Inspect the worktree before retrying.';
    }
    return result;
  }
  return {root:scope.root,head:scope.head,files:scope.files,finish};
}
