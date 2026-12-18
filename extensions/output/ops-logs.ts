import { protectedLine, significant } from './literals.ts';

// Plain invocations only. No shell expansion, scripts, comments (including
// # raw), arbitrary subcommands, or flags that switch to a different format.
function supported(command: string): boolean {
  if (command.length > 1024 || !/^[\w./:@=,+ -]+$/.test(command)) return false;
  const args = command.split(/ +/);
  const tool = args.shift();
  const kubectl = tool === 'kubectl';
  if (!kubectl && !(tool === 'glab' && args.shift() === 'ci' && args.shift() === 'trace')) return false;
  let verb = kubectl ? '' : 'trace';
  let targets = 0, selected = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('-')) {
      if (!verb) {
        if (arg !== 'logs' && arg !== 'describe') return false;
        verb = arg;
      } else {
        if (!/^[\w][\w./:@+-]*$/.test(arg)) return false;
        targets++;
      }
      continue;
    }
    const [flag, value] = arg.split(/=(.*)/s);
    if (kubectl && (/^(-A|--all-namespaces)$/.test(flag) ||
      (verb === 'logs' && /^(-p|--previous|--timestamps|--all-containers|--prefix)$/.test(flag)) ||
      (verb === 'describe' && flag === '--show-events'))) {
      if (value !== undefined && value !== 'true' && value !== 'false') return false;
      continue;
    }
    const allowed = kubectl ? /^(-n|--namespace|--context)$/.test(flag) ||
      (!!verb && /^(-l|--selector)$/.test(flag)) ||
      (verb === 'logs' && /^(-c|--container|--since|--since-time|--tail|--limit-bytes)$/.test(flag))
      : /^(-R|--repo|-b|--branch|-p|--pipeline-id)$/.test(flag);
    if (!allowed || !/^[\w][\w./:@=,+-]*$/.test(value ?? args[++i] ?? '')) return false;
    if (verb === 'logs' && (flag === '-l' || flag === '--selector')) selected = true;
  }
  return !!verb && (targets > 0 || selected) && targets <= (verb === 'trace' ? 1 : 2);
}

const marker = '[Repeat next ';
const timestamp = /\d{1,2}:\d{2}:\d{2}|\d{4}[-/]\d\d[-/]\d\d|\b\d{10,}\b|\b(?:timestamp|ts|time)["' :=]|^\[\s*\d+\.\d+\]/i;
const diagnostic = /\b(?:unready|unschedulable|terminating|unknown|notready|oom|killing|unreachable|tainted|unsuccessful|stack trace|abort|refusing|refusal|denial)\b|\b[45]\d\d\b|section_(?:start|end):|^\s*(?:at |\$ |\+ )/i;

// Decode the displayed counts against the original, without allocating an
// expanded string or relying on any of the encoder's run boundaries.
function exact(lines: string[], preview: string): boolean {
  const rows = preview.split('\n');
  let source = 0;
  for (let i = 0; i < rows.length;) {
    if (!rows[i].startsWith(marker)) {
      if (rows[i++] !== lines[source++]) return false;
      continue;
    }
    const match = /^\[Repeat next (\d+) lines? (\d+) times total\]$/.exec(rows[i++]);
    if (!match) return false;
    const width = Number(match[1]), count = Number(match[2]);
    if (!width || count < 2 || i + width > rows.length || source + count * width > lines.length) return false;
    for (let j = 0; j < count * width; j++) {
      if (lines[source++] !== rows[i + j % width]) return false;
    }
    i += width;
  }
  return source === lines.length;
}

export function opsLogs(command: string, text: string): string | undefined {
  if (!supported(command) || text.length > 131072 || text.length < 128 || text.includes('[Repeat ')
    || /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]|^diff --git /m.test(text)) return;
  const size = Buffer.byteLength(text);
  if (size > 131072) return;
  const lines = text.split('\n');
  if (lines.length > 8192 || lines.some(line => line.length > 4096)) return;
  const keep = lines.map(line => !line.trim() || protectedLine.test(line) || significant(line)
    || timestamp.test(line) || diagnostic.test(line));
  const out: string[] = [];
  for (let i = 0; i < lines.length;) {
    let next = i;
    // Try the shortest period first. Protected lines split runs, including
    // when they occur in the middle of an otherwise identical block.
    for (let width = 1; width <= 16 && i + 2 * width <= lines.length; width++) {
      if (keep[i + width - 1]) break;
      let j = i + width;
      while (j < lines.length && lines[j] === lines[j - width]) j++;
      const count = Math.floor((j - i) / width);
      if (count < 2) continue;
      const label = `${marker}${width} line${width === 1 ? '' : 's'} ${count} times total]`;
      const block = lines.slice(i, i + width);
      if ((block.join('\n').length + 1) * (count - 1) <= label.length + 1) continue;
      out.push(label, ...block);
      next = i + count * width;
      break;
    }
    if (next === i) out.push(lines[next++]);
    i = next;
  }
  const preview = out.join('\n');
  const saved = size - Buffer.byteLength(preview);
  if (saved >= 512 && saved >= size / 5 && exact(lines, preview)) return preview;
}
