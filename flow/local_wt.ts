import childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const source = 'local:wt';
const list = 'git worktree list';
const cd = 'cd -- "$root"';
const rootSetup = `local root
root=$(git rev-parse --show-toplevel) || return`;
const wt = (body: string) => `wt() {\n${body}\n}`;

// Only these complete, trusted programs reach Bash. Candidate files are never written.
const programs = [wt(list), wt(`${rootSetup}\n${cd}`)];
for (const condition of ['[[ $PWD == "$root" ]]', '[[ $PWD != "$root" ]]',
                         '[ . -ef "$root" ]', '! [ . -ef "$root" ]']) {
  for (const [first, second] of [[list, cd], [cd, list]]) {
    programs.push(wt(`${rootSetup}
if ${condition}; then
${first}
else
${second}
fi`));
  }
}
const probe = `
wt
status=$?
pwd -P
exit "$status"
`;
type Check = { source: string; environment_ref: string; scenario?: string };
type Reason = 'unsupported_check' | 'unsupported_candidate' | 'timeout' | 'fixture_unavailable';
type Observed = { cwd: 'root' | 'nested' | 'other'; listed: boolean; exit_code: number };
export type Observation =
  | ['unknown', { reason: Reason }, typeof source]
  | ['pass' | 'fail', Observed, typeof source];

const unknown = (reason: Reason): Observation => ['unknown', { reason }, source];

/** Reproduce no-argument wt with one shared timeout in seconds. */
export function observe(check: Check, files: Record<string, unknown>, timeout: number): Observation {
  if (check?.source !== source || check.environment_ref !== 'local' ||
      (check.scenario !== 'root' && check.scenario !== 'nested')) return unknown('unsupported_check');
  const candidate = files && Object.hasOwn(files, 'wt') ? files.wt : undefined;
  if (typeof candidate !== 'string' || candidate.length > 4096) return unknown('unsupported_candidate');
  const normalized = candidate.replace(/^\n+|\n+$/g, '').split('\n')
    .map(line => line.replace(/^[ \t]+|[ \t]+$/g, '')).join('\n');
  const program = programs.find(template => template === normalized);
  if (!program) return unknown('unsupported_candidate');
  if (!Number.isFinite(timeout) || timeout <= 0) return unknown('timeout');

  const deadline = performance.now() + timeout * 1000;
  let tmp: string | undefined;
  try {
    tmp = mkdtempSync(join(tmpdir(), 'wt-'));
    const root = realpathSync(tmp);
    const nested = join(root, 'nested');
    mkdirSync(nested);
    // Do not inherit Git configuration, Bash hooks, functions or PATH.
    const options = (cwd = root): childProcess.SpawnSyncOptionsWithStringEncoding => {
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) throw new DOMException('Deadline reached', 'TimeoutError');
      return {
        cwd, timeout: remaining, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
        env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' },
      };
    };
    childProcess.execFileSync('git', ['init', '--template=', '-b', 'main'], options());
    const listing = childProcess.execFileSync('git', ['worktree', 'list'], options());
    const result = childProcess.spawnSync('bash', ['--noprofile', '--norc', '-c', program + probe],
      options(check.scenario === 'root' ? root : nested));
    if (result.error) throw result.error;
    if (result.status === null) return unknown('fixture_unavailable');
    const lines = result.stdout.replace(/\n+$/, '').split('\n');
    const pwd = lines.pop();
    const output = lines.join('\n');
    const cwd = pwd === root ? 'root' : pwd === nested ? 'nested' : 'other';
    const listed = output !== '' && output + '\n' === listing;
    const correct = check.scenario === 'root' ? listed : !output;
    const passed = result.status === 0 && cwd === 'root' && correct;
    return [passed ? 'pass' : 'fail', { cwd, listed, exit_code: result.status }, source];
  } catch (error) {
    const timedOut = error instanceof Error &&
      (('code' in error && error.code === 'ETIMEDOUT') || error.name === 'TimeoutError');
    return unknown(timedOut ? 'timeout' : 'fixture_unavailable');
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}
