import { protectedLine, safeBash, significant } from './literals.ts';

// Only plain source dumps, optionally alongside simple navigation. Don't treat
// diffs, log readers, test runs, pipelines or arbitrary shell scripts as source.
export function sourceDump(command: unknown) {
  if (typeof command !== 'string') return false;
  const commands = command.split(/;|&&|\n/).map(s => s.trim()).filter(Boolean);
  return commands.some(s => /^cat (?:-- )?[\w./-]+\.(?:[cm]?[jt]sx?|go|rs|py|java|kt|[ch](?:pp)?|cs|rb|php|sh|sql)$/.test(s)) &&
    commands.every(s => /^(?:cat|rg|pwd|ls)(?: [\w./@' =:-]+)?$/.test(s) &&
      !/(?:^|[ /])(?:skills?|docs?)\/|\.(?:md|txt|log|diff|patch)\b/i.test(s));
}

// Keep complete lines at both ends. The caller must provide a recovery path.
export function sourcePreview(text: string, spooled = false) {
  if (text.length < 16384 || text.includes('\0')) return;
  const lines = text.split('\n');
  const head = lines.slice(0,80).join('\n');
  const tail = lines.slice(-40).join('\n');
  if (lines.length <= 120 || head.length + tail.length > 8192) return;
  return `${head}\n[Source preview: ${spooled ? 'middle' : (lines.length - 120) + ' lines'} omitted. Search exact symbols with rg -n -w.]\n${tail}`;
}

// Only fold records with a common literal prefix and an opaque trailing ID.
// A different message, diagnostic, ID format or sequence gap splits the run.
export function logPreview(command: unknown, text: string) {
  if (typeof command !== 'string' || !/^cat (?:-- )?[\w./-]+\.log$/.test(command) ||
      text.length < 16384 || /[\x00-\x08\x0b-\x1f]|^diff --git /m.test(text)) return;
  const lines = text.split('\n');
  const records = lines.map(line => {
    const match = /^(.{1,160}?[\t =:])(?:(\d{1,12}) )?((?:[a-f\d]{32}|[a-f\d]{40}|[a-f\d]{64}|[a-f\d]{128})|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.exec(line);
    if (!match || !/[a-f]/i.test(match[3]) || protectedLine.test(line) || significant(line)) return;
    return {prefix: match[1], id: match[3], sequence: match[2] === undefined ? undefined : Number(match[2])};
  });
  const out: string[] = [];
  for (let i=0; i<lines.length;) {
    const first = records[i];
    let end = i+1;
    while (first && end < lines.length) {
      const next = records[end];
      if (!next || next.prefix !== first.prefix || next.id.length !== first.id.length ||
          next.sequence !== (first.sequence === undefined ? undefined : first.sequence + (end-i))) break;
      end++;
    }
    // Leave duplicate IDs visible: repeats can be the anomaly under investigation.
    if (end-i >= 16 && new Set(records.slice(i,end).map(r => r?.id)).size === end-i) {
      out.push(lines[i], '[Log preview: lines ' + (i+2) + '–' + (end-1) + ' omitted; IDs vary]', lines[end-1]);
    } else out.push(...lines.slice(i,end));
    i = end;
  }
  const output = out.join('\n');
  if (text.length-output.length >= 1024 && safeBash(lines,output)) return output;
}
