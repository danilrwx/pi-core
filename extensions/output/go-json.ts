type Suite = {
  active: Map<string, 'run' | 'pause'>;
  pass: number;
  fail: number;
  skip: number;
  result?: 'pass' | 'fail' | 'skip';
  elapsed?: number;
};

const fields = new Set(['Time', 'Action', 'Package', 'Test', 'Elapsed', 'Output']);
const label = (value: unknown): value is string => typeof value === 'string' && value.length > 0 &&
  value.length <= 1024 && !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value);

// Only suppress Go's own progress markers, never arbitrary Test.Log or package output.
function routine(name: string, output: string) {
  if (output === `=== RUN   ${name}\n` || output === `=== PAUSE ${name}\n` || output === `=== CONT  ${name}\n`) return true;
  const pass = /^ *--- PASS: (\S+) \(\d+\.\d+s\)\n$/.exec(output);
  return pass?.[1] === name;
}

/** Complete, direct go test -json output only. Unknown events and inconsistent streams keep the original. */
export function goJson(command: string, text: string, failed: boolean): string | undefined {
  if (typeof command !== 'string' || !/^go test(?: [\w./=+-]+)+$/.test(command) ||
      typeof text !== 'string' || text.length < 512 || text.length > 128 * 1024 || Buffer.byteLength(text) > 128 * 1024) return;
  const args = command.split(' ').slice(2);
  if (args.filter(a => a === '-json').length !== 1 || args.some(a => /^(?:--|--?args|--?json=.*)$/.test(a))) return;

  const suites = new Map<string, Suite>();
  const diagnostics: string[] = [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  for (const line of lines) {
    let event: Record<string, unknown>;
    try { event = JSON.parse(line); } catch { return; }
    if (!event || typeof event !== 'object' || Array.isArray(event)) return;
    const keys = Object.keys(event);
    // Go emits flat JSON records. Reject duplicate keys that JSON.parse would silently discard.
    if (keys.some(key => !fields.has(key)) || line.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length !== keys.length + 1) return;
    const { Action: action, Package: pkg, Test: name, Output: output, Elapsed: elapsed, Time: time } = event;
    if (!label(pkg) || (name !== undefined && !label(name)) ||
        (time !== undefined && (typeof time !== 'string' || !Number.isFinite(Date.parse(time)))) ||
        (elapsed !== undefined && (typeof elapsed !== 'number' || !Number.isFinite(elapsed) || elapsed < 0)) ||
        (action !== 'output' && output !== undefined)) return;
    const suite = suites.get(pkg);
    if (action === 'start') {
      if (suite || name !== undefined) return;
      suites.set(pkg, { active: new Map(), pass: 0, fail: 0, skip: 0 });
      continue;
    }
    if (!suite || suite.result) return;
    if (action === 'run') {
      if (!name || suite.active.has(name)) return;
      suite.active.set(name, 'run');
    } else if (action === 'pause' || action === 'cont') {
      if (!name || suite.active.get(name) !== (action === 'pause' ? 'run' : 'pause')) return;
      suite.active.set(name, action === 'pause' ? 'pause' : 'run');
    } else if (action === 'output') {
      if (typeof output !== 'string' || /[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cs}]/u.test(output) ||
          (name && !suite.active.has(name))) return;
      if (name && routine(name, output)) continue;
      diagnostics.push(`[${pkg}${name ? ' ' + name : ''}] ${output.replace(/\n$/, '')}`);
    } else if (action === 'pass' || action === 'fail' || action === 'skip') {
      if (name) {
        if (suite.active.get(name) !== 'run') return;
        suite.active.delete(name);
        suite[action]++;
        if (action !== 'pass') diagnostics.push(`${action.toUpperCase()} ${pkg} ${name}`);
      } else {
        if (suite.active.size || (suite.fail && action !== 'fail')) return;
        suite.result = action;
        suite.elapsed = elapsed;
      }
    } else return;
  }
  const summary: string[] = [];
  let hasFailure = false;
  for (const [pkg, suite] of suites) {
    if (!suite.result) return;
    if (suite.result === 'fail') hasFailure = true;
    const duration = suite.elapsed === undefined ? '' : ` (${suite.elapsed}s)`;
    summary.push(`${suite.result.toUpperCase()} ${pkg}: ${suite.pass} passed, ${suite.fail} failed, ${suite.skip} skipped${duration}`);
  }
  if (!summary.length || hasFailure !== failed) return;
  const result = [...summary, ...diagnostics].join('\n');
  return text.length - result.length >= 512 ? result : undefined;
}
