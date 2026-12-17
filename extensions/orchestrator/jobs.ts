import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';
import { assertName, killGroup, NAME_RE } from '../background-jobs/core.ts';

const tailBytes = 16 * 1024;
const parameters = Type.Object({
  action: Type.Union(['start', 'status', 'log', 'stop', 'wait'].map(action => Type.Literal(action))),
  name: Type.Optional(Type.String({ pattern: NAME_RE.source })),
  command: Type.Optional(Type.String({ minLength: 1, maxLength: 8192 })),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: 30000 })),
}, { additionalProperties: false });

function result(text: string) {
  return { content: [{ type: 'text' as const, text }], details: {} };
}

// Trusted workers only. A process group controls ordinary descendants, not code that deliberately escapes it.
function start(cwd: string, name: string, command: string) {
  const child = spawn('/bin/bash', ['--noprofile', '--norc', '-c', command], {
    cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG, NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  let tail = Buffer.alloc(0), bytes = 0;
  let state = 'running', finished = false;
  function kill() {
    if (child.pid) killGroup(child.pid, 'SIGKILL');
  }
  function stop(reason = 'stopped') {
    if (state !== 'running') return;
    state = reason;
    kill();
  }
  function append(chunk: Buffer) {
    bytes += chunk.length;
    if (bytes > 8 * 1024 * 1024) return stop('output limit exceeded');
    tail = Buffer.concat([tail, chunk]).subarray(-tailBytes);
  }
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.once('error', () => { state = 'failed to start'; });
  // Do not wait for close: a background grandchild can keep the output pipes open.
  child.once('exit', (code, sig) => {
    if (state === 'running') state = code === null ? `signal ${sig}` : `exit ${code}`;
    kill();
  });
  child.once('close', () => { finished = true; });
  const status = () => `${name}: ${state}`;
  return {
    status, stop,
    running: () => !finished,
    log() {
      const text = tail.toString('utf8').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}]/gu, '');
      return `${status()}\n${bytes > tailBytes ? '[truncated]\n' : ''}${text}`.trimEnd();
    },
    async wait(ms: number, signal?: AbortSignal) {
      if (finished) return;
      const timeout = AbortSignal.timeout(ms);
      try {
        await once(child, 'close', { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      } catch {
        signal?.throwIfAborted();
        if (!timeout.aborted && state !== 'failed to start') throw new Error('Job wait failed');
      }
    },
  };
}

export function nativeJobs(cwd: string, signal: AbortSignal): { tool: ToolDefinition; close: () => void } {
  const jobs = new Map<string, ReturnType<typeof start>>();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', close);
    for (const job of jobs.values()) job.stop();
    jobs.clear();
  }
  if (!signal.aborted) signal.addEventListener('abort', close, { once: true });
  const tool: ToolDefinition = {
    name: 'background_job', label: 'Task background job', executionMode: 'sequential', parameters,
    description: 'Run Bash in this task only (4 concurrent, 16 total). start takes command and optional name; status lists jobs. log, stop and wait require name. wait returns status and log after up to timeoutMs (default 10000). Last 16 KiB retained; jobs stop at 8 MiB or task end. Keep the command in the foreground: its group is killed when Bash exits.',
    async execute(_id, args, callSignal) {
      signal.throwIfAborted();
      callSignal?.throwIfAborted();
      if (closed) throw new Error('Task jobs closed');
      const { action, name, command, timeoutMs } = args as Static<typeof parameters>;
      if (name !== undefined) assertName(name);
      if (timeoutMs !== undefined && (action !== 'wait' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000)) throw new Error('Invalid wait timeout');
      if (action === 'start') {
        if (typeof command !== 'string' || command.length > 8192 || !command.trim() || command.includes('\0')) throw new Error('Expected a Bash command');
        if (jobs.size >= 16 || [...jobs.values()].filter(j => j.running()).length >= 4) throw new Error('Task job limit reached');
        let id = name;
        if (!id) for (let i = 1; !id; i++) if (!jobs.has(`job-${i}`)) id = `job-${i}`;
        if (jobs.has(id)) throw new Error('Duplicate job name');
        const job = start(cwd, id, command);
        jobs.set(id, job);
        return result(job.status());
      }
      if (command !== undefined) throw new Error('Only start accepts a command');
      if (action === 'status' && !name) return result([...jobs.values()].map(j => j.status()).join('\n') || 'No jobs');
      const job = name && jobs.get(name);
      if (!job) throw new Error('Unknown task job');
      if (action === 'status') return result(job.status());
      if (action === 'stop') job.stop();
      else if (action === 'wait') await job.wait(timeoutMs ?? 10000, callSignal);
      else if (action !== 'log') throw new Error('Unknown job action');
      return result(job.log());
    },
  };
  return { tool, close };
}
