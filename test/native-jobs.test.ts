import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import { nativeJobs } from '../extensions/orchestrator/jobs.ts';

function fixture(t: TestContext) {
  const cwd = mkdtempSync('/tmp/native-jobs-');
  const controller = new AbortController();
  const { tool, close } = nativeJobs(cwd, controller.signal);
  t.after(() => { close(); rmSync(cwd, { force: true, recursive: true }); });
  assert.equal(tool.name, 'background_job');
  async function call(args: object, signal?: AbortSignal) {
    const { content } = await tool.execute('test', args, signal, undefined, {} as ExtensionToolContext);
    assert.ok(content[0].type === 'text');
    return content[0].text;
  }
  return { cwd, call, controller, close };
}

test('Bash jobs, stdout, stderr and exit status stay local to their task', async t => {
  const { call, cwd } = fixture(t);
  const other = fixture(t);
  assert.match(await call({action:'start', command:'echo "$PWD"; echo err >&2; echo $((7 * 6)); exit 3'}), /job-1: running/);
  const done = await call({action:'wait', name:'job-1'});
  assert.match(done, /exit 3/);
  assert.ok(done.includes(cwd));
  assert.match(done, /err/);
  assert.match(done, /42/);
  assert.equal(await call({action:'log', name:'job-1'}), done);
  assert.equal(await call({action:'status'}), 'job-1: exit 3');
  assert.equal(await other.call({action:'status'}), 'No jobs');
  await assert.rejects(other.call({action:'stop', name:'job-1'}), /Unknown/);
});

test('bounds logs, active jobs and arguments; wait can time out without killing the job', async t => {
  const {call} = fixture(t);
  await call({action:'start', name:'large', command:`printf '%25000sEND' x`});
  const text = await call({action:'wait', name:'large'});
  assert.match(text, /truncated/);
  assert.match(text, /END$/);
  assert.ok(text.length < 17000);
  for (const name of ['a','b','c','d']) await call({action:'start', name, command:'sleep 5'});
  await assert.rejects(call({action:'start', command:'true'}), /limit/);
  assert.match(await call({action:'wait', name:'a', timeoutMs:5}), /running/);
  assert.match(await call({action:'stop', name:'a'}), /stopped/);
  await call({action:'wait', name:'a'});
  for (const args of [{action:'start', name:'a', command:'true'}, {action:'start', name:'../foo', command:'true'},
    {action:'stop'}, {action:'wait', name:'b', timeoutMs:0}, {action:'status', command:'true'}, {action:'start', command:' '}]) {
    await assert.rejects(call(args));
  }
});

test('leader exit kills descendants holding pipes; stop, task cancellation and close kill whole groups', async t => {
  const jobs = ['exit','stop','abort','close'].map(mode => ({mode, ...fixture(t)}));
  for (const job of jobs) {
    const command = `(sleep 0.35; echo leaked > marker) & echo ready; ${job.mode === 'exit' ? 'exit 0' : 'wait'}`;
    await job.call({action:'start', command, name:'group'});
    const status = await job.call({action:'wait', name:'group', timeoutMs:100});
    assert.match(status, /ready/);
    if (job.mode === 'exit') assert.match(status, /exit 0/);
    if (job.mode === 'stop') await job.call({action:'stop', name:'group'});
    if (job.mode === 'abort') job.controller.abort();
    if (job.mode === 'close') { job.close(); job.close(); }
    if (job.mode === 'abort' || job.mode === 'close') await assert.rejects(job.call({action:'start', command:'true'}));
  }
  await delay(400);
  for (const job of jobs) assert.equal(existsSync(join(job.cwd, 'marker')), false, job.mode);
});
