import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { observe } from './local_wt.ts';

export const BASE = `wt() {
  git worktree list
}
`;
export const BAD = `wt() {
  local root
  root=$(git rev-parse --show-toplevel) || return
  cd -- "$root"
}
`;
export const GOOD = `wt() {
  local root
  root=$(git rev-parse --show-toplevel) || return
  if [[ $PWD == "$root" ]]; then
    git worktree list
  else
    cd -- "$root"
  fi
}
`;

function check(scenario: 'root' | 'nested') {
  return {
    id: scenario, covers: [scenario], mandatory: true, source: 'local:wt',
    environment_ref: 'local', scenario, expected: scenario === 'root' ? 'list' : 'root',
  };
}

for (const [name, wt, scenario, outcome, cwd, listed] of [
  ['BASE', BASE, 'root', 'pass', 'root', true],
  ['BASE', BASE, 'nested', 'fail', 'nested', true],
  ['BAD', BAD, 'root', 'fail', 'root', false],
  ['BAD', BAD, 'nested', 'pass', 'root', false],
  ['GOOD', GOOD, 'root', 'pass', 'root', true],
  ['GOOD', GOOD, 'nested', 'pass', 'root', false],
] as const) {
  test(`real Bash and Git: ${name} at ${scenario}`, () => {
    assert.deepEqual(observe(check(scenario), { wt }, 5),
      [outcome, { cwd, listed, exit_code: 0 }, 'local:wt']);
  });
}

test('branch order is executed', () => {
  const wt = GOOD.replace('==', '!=');
  for (const scenario of ['root', 'nested'] as const) {
    assert.equal(observe(check(scenario), { wt }, 5)[0], 'fail');
  }
});

test('only whole templates are allowed', t => {
  const git = t.mock.method(childProcess, 'execFileSync', () => '');
  const bash = t.mock.method(childProcess, 'spawnSync', () => ({}));
  for (const files of [{}, { '../wt': GOOD }, Object.create({ wt: GOOD }) as Record<string, unknown>, { wt: null },
    { wt: GOOD + 'echo secret' }, { wt: GOOD.replace('git worktree list', 'git worktree list; id') },
    { wt: GOOD.replace('$PWD', '$(id)') }, { wt: GOOD + '\0' }, { wt: GOOD + '\n'.repeat(4096) }]) {
    assert.deepEqual(observe(check('root'), files, 5),
      ['unknown', { reason: 'unsupported_candidate' }, 'local:wt']);
  }
  for (const changes of [{ source: 'other' }, { environment_ref: 'other' }, { scenario: 'outside' }]) {
    assert.deepEqual(observe({ ...check('root'), ...changes }, { wt: GOOD }, 5),
      ['unknown', { reason: 'unsupported_check' }, 'local:wt']);
  }
  assert.equal(git.mock.callCount(), 0);
  assert.equal(bash.mock.callCount(), 0);
});

test('environment and other files are not sourced', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'wt-test-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const hook = join(tmp, 'hook');
  writeFileSync(hook, 'exit 42\n');
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, BASH_ENV: hook, GIT_DIR: '/dev/null', PATH: '' };
  assert.equal(observe(check('root'), { wt: GOOD, [hook]: 'exit 1' }, 5)[0], 'pass');
  assert.equal(readFileSync(hook, 'utf8'), 'exit 42\n');
});

test('infrastructure errors do not leak details', t => {
  const git = t.mock.method(childProcess, 'execFileSync', () => '');
  const timedOut = Object.assign(new Error('secret'), { code: 'ETIMEDOUT' });
  t.mock.method(childProcess, 'spawnSync', () => ({ error: timedOut }));
  const run = (timeout: number) => observe(check('nested'), { wt: GOOD }, timeout);
  for (const timeout of [0, Infinity, NaN, 5]) {
    assert.deepEqual(run(timeout), ['unknown', { reason: 'timeout' }, 'local:wt']);
  }
  for (const code of ['ETIMEDOUT', 'ENOENT', 1]) {
    git.mock.mockImplementation(() => { throw Object.assign(new Error('secret'), { code }); });
    const reason = code === 'ETIMEDOUT' ? 'timeout' : 'fixture_unavailable';
    assert.deepEqual(run(5), ['unknown', { reason }, 'local:wt']);
  }
});
