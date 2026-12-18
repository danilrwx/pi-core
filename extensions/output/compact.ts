import { collapseEligible } from '../lib/routine-rules.ts';
import { lintFinding, protectedLine, safeBash, significant, versions } from './literals.ts';

const labels = {
  status: 'matching git status entries', generated: 'generated diff lines', lint: 'repeated lint findings',
  healthy: 'healthy progress updates',
  duplicates: 'identical lines', progress: 'progress updates', tests: 'passing tests',
  build: 'build steps', dependencies: 'dependency downloads', diagnostics: 'routine trace events',
};
type Kind = keyof typeof labels;
const percent = /^(Downloading|Building|Installing|Progress)[: ]+([0-9]{1,2}|100)%$/;

// Restrict lossy grouping to known status formats from simple tool invocations.
// A file read, pipeline or arbitrary script printing similar text is not a build.
function statusKind(command: unknown) {
  if (typeof command !== 'string' || !/^[\w./:@=+%*, -]+$/.test(command)) return () => undefined;
  const tests = /^(?:go test|node --test|cargo test|(?:npm|pnpm|yarn) (?:run )?test)(?:[ :]|$)/.test(command);
  const suites = /^(?:(?:npm|pnpm|yarn) (?:run )?test|(?:npx )?(?:jest|vitest))(?: |$)/.test(command);
  const build = tests || /^(?:cargo (?:build|check)|cmake --build|ninja|make|(?:npm|pnpm|yarn) (?:run )?build)(?:[ :]|$)/.test(command);
  const deps = build || /^(?:go mod (?:tidy|download)|cargo fetch|(?:npm|pnpm|yarn) (?:ci|i|install|add))(?: |$)/.test(command);
  return (line: string): Kind | undefined => {
    if (suites && /^(?:PASS +[\w./@+-]+\.(?:test|spec)\.[cm]?[jt]sx?| *✓ [\w./@+-]+\.(?:test|spec)\.[cm]?[jt]sx? \([1-9]\d* tests?\) \d+ms)$/.test(line)) return 'tests';
    if (tests && /^(?:ok\s+\S+\s+(?:[\d.]+s|\(cached\))|ok \d+ - .+|\s*--- PASS: \S+ \([\d.]+s\)|✔ .+ \([\d.]+ms\)|test \S+ \.\.\. ok)$/.test(line)) return 'tests';
    if (build && /^(?:\s*(?:Compiling|Checking|Fresh) [\w-]+ v[\w.+-]+|\[\s*\d+(?:%|\/\d+)\] Building (?:C|CXX) object \S+)$/.test(line)) return 'build';
    if (deps && /^(?:go: downloading \S+ v\S+|\s*Downloaded [\w-]+ v[\w.+-]+|npm http fetch GET 200 \S+ \d+ms \(cache (?:hit|miss|revalidated)\))$/.test(line)) return 'dependencies';
    if (deps && /^(?:npm (?:silly fetch manifest \S+|timing \S+ Completed in \d+ms)|\s*\d+\.\d+s (?:DEBUG|TRACE) cargo::core::compiler::fingerprint: fingerprint at: \S+)$/.test(line)) return 'diagnostics';
  };
}

// A key distinguishes adjacent runs whose endpoints would otherwise hide a change
// of status, linter message, directory or diff side. Keys never leave this module.
function specialized(command: unknown): ((line: string) => [Kind, string] | undefined) | undefined {
  if (typeof command !== 'string') return;
  const overview = / # *(?:output:)?overview *$/.exec(command);
  const cmd = overview ? command.slice(0, overview.index) : command;
  const simple = /^[\w./:@=+%*, -]+$/.test(cmd);
  if (/^git diff(?: |$)/.test(cmd)) {
    if (!simple || !overview) return () => undefined;
    let generated = false, hunk = false;
    return line => {
      if (line.startsWith('diff --git ')) {
        const path = /^diff --git a\/(\S+) b\/\1$/.exec(line)?.[1];
        generated = !!path && !protectedLine.test(path) && /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.sum|zz_generated\.[\w.]+\.go|[\w.-]+\.(?:pb\.go|generated\.\w+|min\.(?:js|css)))$/.test(path);
        hunk = false;
      } else if (line.startsWith('@@ ')) hunk = true;
      else if (generated && hunk && /^[+-]/.test(line) && !/^(?:---|\+\+\+|.[<=>]{7})/.test(line)) return ['generated', line[0]];
    };
  }
  if (!simple) return;
  if (/^git status(?: |$)/.test(cmd)) return line => {
    const entry = /^(\?\?| M|M |MM|A |AM|\t(?:modified|new file):) +([\w./@+-]+)$/.exec(line);
    if (entry) return ['status', entry[1] + ':' + entry[2].slice(0, entry[2].lastIndexOf('/') + 1)];
  };
  if (/^golangci-lint run(?: |$)/.test(cmd)) return line => {
    const issue = lintFinding.exec(line);
    if (issue) return ['lint', issue[2]];
  };
  if (/^kubectl (?:get|apply|rollout status|wait)(?: |$)/.test(cmd)) return line => {
    const pod = /^(?:[\w.-]+\s+)?[\w.-]+\s+([1-9]\d*)\/\1\s+Running\s+0\s+[\dsmhdwy]+$/.exec(line);
    if (pod) return ['healthy', 'Running'];
    const resource = /^([\w.-]+)\/[\w.-]+ (unchanged|condition met|successfully rolled out)$/.exec(line);
    if (resource) return ['healthy', resource[1] + resource[2]];
  };
  if (/^helm (?:list|ls|upgrade|install|test)(?: |$)/.test(cmd)) return line => {
    if (/^[\w.-]+\s+[\w.-]+\s+\d+\s+\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)? [+-]\d{4}(?: [A-Z]+)?\s+deployed\s+[\w.-]+(?:\s+[\w.+-]+)?\s*$/.test(line)) return ['healthy', 'deployed'];
    if (/^(?:STATUS: deployed|Phase: +Succeeded|\[debug\] Looks like there are no changes for [\w./"-]+)$/.test(line)) return ['healthy', line.split(' ', 1)[0]];
  };
  if (/^(?:gh (?:run (?:watch|view)|pr checks)|glab (?:ci|pipeline) (?:status|trace)|gitlab-runner exec)(?: |$)/.test(cmd)) return line => {
    if (/^(?:✓ [\w .:/@-]+|[\w .:/@-]+\tpass\t[\dms]+\thttps:\/\/\S+|Refreshing run status every \d+ seconds\. Press Ctrl\+C to quit\.)$/.test(line.trimStart())) return ['healthy', 'CI'];
  };
}

// Keep both status columns and every basename. Unusual paths or renames
// bypass grouping rather than falling back to a lossy status summary.
export function shortStatus(command: unknown) {
  return command === 'git status -s' || command === 'git status --short';
}

export function groupStatus(text: string) {
  const lines = text.split('\n');
  const out: string[] = [];
  let directory: string | undefined;
  for (const [i,line] of lines.entries()) {
    if (!line && i === lines.length - 1) { out.push(''); break; }
    if (!/^(?:[ MADT]{2}|\?\?) [\w./@+-]+$/.test(line)) return;
    const path = line.slice(3);
    if (path.startsWith('/') || path.startsWith('./')) return;
    const slash = path.lastIndexOf('/', path.length - 2);
    const prefix = path.slice(0,slash + 1);
    if (prefix !== directory) {
      directory = prefix;
      out.push('Dir: ' + (prefix || './'));
    }
    out.push(line.slice(0,3) + path.slice(slash + 1));
  }
  const output = out.join('\n');
  if (text.length - output.length >= 512) return output;
}

// Only complete, recognizable successful runs qualify for local test grouping.
export function confirmedTests(command: unknown, text: string) {
  if (typeof command !== 'string') return false;
  if (/^go test(?: |$)/.test(command)) {
    return text.trimEnd().split('\n').every(line => /^ok\s+\S+\s+(?:[\d.]+s|\(cached\))$/.test(line));
  }
  return /^node --test(?: |$)/.test(command) &&
    /(?:^|\n)ℹ tests ([1-9]\d*)\nℹ suites \d+\nℹ pass \1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms \d+(?:\.\d+)?\n?$/.test(text);
}

export function candidate(text: string, command: unknown) {
  if (shortStatus(command)) return;
  const lines = text.split('\n');
  const status = statusKind(command), special = specialized(command);
  // Never apply generic duplicate/progress rules to a patch, including pipelines.
  if (!special && ((typeof command === 'string' && /\bgit\b[^\n]*\bdiff\b/.test(command)) || /^diff --git /m.test(text))) return;
  const keys: (string | undefined)[] = [];
  const kinds = lines.map((line, i) => {
    const match = special?.(line);
    if (!line.trim() || protectedLine.test(line) || /[\x00-\x08\x0b-\x1f]/.test(line)) return;
    const kind = special ? match?.[0] : percent.test(line) ? 'progress' : status(line) ?? 'duplicates';
    if (!kind || kind === 'progress') return kind;
    // Repeated lint findings retain all locations and the exact message at both endpoints.
    if (kind === 'lint' && match) {
      if (significant(match[1])) return;
      keys[i] = match[1];
      return kind;
    }
    if (significant(line)) return;
    keys[i] = JSON.stringify([match?.[1], versions(line)]);
    return kind;
  });
  const groups: {start:number; end:number; kind:Kind; marker:string; saved:number}[] = [];
  const counts = Object.fromEntries(Object.keys(labels).map(k => [k, 0])) as Record<Kind, number>;
  for (let start = 0; start < lines.length;) {
    const kind = kinds[start];
    if (!kind) { start++; continue; }
    let end = start + 1;
    while (end < lines.length && kinds[end] === kind && keys[end] === keys[start]) {
      if (kind === 'duplicates' && lines[end] !== lines[start]) break;
      if (kind === 'progress') {
        const prev = percent.exec(lines[end - 1])!, next = percent.exec(lines[end])!;
        if (prev[1] !== next[1] || Number(next[2]) < Number(prev[2])) break;
      }
      end++;
    }
    const omitted = end - start - 2;
    if (omitted >= 3) {
      const middle = lines.slice(start + 1, end - 1);
      let marker = `[${omitted} ${labels[kind]} omitted]`;
      if (kind === 'lint') {
        // Only omit the shared suffix ": <finding>". Each source reference stays searchable.
        const suffix = keys[start]!.length + 2;
        marker += '\n' + middle.map(line => line.slice(0, -suffix)).join('\n');
      }
      const saved = middle.join('\n').length - marker.length;
      if (saved > 0) {
        groups.push({start, end, kind, marker, saved});
        counts[kind] += omitted;
      }
    }
    start = end;
  }
  const eligible = groups.filter(g => collapseEligible(counts[g.kind]));
  if (eligible.reduce((n, g) => n + g.saved, 0) < 512) return;
  const kindsPresent = [...new Set(eligible.map(g => g.kind))];
  const questions = Object.fromEntries(kindsPresent.map(kind => [kind, {
    type: 'bool' as const,
    instructions: `Is it useful to condense ${labels[kind]} in this successful shell log? Keep endpoints, omission counts, other lines and summaries.`,
    criteria: {true: 'Substantial redundant output', false: 'Keep full output if uncertain'},
  }]));
  const state = {lines:lines.length, ...counts};
  // Only numeric counts and fixed questions leave the output filter.
  function request() {
    if (kindsPresent.length !== 1) return {state, questions};
    const kind = kindsPresent[0];
    const what = kind === 'generated' ? 'generated lockfile or code lines in a requested overview' :
      kind === 'tests' ? 'passing test lines' : labels[kind];
    return {state:{lines:state.lines,eligible:counts[kind]}, questions:{[kind]:{
      type:'bool' as const,
      instructions:`Should we collapse ${what}? The command succeeded. All warnings, errors, first and last lines and the final summary remain visible.`,
      criteria:{true:'At least 5 eligible lines can be omitted.',false:'Fewer than 5 eligible lines or uncertain.'},
    }}};
  }
  return {state, questions, request, kindsPresent, render(approved: Set<Kind>) {
    const compact: string[] = [];
    let cursor = 0;
    for (const group of eligible) {
      if (!approved.has(group.kind)) continue;
      compact.push(...lines.slice(cursor, group.start + 1), group.marker);
      cursor = group.end - 1;
    }
    const output = compact.concat(lines.slice(cursor)).join('\n');
    if (text.length - output.length < 512 || !safeBash(lines, output)) return;
    return {output, summary: [...approved].map(kind => `${counts[kind]} ${labels[kind]}`).join(', ')};
  }};
}

// Never skip a diagnostic: only adjacent, same-name RUN/PASS pairs without output.
export function failedGoPreview(command:unknown, text:string) {
  if (typeof command !== 'string' || !/^go test(?: [\w./=+-]+)*$/.test(command) ||
      !command.split(' ').includes('-v') || !/^--- FAIL: Test\w+/m.test(text) || !/^FAIL$/m.test(text)) return;
  const lines = text.split('\n'), out:string[] = [];
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const name = /^=== RUN   (Test\w+)$/.exec(lines[i])?.[1];
    const pass = name && /^--- PASS: (Test\w+) \(\d+\.\d+s\)$/.exec(lines[i+1] ?? '');
    if (pass && pass[1] === name) { count++; i++; continue; }
    if (count) out.push('[' + count + ' passing Go tests omitted]');
    count = 0;
    out.push(lines[i]);
  }
  if (count) out.push('[' + count + ' passing Go tests omitted]');
  const result = out.join('\n');
  return text.length - result.length >= 512 ? result : undefined;
}
