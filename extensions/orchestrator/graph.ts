export type Task = {
  id: string;
  role: 'explorer' | 'reviewer' | 'worker' | 'tester';
  goal: string;
  dependsOn: string[];
  write: string[];
};

const fields = ['id', 'role', 'goal', 'dependsOn', 'write'];
const roles = new Set<Task['role']>(['explorer', 'reviewer', 'worker', 'tester']);
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);

export function parseTasks(reply: string, writable: string[], max = 8, native = false): Task[] {
  if (!Number.isSafeInteger(max) || max < 1) throw new Error('Invalid task limit');
  const tasks: Task[] = JSON.parse(reply);
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > max) throw new Error(`Expected 1 to ${max} tasks`);
  const byId = new Map<string, Task>();
  const unclaimed = new Set(writable);
  for (const task of tasks) {
    if (!task || typeof task !== 'object' || Object.keys(task).length !== fields.length ||
        !fields.every(key => Object.hasOwn(task, key))) throw new Error('Invalid task fields');
    const { id, role, goal, dependsOn, write } = task;
    if (!validId(id) || byId.has(id)) throw new Error('Invalid or duplicate task id');
    if (!roles.has(role)) throw new Error('Invalid task role');
    if (typeof goal !== 'string' || !goal.trim() || goal.length > 2000 || goal.includes('\0')) throw new Error('Invalid task goal');
    if (!Array.isArray(dependsOn) || !dependsOn.every(validId) || new Set(dependsOn).size !== dependsOn.length) {
      throw new Error('Invalid or duplicate dependency');
    }
    if (!Array.isArray(write) || (native ? write.length !== 0 : (role === 'worker') !== (write.length > 0))) throw new Error('Invalid write assignment');
    for (const path of write) {
      if (typeof path !== 'string' || !unclaimed.delete(path)) throw new Error('Unauthorized or duplicate write path');
    }
    byId.set(id, task);
  }
  // JSON.parse keeps the last duplicate key. In this flat schema only field separators can be unquoted colons.
  const separators = reply.replace(/"(?:[^"\\]|\\.)*"/g, '').match(/:/g);
  if (separators?.length !== tasks.length * fields.length) throw new Error('Duplicate task field');
  if (unclaimed.size) throw new Error('Missing owner for writable path');

  const visited = new Set<string>();
  const visiting = new Set<string>();
  function visit(id: string) {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error('Task dependency cycle');
    const task = byId.get(id);
    if (!task) throw new Error('Missing task dependency');
    visiting.add(id);
    for (const dependency of task.dependsOn) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of byId.keys()) visit(id);
  return tasks;
}

export async function runTasks<T>(tasks: Task[], run: (task: Task, dependencies: Map<string, T>, signal: AbortSignal) => Promise<T>,
  signal: AbortSignal, concurrency = 3,
  isolated?: { failed(task: Task, error: unknown): void; skipped(task: Task, dependency: string): void },
  rootKey?: (task: Task) => string | undefined,
): Promise<Map<string, T>> {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > (isolated ? 5 : 3)) throw new Error('Invalid agent concurrency');
  const failure = new AbortController();
  const stop = AbortSignal.any([signal, failure.signal]);
  const results = new Map<string, T>();
  const pending = new Set(tasks);
  const running = new Set<Promise<void>>();
  // Resolve every key before starting work. An omitted key leaves snapshot tasks independent.
  const roots = new Map(tasks.map(task => [task, rootKey?.(task)]));
  const busy = new Set<string>();

  // A dependent cannot have started before its failed prerequisite finished.
  function skipDependents(id: string) {
    if (!isolated) return;
    for (const task of pending) {
      if (!task.dependsOn.includes(id)) continue;
      pending.delete(task);
      isolated.skipped(task, id);
      skipDependents(task.id);
    }
  }

  async function execute(task: Task) {
    try {
      const dependencies = new Map(task.dependsOn.map(id => [id, results.get(id)!]));
      const result = await run(task, dependencies, stop);
      if (!stop.aborted) results.set(task.id, result);
    } catch (error) {
      if (!isolated) failure.abort(error);
      else if (!stop.aborted) {
        isolated.failed(task, error);
        skipDependents(task.id);
      }
    }
  }

  // Recheck readiness after each completion, not after a whole batch.
  while (pending.size && !stop.aborted) {
    for (const task of pending) {
      if (running.size >= concurrency || stop.aborted) break;
      if (!task.dependsOn.every(id => results.has(id))) continue;
      const root = roots.get(task);
      if (root !== undefined && busy.has(root)) continue;
      if (root !== undefined) busy.add(root);
      pending.delete(task);
      const work = execute(task).finally(() => {
        running.delete(work);
        if (root !== undefined) busy.delete(root);
      });
      running.add(work);
    }
    if (!running.size) throw new Error('Unresolvable task dependencies');
    await Promise.race(running);
  }
  await Promise.all(running);
  // Delegation retains completed findings on cancellation; managed work is atomic.
  if (!isolated) stop.throwIfAborted();
  return results;
}
