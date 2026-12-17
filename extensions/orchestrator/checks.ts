import { spawn } from 'node:child_process';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const MAX_OUTPUT = 256 * 1024;
const MAX_REPORT = 4096;
type Check = { command: string; node: boolean; paths: string[] };
type Result = { command: string; ok: boolean; output: string };

function parse(checks: string[]): Check[] {
  if (!Array.isArray(checks) || checks.length < 1 || checks.length > 4) throw new Error('Expected 1–4 worker checks');
  return Array.from({ length: checks.length }, (_, i) => {
    const command: unknown = Object.getOwnPropertyDescriptor(checks, i)?.value;
    if (typeof command !== 'string' || command.length > 1024) throw new Error('Invalid worker check');
    const [bin, action, ...paths] = command.split(' ');
    const node = bin === 'node' && action === '--test';
    if ((!node && !(bin === 'go' && action === 'test')) || !paths.length || paths.length > 8) {
      throw new Error('Expected node --test with explicit files or go test with explicit ./packages');
    }
    for (const path of paths) {
      const parts = path.replace(/^\.\//, '').split('/');
      if (path.length > 512 || path.includes('...') || !parts.every(part => /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part)) ||
          (node ? !/\.[cm]?[jt]s$/.test(path) : !path.startsWith('./'))) throw new Error('Invalid worker check path');
    }
    return { command, node, paths };
  });
}

export function validateChecks(checks: string[]): void {
  parse(checks);
}

async function verify(root: string, check: Check) {
  for (const path of check.paths) {
    const target = resolve(root, path);
    const stat = await lstat(target).catch(() => undefined);
    if (!(check.node ? stat?.isFile() : stat?.isDirectory()) || await realpath(target) !== target) {
      throw new Error('Worker check target must be an existing, non-symlink worktree file or package');
    }
  }
}

// Only for approved, trusted worktrees: tests can execute arbitrary code. This is not a sandbox.
function run(root: string, home: string, check: Check, signal: AbortSignal): Promise<Result> {
  signal.throwIfAborted();
  return new Promise(resolveResult => {
    const child = spawn(check.node ? process.execPath : 'go', [check.node ? '--test' : 'test', ...check.paths], {
      cwd: root, detached: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: `${dirname(process.execPath)}:/usr/local/go/bin:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`,
        HOME: home, TMPDIR: home, NO_COLOR: '1', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0',
        GOENV: 'off', GOPROXY: 'off', GOSUMDB: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off',
      },
    });
    const chunks: Buffer[] = [];
    let bytes = 0, failure = '';
    function stop(reason: string) {
      if (failure) return;
      failure = reason;
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      }
      child.stdout.destroy();
      child.stderr.destroy();
    }
    function collect(chunk: Buffer) {
      if (failure) return;
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT) return stop('Check output limit exceeded');
      chunks.push(chunk);
    }
    const cancel = () => stop('Check cancelled');
    const timer = setTimeout(() => stop('Check timed out'), 60_000);
    signal.addEventListener('abort', cancel, { once: true });
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', () => stop('Check process failed'));
    child.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      const raw = Buffer.concat(chunks);
      const compact = raw.length > MAX_REPORT ? Buffer.concat([Buffer.from('[truncated]\n'), raw.subarray(12 - MAX_REPORT)]) : raw;
      const text = compact.toString('utf8').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}]/gu, '').trim();
      resolveResult({ command: check.command, ok: !failure && code === 0, output: failure || text || `Exit ${code ?? 'by signal'}` });
    });
  });
}

export async function runChecks(root: string, checks: string[], signal: AbortSignal): Promise<Result[]> {
  signal.throwIfAborted();
  const plan = parse(checks);
  const cwd = await realpath(root);
  for (const check of plan) await verify(cwd, check);
  const home = await mkdtemp('/tmp/pi-worker-check-');
  try {
    const results: Result[] = [];
    for (const check of plan) {
      // An earlier check may have changed a later target.
      await verify(cwd, check);
      const result = await run(cwd, home, check, signal);
      signal.throwIfAborted();
      results.push(result);
      if (!result.ok) break;
    }
    return results;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
