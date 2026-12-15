import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { apply, handle, summary } from './controller.ts';
import { DATA, identity, snapshot, transition } from './rules.ts';
import { capture } from './workspace.ts';

type FlowOptions = { service?: Parameters<typeof handle>[4]; fetchImpl?: typeof fetch };
type Stage = { token: string; role: string; prompt: string };
type Evidence = { observed: { conditions: Record<string, string> } };
type RunState = Parameters<typeof summary>[0] & {
  evidence: Record<string, Evidence>;
  deadline: number;
  files: Record<string, string>;
};

type ChangeReply = { changes: { path: string; content: string }[]; evidence?: Record<string, string> };
type Examples = {
  sequence: { good: ChangeReply; bad: ChangeReply; review: object; states: string[] };
  wt: {
    files: Record<string, string>;
    write_grant: string[];
    contract: { base_ref: string; checks: { mandatory: boolean }[]; scope: { write: string[] } };
  };
  research: { files: Record<string, string> };
  ci: { sources?: { gate: { token_env: string } }; contract: { base_ref: string } };
  stand: { contract: { checks: object[]; goal: string }; sources: { gate: { receipt_dir: string } } };
  migration: { after: { source_active?: boolean } };
};

const readJSON = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8'));
const example = <K extends keyof Examples>(name: K) => readJSON<Examples[K]>(join(DATA, `${name}.json`));

function flow(t: TestContext, { service, fetchImpl }: FlowOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), 'flow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const seq = example('sequence');
  let name = 'demo';

  function prepare(plan: object, planName = name) {
    name = planName;
    writeFileSync(join(root, `${name}.json`), JSON.stringify(plan));
  }

  const runState = () => readJSON<RunState>(join(root, `${name}.run.json`));
  const call = (action: string | null = null, arg: string | null = null, request: { token?: string; reply?: string } = {}) =>
    handle(root, { plan: name, ...request }, action, arg, service, fetchImpl);
  const respond = (stage: Stage, data: unknown) => call(null, null, { token: stage.token, reply: JSON.stringify(data) });
  const reply = async (stage: Stage, data: unknown) => (await respond(stage, data)).summary;

  async function start(planName = name) {
    prepare(example('wt'), planName);
    const planned = await reply((await call()).stage!, seq.review);
    await assert.rejects(call('approve', 'other'), /approval/);
    const running = (await call('approve', planned.approval)).summary;
    assert.deepEqual([planned.state, running.state], seq.states.slice(0, 2));
    return (await call()).stage!;
  }

  async function external(planName: string, source = 'stand') {
    const plan = example('stand');
    for (const row of [plan.contract.checks[0], plan.sources.gate]) {
      Object.assign(row, { source, scenario: 'required' });
    }
    plan.sources.gate.receipt_dir = root;
    prepare(plan, planName);
    const intent = (await call()).summary;
    assert.equal(intent.state, 'interrupted');
    const { key, ...record } = intent.external_run_refs.gate;
    await call('attach', `${key}=demo-receipt`);
    record.external_id = 'demo-receipt';
    return { key: record, expected: plan.contract.goal, source };
  }

  async function receipt(row: object) {
    writeFileSync(join(root, 'demo-receipt.json'), JSON.stringify(row), { mode: 0o600 });
    return (await call()).summary;
  }

  return { root, seq, prepare, runState, call, respond, reply, start, external, receipt };
}

test('bad wt, repair, duplicate and late replies', async t => {
  const { seq, start, reply, call, runState } = flow(t);
  const first = await start();
  const failure = await reply(first, seq.bad);
  assert.deepEqual(failure.requirements, { root: { root: 'fail' }, nested: { nested: 'pass' } });
  assert.ok(failure.delta);
  assert.ok('root' in failure.delta.new);
  const repair = (await call('repair')).summary;
  const second = (await call()).stage!;
  assert.notEqual(first.token, second.token);
  const before = runState();
  assert.deepEqual(await reply(first, seq.good), summary(before));
  assert.deepEqual(runState(), before);
  const success = await reply(second, seq.good);
  assert.deepEqual([failure.state, repair.state, success.state], seq.states.slice(2));
  assert.notEqual(failure.candidate_ref, success.candidate_ref);
  assert.deepEqual(await reply(second, seq.bad), success);
  const run = runState();
  assert.equal(Object.keys(run.evidence).length, 4);
  assert.equal(snapshot(run.files), success.candidate_ref);
  assert.equal(run.metrics[0].cost, null);
});

test('only one repair is allowed', async t => {
  const { seq, start, reply, call, runState } = flow(t);
  await reply(await start(), seq.bad);
  await call('repair');
  await reply((await call()).stage!, {
    ...seq.bad, changes: [{ path: 'wt', content: seq.bad.changes[0].content + '\n' }],
  });
  await assert.rejects(call('repair'), /repair budget/);
  const { delta } = runState();
  assert.ok(delta && 'root' in delta.remaining);
});

test('task completion is not evidence; stale and duplicate events are ignored', async t => {
  const { seq, start, runState } = flow(t);
  await start();
  const state = runState();
  const done = apply(state, 'TASK_DONE', seq.good);
  assert.equal(done.state, 'collecting_evidence');
  assert.equal(apply(done, 'finish').state, 'inconclusive');
  assert.equal(transition(done, { id: 'old', key: identity(state), type: 'finish' }), done);
  assert.equal(transition(done, { id: done.seen[0], key: identity(done), type: 'finish' }), done);
});

test('out-of-scope writes and self-reported evidence are blocked', async t => {
  const { seq, start, reply, runState } = flow(t);
  for (const path of ['../demo.run.json', 'tests.md', 'wt']) {
    const stage = await start(`case${path.length}`);
    const data = { ...seq.good, changes: [{ path, content: 'pass' }] };
    if (path === 'wt') data.evidence = { root: 'pass' };
    assert.equal((await reply(stage, data)).state, 'blocked');
    assert.deepEqual(runState().files, example('wt').files);
  }
});

test('requirements conflict needs a decision and revision', async t => {
  const { seq, prepare, call, respond, reply, runState } = flow(t);
  const plan = { ...example('wt'), risk_review: true };
  prepare(plan);
  const first = (await call()).stage!;
  const second = (await respond(first, seq.review)).stage!;
  assert.notEqual(first.token, second.token);
  const conflict = {
    ...seq.review,
    questions: [{
      decision: 'Carry review marks on changed lines?', alternatives: ['keep', 'reset'],
      impact: 'Unread changes may be hidden',
    }],
  };
  assert.equal((await reply(second, conflict)).state, 'needs_decision');
  assert.ok(!('stage' in await call()));
  await assert.rejects(call('approve', 'ignored'), /approval/);
  prepare({ ...plan, decisions: ['Reset changed lines'] });
  await call('revise');
  assert.match((await call()).stage!.prompt, /Reset changed lines/);
  assert.equal(runState().contract_rev, 2);
});

test('research is read-only and writes require a new job', async t => {
  const { seq, prepare, call, reply, runState } = flow(t);
  prepare(example('research'));
  const stage = (await call()).stage!;
  assert.equal(stage.role, 'research');
  assert.equal((await reply(stage, seq.good)).state, 'blocked');
  assert.deepEqual(runState().files, example('research').files);
  prepare(example('research'), 'read');
  const answer = { conclusion: 'lists worktrees', sources: ['wt:2'], unknown: [] };
  const research = await reply((await call()).stage!, answer);
  assert.equal(research.state, 'researched');
  assert.ok(research.result);
  prepare({ ...example('wt'), decisions: [research.result.conclusion] }, 'write');
  const change = await call();
  assert.notEqual(change.summary.run_id, research.run_id);
  assert.match(change.stage!.prompt, /lists worktrees/);
});

test('CI evidence does not transfer to a new push', async t => {
  const plan = example('ci');
  const env = plan.sources!.gate.token_env;
  const previous = process.env[env];
  process.env[env] = 'test-token';
  t.after(() => {
    if (previous === undefined) delete process.env[env];
    else process.env[env] = previous;
  });
  const fetchImpl = async () => Response.json({
    id: 456, name: 'test', commit: { id: 'a'.repeat(40) }, status: 'success',
  });
  const { prepare, call, runState } = flow(t, { fetchImpl });
  prepare(plan);
  assert.equal((await call()).summary.state, 'accepted');
  plan.contract.base_ref = 'git:' + 'b'.repeat(40);
  prepare(plan);
  await call('revise');
  assert.equal((await call()).summary.state, 'inconclusive');
  const old = runState().history[0];
  assert.equal(old.state, 'accepted');
  assert.ok(Object.keys(old.evidence).length > 0);
});

test('migration receipts distinguish missing conditions from passing ones', async t => {
  const { external, receipt, runState } = flow(t);
  const row = { ...await external('demo'), ...example('migration') };
  assert.equal((await receipt(row)).state, 'accepted');
  Object.assign(row, await external('partial'));
  delete row.after.source_active;
  assert.equal((await receipt(row)).state, 'inconclusive');
  const { conditions } = Object.values<Evidence>(runState().evidence)[0].observed;
  assert.equal(conditions.after_source_active, 'unknown');
  assert.equal(conditions.after_guest_responds, 'pass');
});

test('JUnit needs a completed, passing required case without timeout', async t => {
  const { external, receipt } = flow(t);
  const cases: [string, boolean, string][] = [
    ['', false, 'inconclusive'],
    ['<testcase name="other"/>', false, 'inconclusive'],
    ['<testcase name="required"><skipped/></testcase>', false, 'inconclusive'],
    ['<testcase name="required"/>', false, 'accepted'],
    ['<testcase name="required"/>', true, 'inconclusive'],
  ];
  for (const [i, [xml, timed_out, expected]] of cases.entries()) {
    const row = await external(`junit${i}`, 'local:junit');
    Object.assign(row, { xml: `<testsuite>${xml}</testsuite>`, exit_code: 0, timed_out, completed: true });
    assert.equal((await receipt(row)).state, expected, `JUnit case ${i}`);
  }
});

test('a lost launch reply triggers reconciliation only', async t => {
  const service = {
    start: t.mock.fn(() => { throw new Error('lost reply'); }),
    lookup: t.mock.fn(() => null),
  };
  const { prepare, call } = flow(t, { service });
  prepare(example('stand'));
  await assert.rejects(call(), /lost reply/);
  assert.equal((await call()).summary.state, 'interrupted');
  assert.equal(service.start.mock.callCount(), 1);
  assert.deepEqual(service.lookup.mock.calls.at(-1)!.arguments, service.start.mock.calls[0].arguments);
  assert.ok(!('stage' in await call()));
  assert.equal(service.start.mock.callCount(), 1);
});

test('discussion has no stage or contract', async t => {
  const { prepare, call } = flow(t);
  prepare({ cwd: '.', intent: 'discussion' });
  const response = await call();
  assert.ok(!('stage' in response));
  assert.equal(response.summary.contract_ref, null);
});

test('unavailable evidence and uncovered requirements', async t => {
  const { prepare, call } = flow(t);
  const ci = example('ci');
  delete ci.sources;
  prepare(ci);
  assert.equal((await call()).summary.state, 'inconclusive');
  const plan = example('wt');
  plan.contract.checks[0].mandatory = false;
  prepare(plan, 'missing');
  await assert.rejects(call(), /missing mandatory/);
});

test('capture and export a dirty bundle without modifying the base', async t => {
  const { root, seq, prepare, reply, call } = flow(t);
  const base = join(root, 'base');
  mkdirSync(base);
  const plan = example('wt');
  for (const [path, content] of Object.entries<string>(plan.files)) writeFileSync(join(base, path), content);
  assert.equal(capture(base).base_ref, plan.contract.base_ref);
  plan.contract.scope.write.push('new/note');
  plan.write_grant.push('new/note');
  prepare(plan);
  const planned = await reply((await call()).stage!, seq.review);
  await call('approve', planned.approval);
  seq.good.changes.push({ path: 'new/note', content: 'new' });
  const result = await reply((await call()).stage!, seq.good);
  const dest = join(root, 'output');
  await call('export', dest);
  assert.equal(capture(dest).base_ref, result.candidate_ref);
  assert.equal(readFileSync(join(dest, 'new/note'), 'utf8'), 'new');
  assert.equal(existsSync(join(base, 'new')), false);
  symlinkSync('wt', join(base, 'link'));
  assert.throws(() => capture(base), /link/i);
  await assert.rejects(call('export', dest), { code: 'EEXIST' });
});

test('cancellation and expiry reject old and overdue replies', async t => {
  const { seq, start, call, reply, runState } = flow(t);
  const first = await start();
  await call('interrupt');
  assert.equal((await reply(first, seq.good)).state, 'interrupted');
  await call('resume');
  const second = (await call()).stage!;
  assert.notEqual(first.token, second.token);
  assert.equal((await reply(first, seq.good)).state, 'running');
  const expired = (runState().deadline + 1) * 1000;
  t.mock.method(Date, 'now', () => expired);
  assert.equal((await reply(second, seq.good)).state, 'blocked');
  assert.deepEqual(runState().evidence, {});
});

test('approval does not transfer across revisions', async t => {
  const { seq, prepare, call, reply } = flow(t);
  const plan = example('wt');
  prepare(plan);
  const planned = await reply((await call()).stage!, seq.review);
  prepare({ ...plan, decisions: ['new scope'] });
  await call('revise');
  await reply((await call()).stage!, seq.review);
  await assert.rejects(call('approve', planned.approval), /approval/);
});
