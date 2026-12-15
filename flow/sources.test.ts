import assert from 'node:assert/strict'
import { chmod, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { admitted, observe as evidence } from './observations.ts'
import { observe, type Check, type EvidenceKey, type Fetch, type Policy } from './sources.ts'

const sha = 'a'.repeat(40)
const key = {
  run_id: 'r1', contract_rev: 1, attempt: 1, candidate_ref: `git:${sha}`,
  check_id: 'gate', environment_ref: 'staging', external_id: '456',
}
const snapshotKey = { ...key, candidate_ref: 'snapshot:' + 'b'.repeat(64) }
const check = { id: 'gate', expected: 'as specified', environment_ref: 'staging' }
const ci = { ...check, source: 'ci', project: 'group/repo', job: 'test' }
const gitlab = { ...ci, base_url: 'https://gitlab.example', token_env: 'FLOW_TEST_PRIVATE_TOKEN' }
const job = { id: 456, name: 'test', commit: { id: sha }, status: 'success', log: 'sensitive' }
const state = () => ({ ...key, deadline: Date.now() / 1000 + 30 })

function token(t: TestContext) {
  const old = process.env[gitlab.token_env]
  process.env[gitlab.token_env] = 'sensitive'
  t.after(() => {
    if (old === undefined) delete process.env[gitlab.token_env]
    else process.env[gitlab.token_env] = old
  })
}

async function readJob(changes: Record<string, unknown> = {}, status = 200, policy: Policy & Check = gitlab) {
  const result = await observe(policy, key, policy, 3, async () => Response.json({ ...job, ...changes }, { status }))
  assert.doesNotMatch(JSON.stringify(result), /sensitive/)
  return result[0]
}

test('GitLab reads the exact job without following redirects', async t => {
  token(t)
  const calls: Parameters<Fetch>[] = []
  const result = await evidence(state(), ci, gitlab, key.external_id, async (...args) => {
    calls.push(args)
    return Response.json(job)
  })
  assert.equal(calls.length, 1)
  const [[url, options]] = calls
  assert.equal(url, 'https://gitlab.example/api/v4/projects/group%2Frepo/jobs/456')
  assert.equal(options.method, 'GET')
  assert.equal(options.redirect, 'error')
  assert.deepEqual(options.headers, { 'PRIVATE-TOKEN': 'sensitive' })
  assert.ok(options.signal instanceof AbortSignal)
  const { external_id, ...identity } = key
  assert.match(result.source_ref, /^ci:sha256:[a-f0-9]{64}$/)
  assert.deepEqual(result, { ...identity, source_ref: result.source_ref, expected: check.expected,
    observed: { status: 'success' }, outcome: 'pass' })
  assert.equal(await readJob({ status: 'failed', failure_reason: 'script_failure' }), 'fail')
  assert.equal(await readJob({ status: 'failed', failure_reason: 'runner_system_failure' }), 'unknown')
  assert.equal(await readJob({ status: 'failed' }), 'unknown')
})

test('untrusted requests, missing IDs and expired deadlines never fetch', async t => {
  token(t)
  let calls = 0
  const fetch = async () => { calls++; return Response.json(job) }
  for (const field of ['project', 'job', 'environment_ref', 'expected', 'source']) {
    const other = { ...ci, [field]: 'other' }
    assert.equal(admitted(other, gitlab), false)
    assert.equal((await observe(other, key, gitlab, 3, fetch))[0], 'unknown')
  }
  for (const bound of [snapshotKey, { ...key, external_id: '../1' }]) {
    assert.equal((await observe(ci, bound, gitlab, 3, fetch))[0], 'unknown')
  }
  assert.equal((await observe(ci, key, { ...gitlab, base_url: 'http://gitlab.example' }, 3, fetch))[0], 'unknown')
  assert.equal((await evidence(state(), ci, gitlab, null, fetch)).outcome, 'unknown')
  assert.equal((await evidence({ ...state(), candidate_ref: null }, ci, gitlab, '456', fetch)).outcome, 'unknown')
  assert.equal((await evidence({ ...state(), deadline: 0 }, ci, gitlab, '456', fetch)).outcome, 'unknown')
  assert.equal(calls, 0)
  const run = state()
  assert.equal((await evidence(run, ci, gitlab, '456', async () => {
    run.deadline = 0
    return Response.json(job)
  })).outcome, 'unknown')
})

test('unverified, incomplete and unavailable jobs are unknown', async t => {
  token(t)
  for (const changes of [{ id: 457 }, { name: 'other' }, { commit: { id: 'b'.repeat(40) } },
    { pipeline: { sha: 'b'.repeat(40) } }, { status: 'running' }, { status: 'skipped' }, { log: 'a'.repeat(262144) }]) {
    assert.equal(await readJob(changes), 'unknown')
  }
  for (const status of [302, 401, 404, 502]) assert.equal(await readJob({}, status), 'unknown')
  const result = await observe(ci, key, gitlab, 3, async () => { throw Error('sensitive') })
  assert.equal(result[0], 'unknown')
  assert.doesNotMatch(JSON.stringify(result), /sensitive/)
  const policy = { ...gitlab, project: 7 }
  assert.equal(await readJob({ pipeline: { project_id: 8 } }, 200, policy), 'unknown')
  assert.equal(await readJob({ pipeline: { project_id: 7 } }, 200, policy), 'pass')
})

async function fixture(t: TestContext, fields: Pick<Check, 'source' | 'reviewer' | 'scenario'>) {
  const dir = await mkdtemp(join(tmpdir(), 'flow-evidence-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const policy = { ...check, ...fields, receipt_dir: dir }
  const file = join(dir, '456.json')
  const row = { key, expected: check.expected, source: fields.source, note: 'sensitive' }
  async function read(changes: Record<string, unknown> = {}, bound: EvidenceKey = key) {
    await writeFile(file, JSON.stringify({ ...row, key: bound, ...changes }), { mode: 0o600 })
    const result = await evidence({ ...state(), ...bound }, policy, policy, bound.external_id)
    assert.doesNotMatch(JSON.stringify(result), /sensitive/)
    return result
  }
  return { dir, file, policy, row, read }
}

test('only the authorized human can explicitly approve this exact version', async t => {
  const { row, read } = await fixture(t, { source: 'human', reviewer: 'alice' })
  Object.assign(row, { reviewer: 'alice', decision: 'approve' })
  assert.equal((await read()).outcome, 'pass')
  assert.equal((await read({}, snapshotKey)).outcome, 'pass')
  assert.equal((await read({ decision: 'reject' })).outcome, 'fail')
  for (const change of [{ reviewer: 'bob' }, { decision: true }, { decision: null }, { expected: 'other' },
    { source: 'stand' }, { key: { ...key, attempt: true } }]) {
    assert.equal((await read(change)).outcome, 'unknown')
  }
  for (const field of Object.keys(key)) {
    assert.equal((await read({ key: { ...key, [field]: 'different' } })).outcome, 'unknown')
  }
})

test('receipts reject duplicate keys, unsafe permissions and symlinks', async t => {
  const { dir, file, policy, row, read } = await fixture(t, { source: 'human', reviewer: 'alice' })
  const outcome = async () => (await observe(policy, key, policy, 3))[0]
  assert.equal(await outcome(), 'unknown')
  Object.assign(row, { reviewer: 'alice', decision: 'approve' })
  await writeFile(file, '{"decisi\\u006fn":"reject",' + JSON.stringify(row).slice(1), { mode: 0o600 })
  assert.equal(await outcome(), 'unknown')
  assert.equal((await read()).outcome, 'pass')
  await chmod(file, 0o666)
  assert.equal(await outcome(), 'unknown')
  await chmod(file, 0o600)
  await chmod(dir, 0o777)
  assert.equal(await outcome(), 'unknown')
  await chmod(dir, 0o700)
  await rename(file, `${file}.tmp`)
  await symlink(`${file}.tmp`, file)
  assert.equal(await outcome(), 'unknown')
})

test('migration checks ownership history, both endpoints, control resource and cleanup', async t => {
  const { row, read } = await fixture(t, { source: 'stand' })
  const before = { guest_responds: true, source_active: true, target_active: false, control_digest: 'sha256:' + 'c'.repeat(64) }
  const after = { ...before, source_active: false, target_active: true }
  const ownership = { complete: true, source_stopped: 1, target_started: 2 }
  Object.assign(row, { before, after, ownership, build_ref: key.candidate_ref, cleanup: 'complete' })
  assert.equal((await read()).outcome, 'pass')
  assert.equal((await read({ build_ref: snapshotKey.candidate_ref }, snapshotKey)).outcome, 'pass')
  assert.equal((await read({ ownership: {} })).outcome, 'unknown')
  assert.equal((await read({ ownership: { ...ownership, target_started: 0 } })).outcome, 'fail')
  for (const field of Object.keys(before)) {
    assert.equal((await read({ after: { ...after, [field]: undefined } })).outcome, 'unknown')
  }
  for (const change of [{ source_active: true }, { target_active: false }, { guest_responds: false },
    { control_digest: 'sha256:' + 'd'.repeat(64) }]) {
    assert.equal((await read({ after: { ...after, ...change } })).outcome, 'fail')
  }
  assert.equal((await read({ before: { ...before, target_active: true } })).outcome, 'fail')
  assert.equal((await read({ build_ref: 'git:' + 'f'.repeat(40) })).outcome, 'unknown')
  assert.equal((await read({ cleanup: 'failed' })).outcome, 'unknown')
  const result = await read({ cleanup: undefined })
  assert.equal(result.outcome, 'unknown')
  assert.ok(result.observed.conditions)
  assert.equal(result.observed.conditions.cleanup, 'unknown')
  assert.equal(result.observed.conditions.after_target_active, 'pass')
})

test('JUnit needs a single completed matching scenario in a bound receipt', async t => {
  const { row, read } = await fixture(t, { source: 'local:junit', scenario: 'required' })
  const testcase = '<testcase name="required"/>'
  const xml = `<testsuite>${testcase}</testsuite>`
  Object.assign(row, { xml, completed: true, timed_out: false, exit_code: 0 })
  assert.equal((await read()).outcome, 'pass')
  const failure = '<testsuites><testsuite><testcase name="required"><failure>sensitive</failure></testcase></testsuite></testsuites>'
  assert.equal((await read({ xml: failure, exit_code: 1 })).outcome, 'fail')
  for (const change of [{ timed_out: true }, { completed: false }, { exit_code: 1 }, { xml: xml.slice(0, -2) },
    { xml: '<!DOCTYPE testsuite>' + xml }, { xml: xml.replace(testcase, testcase.repeat(2)) },
    { xml: xml.replace('required', 'other') }, { xml: xml.replace('/>', '><skipped/></testcase>') },
    { key: { ...key, attempt: 2 } }]) assert.equal((await read(change)).outcome, 'unknown')
})
