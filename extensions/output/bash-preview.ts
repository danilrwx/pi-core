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
