// Decode the grouped Pi grep format independently of the encoder. Compare one
// row at a time: an invalid header must not multiply a long path into a huge string.
export function safeGrep(original: string, grouped: string, rg = false): boolean {
  const numbered = rg ? /^[1-9]\d*:/ : /^[1-9]\d*: .*$/;
  const rows = original.split('\n');
  let path = '', index = 0, needsMatch = false;
  for (const line of grouped.split('\n')) {
    if (line.startsWith('File: ')) {
      const next = line.slice(6);
      if (needsMatch || next === path || !/^[\p{L}\p{N}_./@+ -]+$/u.test(next)) return false;
      path = next;
      needsMatch = true;
      continue;
    }
    if (!path || !numbered.test(line)) return false;
    const row = rows[index++];
    if (row === undefined || row.length !== path.length + 1 + line.length ||
        !row.startsWith(path) || row[path.length] !== ':' || !row.endsWith(line)) return false;
    needsMatch = false;
  }
  return !needsMatch && index === rows.length;
}

// A success-shaped line can still carry evidence. These checks complement the
// filter's status vocabulary; they never send matched text to the classifier.
export const protectedLine = /error|warn|fail|unhealthy|not ready|unavailable|pending|crash|backoff|evicted|forbidden|degrad|restart|unresolved|cancel|timed out|invalid|unmerged|removed|deleted|rejected|blocked|rollback|✗|❌|panic|fatal|exception|denied|timeout|assert|traceback|skip|todo|flaky|retry|deprecated|vulnerab|conflict|unsafe|not ok|\b(?:err|bad|slow|critical|bail|summary|total|ignored|cancelled)\b|ошиб|предупреж|пропущ|сбой|✖|×/i;
const location = /[a-zA-Z_./\\-]\d*:\d+:\d+\b|\.[\w+-]+:\d+\b|\.[\w+-]+\(\d+,\s*\d+\)/;
const issue = /[#!]\d+\b|\b(?:[A-Z][A-Z0-9]+-\d+|[A-Z]{1,8}\d{3,}|[EW]\d+|E[A-Z_]{3,}|SIG[A-Z]+)\b/;
const code = /\b(?:exit(?:ed)?(?:[ _-]?(?:code|status))?|status|code|issue|errno|rc|http(?:\/\d(?:\.\d)?)?)[\s:="'-]+[1-9]\d*\b/i;
const failure = /\b(?:killed|segfault|aborted|oomkilled|broken|mismatch|regression|unexpected|refused|corrupt(?:ed)?|not found|nonzero|non-zero|out of memory|permission denied|access denied|unauthorized|insecure|breach|leak(?:ed)?|expired|revoked|compromised)\b|⚠|🚨|✘|✕|❗|отказ|не удалось|критич|уязвим/i;
const sensitive = /password|passwd|secret|credential|api[-_ ]?key|private[-_ ]?key|access[-_ ]?token|authorization|bearer\s|\btoken\b|\bsecurity\b|\bCVE-\d|\bGHSA-|\b(?:ghp_|github_pat_|glpat-|AKIA|sk-)[\w-]+/i;
const version = /(?:^|[^\w.])v?\d+\.\d+\.\d+(?:[.+-][\w.+-]+)?\b|\bv\d+(?:\.\d+)?\b|\bversion[\s"':=]+\d+(?:\.\d+)*\b|\b\d+\.\d+\b/gi;

export function significant(line: string): boolean {
  return location.test(line) || issue.test(line) || code.test(line) || failure.test(line) || sensitive.test(line);
}

// Runs of build/download lines often share a version. Keep their endpoints
// but never let a different version disappear between those endpoints.
export function versions(line: string): string[] | null {
  return line.match(version);
}

export const lintFinding = /^([\w./@+-]+\.go:\d+(?::\d+)?): (.+ \([\w-]+\))$/;

// Only repeated Go lint messages can lose their suffix. Compare exact ordered
// evidence, including duplicate locations, after the approved groups are rendered.
function evidence(line: string) {
  if (protectedLine.test(line)) return line;
  if (!significant(line)) return;
  const lint = lintFinding.exec(line);
  return lint && !significant(lint[2]) ? lint[1] : line;
}

export function safeBash(original: readonly string[], output: string): boolean {
  const expected: string[] = [];
  const missing = new Set<string>();
  for (const line of original) {
    for (const item of versions(line) ?? []) missing.add(item);
    const literal = evidence(line);
    if (literal) expected.push(literal);
  }
  let index = 0;
  for (const line of output.split('\n')) {
    for (const item of versions(line) ?? []) missing.delete(item);
    const literal = evidence(line);
    if (literal && literal !== expected[index++]) return false;
  }
  return index === expected.length && !missing.size;
}
