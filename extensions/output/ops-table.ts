import { table } from './structured.ts';

// Only direct, read-only forms. Never infer a schema from a shell pipeline.
export function opsDocument(command: string) {
  if (command.length > 1024 || !/^[\w./:@=,+% -]+$/.test(command)) return;
  if (/^kubectl (?:get |(?:-n|--namespace|--context) [\w.-]+ get )/.test(command)) {
    if (/(?:^| )(?:-o |--output[= ])json(?: |$)/.test(command)) return 'json';
    if (/ (?:-o|--output)(?:[= ]|$)/.test(command) && !/ (?:-o |--output[= ])wide(?: |$)/.test(command)) return;
    return 'columns';
  }
  if (/^glab api [\w./%+-]+$/.test(command) ||
      /^glab mr (?:view|list)(?: [\w./=-]+)* (?:-F json|--output[= ]json)$/.test(command)) return 'json';
}

// Whitespace outside JSON strings is insignificant. Preserve every literal,
// including large numeric IDs, escape sequences and duplicate keys, verbatim.
export function opsJson(text: string) {
  if (Buffer.byteLength(text) > 131072 || !/^\s*[\[{]/.test(text)) return;
  try { JSON.parse(text); } catch { return; }
  const compact = text.replace(/"(?:[^"\\]|\\.)*"|\s+/g, value => value[0] === '"' ? value : '');
  const rows = table(compact);
  const preview = rows ?? compact;
  const size = Buffer.byteLength(text), saved = size - Buffer.byteLength(preview);
  if (saved >= 512 && saved >= size / 5) return {preview, category:rows ? 'Tables' as const : 'JSON spacing' as const};
}

// kubectl's default printer pads columns with spaces. Require every row to
// follow the header offsets. Keep multi-word cells such as restart ages intact.
export function kubeColumns(text: string) {
  if (text.length > 131072 || /[^\x20-\x7e\n]/.test(text)) return;
  const lines = text.replace(/\n$/, '').split('\n');
  const header = lines.shift()!;
  if (!/^(?:NAMESPACE +)?NAME +/.test(header) || lines.length < 8 || lines.length > 2000) return;
  const columns = [...header.matchAll(/\S+/g)];
  const names = columns.map(m => m[0]);
  if (names.length > 40 || names.some(n => !/^[A-Z][A-Z0-9_/-]*$/.test(n)) || new Set(names).size !== names.length) return;
  const rows = lines.map(line => columns.map((m,i) => line.slice(m.index, columns[i+1]?.index).trimEnd()));
  for (const [i,row] of rows.entries()) {
    if (row.some((cell,j) => !cell || cell.startsWith(' ') || (j+1 < row.length &&
      cell.length + columns[j].index! >= columns[j+1].index!))) return;
    if (row.map((cell,j) => j+1 === row.length ? cell : cell.padEnd(columns[j+1].index! - columns[j].index!)).join('') !== lines[i]) return;
  }
  const fixed: string[] = [], varying: number[] = [];
  names.forEach((name,j) => {
    if (name !== 'NAME' && rows.every(row => row[j] === rows[0][j])) fixed.push(`All rows: ${name} = ${rows[0][j]}`);
    else varying.push(j);
  });
  const preview = [`Complete table: ${rows.length} records.`, ...fixed,
    ...[names,...rows].map(row => varying.map(j => row[j]).join('\t'))].join('\n');
  if (text.length - preview.length >= Math.max(512,text.length / 5)) return preview;
}
