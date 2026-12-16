import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTasks, runTasks, type Task } from '../extensions/orchestrator/graph.ts';

const task = (id: string, dependsOn: string[] = []): Task => ({
  id, role: 'explorer', goal: `Inspect: "${id}"`, dependsOn, write: [],
});
const parse = (input: unknown, writable: string[] = []) => parseTasks(JSON.stringify(input), writable);
const signal = () => new AbortController().signal;

test('strict JSON, exact fields, bounded graph, IDs and goals', () => {
  const one = task('a_1-b');
  const eight = Array.from({length: 8}, (_, i) => task(`t${i}`));
  assert.deepEqual(parse(eight), eight);
  assert.deepEqual(parse([one]), [one]);
  for (const input of [[], [...eight, one], one, null, [null], ['a'], [{...one, extra: true}],
    [{...one, write: undefined}], [{...one, role: 'manager'}], [{...one, dependsOn: 'a'}],
    [{...one, write: null}], [{...one, dependsOn: [1]}], [one, one]]) assert.throws(() => parse(input));
  for (const id of ['', 'a/b', 'a b', 'x'.repeat(65), 1]) assert.throws(() => parse([{...one, id}]));
  for (const goal of ['  ', 'a\0b', 'x'.repeat(2001), false]) assert.throws(() => parse([{...one, goal}]));
  const json = JSON.stringify([one]);
  for (const reply of ['```json\n' + json + '\n```', json + ' text', json.replace('{', '{"id":"other",')]) {
    assert.throws(() => parseTasks(reply, []));
  }
});

test('forward edges are valid but missing, repeated and cyclic dependencies are not', () => {
  const valid = [task('end', ['a', 'b']), task('a', ['root']), task('b', ['root']), task('root')];
  assert.deepEqual(parse(valid), valid);
  assert.throws(() => parse([task('a', ['b'])]), /Missing/);
  assert.throws(() => parse([task('a'), task('b', ['a', 'a'])]), /duplicate/);
  assert.throws(() => parse([task('a', ['a'])]), /cycle/);
  assert.throws(() => parse([task('ok'), task('a', ['b']), task('b', ['c']), task('c', ['a'])]), /cycle/);
});

test('only workers own writes and each writable path has exactly one owner', () => {
  const worker = (id: string, ...write: string[]) => ({...task(id), role: 'worker', write});
  const writable = ['a', 'b', 'c'];
  const tasks = [worker('w1', 'c', 'a'), worker('w2', 'b'), {...task('check', ['w1', 'w2']), role: 'tester'}];
  assert.deepEqual(parse(tasks, writable), tasks);
  assert.deepEqual(writable, ['a', 'b', 'c']);
  for (const role of ['explorer', 'reviewer', 'tester']) {
    assert.throws(() => parse([{...worker('w', 'a'), role}], ['a']));
    assert.equal(parse([{...task('q'), role}])[0].role, role);
  }
  assert.throws(() => parse([worker('w')]));
  assert.throws(() => parse([worker('w', 'a')]));
  assert.throws(() => parse([task('q')], ['a']));
  assert.throws(() => parse([worker('w', 'a')], writable));
  assert.throws(() => parse([worker('w', 'a', 'a')], ['a']));
  assert.throws(() => parse([worker('x', 'a'), worker('y', 'a')], ['a']));
  assert.throws(() => parse([worker('w', 'a', 'b', 'c', 'd')], writable));
});

test('runs at most three tasks and dispatches newly ready work without a batch barrier', {timeout: 2000}, async () => {
  const tasks = [task('join', ['left', 'right']), task('left', ['root']), task('right', ['root']),
    task('root'), task('slow'), task('slower'), task('extra')];
  const gates = new Map(tasks.map(t => [t.id, Promise.withResolvers<void>()]));
  const started = new Map(tasks.map(t => [t.id, Promise.withResolvers<void>()]));
  const seen = new Map<string, Map<string, string | undefined>>();
  let active = 0, peak = 0;
  const done = runTasks<string | undefined>(tasks, async ({id}, deps) => {
    peak = Math.max(peak, ++active);
    seen.set(id, deps);
    started.get(id)!.resolve();
    await gates.get(id)!.promise;
    active--;
    return id === 'root' ? undefined : id;
  }, signal());
  assert.deepEqual([...seen.keys()], ['root', 'slow', 'slower']);
  gates.get('root')!.resolve();
  await started.get('left')!.promise;
  assert.deepEqual([...seen.get('left')!], [['root', undefined]]);
  gates.get('left')!.resolve();
  await started.get('right')!.promise;
  assert.equal(seen.has('join'), false);
  gates.get('right')!.resolve();
  await started.get('join')!.promise;
  assert.deepEqual([...seen.get('join')!], [['left', 'left'], ['right', 'right']]);
  for (const gate of gates.values()) gate.resolve();
  const results = await done;
  assert.equal(peak, 3);
  assert.equal(active, 0);
  assert.equal(results.size, tasks.length);
  assert.equal(results.get('join'), 'join');
});

test('first error cancels siblings, waits for cleanup and never retries or starts more work', async () => {
  const first = new Error('test failed');
  const started: string[] = [];
  const cleaned: string[] = [];
  const caller = signal();
  const done = runTasks([task('a'), task('b'), task('c'), task('d'), task('e', ['b'])], async ({id}, _, stop) => {
    started.push(id);
    if (id === 'a') throw first;
    await new Promise<void>(resolve => stop.addEventListener('abort', () => resolve(), {once: true}));
    await new Promise<void>(resolve => setImmediate(resolve));
    cleaned.push(id);
    if (id === 'b') throw new Error('secondary failure');
  }, caller);
  await assert.rejects(done, error => error === first);
  assert.equal(caller.aborted, false);
  assert.deepEqual(started, ['a', 'b', 'c']);
  assert.deepEqual(cleaned.sort(), ['b', 'c']);
});

test('external cancellation before and during execution, then an independent invocation', async () => {
  const tasks = [task('a'), task('b', ['a'])];
  const controller = new AbortController();
  const reason = new Error('stop');
  const calls: string[] = [];
  const run = async ({id}: Task, _: Map<string, string>, stop: AbortSignal) => {
    calls.push(id);
    await new Promise<void>(resolve => stop.addEventListener('abort', () => resolve(), {once: true}));
    return id;
  };
  const done = runTasks(tasks, run, controller.signal);
  controller.abort(reason);
  await assert.rejects(done, error => error === reason);
  await assert.rejects(runTasks(tasks, run, controller.signal), error => error === reason);
  assert.deepEqual(calls, ['a']);
  const results = await runTasks(tasks, async ({id}) => id, signal());
  assert.deepEqual([...results], [['a', 'a'], ['b', 'b']]);
});


test('session limits constrain independent agents without changing the graph', async () => {
  for (const limit of [1,2]) {
    let peak = 0, active = 0;
    const result = await runTasks([task('a'),task('b'),task('c')],async t=>{
      peak = Math.max(peak,++active);
      await new Promise(resolve=>setImmediate(resolve));
      active--;
      return t.id;
    },signal(),limit);
    assert.equal(result.size,3);
    assert.equal(peak,limit);
  }
  await assert.rejects(runTasks([],async()=>{},signal(),4),/concurrency/);
});

test('an invalid reply fails only its author, the interrupted sibling is cancelled', async()=>{
  const {runTeam} = await import('../extensions/orchestrator/team.ts');
  const {ladderFor} = await import('../flow/ladder.ts');
  const last = new Map<string,string>();
  const result = await runTeam({seconds:120,tasks:[task('A'),task('B')]},
    {files:{},brief:'review',write:[],ladder:ladderFor({model_preset:'current'})},signal(),
    async (stage,stop)=>{
      if(stage.taskId==='A') return {reply:'invalid',usage:{}} as any;
      return new Promise((_,reject)=>stop.addEventListener('abort',()=>reject(stop.reason),{once:true}));
    },(id,_role,status)=>last.set(id,status));
  assert.equal(result.teamStop?.reason,'A: Invalid agent response');
  assert.equal(last.get('A'),'failed');
  assert.equal(last.get('B'),'cancelled');
});
