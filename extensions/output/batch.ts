import { kubeColumns, opsDocument } from './ops-table.ts';

// Only recognize direct commands. No interpretation of shell expansions,
// pipelines, quoted separators, redirections, comments or nested scripts.
function batchKinds(command:string) {
  if (command.length > 4096 || /[\x00-\x09\x0b-\x1f#]| --raw(?:[= ;&\n]|$)/.test(command)) return;
  const parts = command.trim().split(/&&|;|\n/);
  if (parts.length < 2 || parts.length > 64) return;
  let search = false, columns = false;
  for (const part of parts) {
    const cmd = part.trim();
    if (!/^[a-z]+(?: +(?:[\w./:@=,+%-]+|'[^';&\n]+'|"[^";&$`\\\n]+"))+$/.test(cmd)) return;
    if (/^cd (?:[\w./+-]+|'[\w./+ -]+'|"[\w./+ -]+")$/.test(cmd)) continue;
    if (/^(?:rg|grep) /.test(cmd)) {
      if (/ (?:--(?:json|heading|null|null-data|files|no-line-number)(?:[= ]|$)|-[a-zA-Z]*[0Z])/.test(cmd)) return;
      if (/ (?:--line-number|-[a-zA-Z]*n[a-zA-Z]*)(?: |$)/.test(cmd)) search = true;
    } else if (opsDocument(cmd) === 'columns') columns = true;
    else if (!/^(?:kubectl (?:logs|describe)|glab (?:api|mr|ci|issue|repo)) /.test(cmd)) return;
  }
  if (search || columns) return {search,columns};
}

const header = /^(?:NAMESPACE +)?NAME +[A-Z][A-Z0-9_/-]*(?: +[A-Z][A-Z0-9_/-]*)*$/;
const numbered = /^([\w./@+-]+:)[1-9]\d*:/;

// Detect the boundary before asking kubeColumns to validate every cell and
// its exact padding. Retain the original header to recover widths and order
// even when the preview factors constant columns out of the row stream.
function tableRun(lines:string[], start:number) {
  const title = lines[start];
  const offsets = [...title.matchAll(/\S+/g)].map(m => m.index!);
  if (offsets.length > 40) return;
  const aligned = (line:string) => /^[a-z0-9][a-z0-9./-]* +/.test(line) &&
    offsets.every(i => line[i] && line[i] !== ' ' && (!i || line[i-1] === ' '));
  let end = start+1;
  while (end < lines.length && aligned(lines[end])) end++;
  if (end-start < 9 || (end+1 < lines.length && !header.test(lines[end]) && aligned(lines[end+1]))) return;
  const source = lines.slice(start,end).join('\n');
  const compact = kubeColumns(source);
  if (!compact) return;
  const preview = `[Columns: ${title}]\n${compact}`;
  if (preview.length < source.length) return {end,preview};
}

export function batchPreview(command:string,text:string):string | undefined {
  if (text.length > 131072 || Buffer.byteLength(text) > 131072 || /[\x00-\x08\x0b-\x1f\x7f]/.test(text) ||
      /^(?:\[(?:Prefix |Columns:|Showing (?:last|lines)|Partial result:|(?:Output )?truncated)|Complete table:|All rows: |Command (?:aborted|timed out|exited with code))/im.test(text)) return;
  const kinds = batchKinds(command);
  if (!kinds) return;
  const lines = text.split('\n'), out:string[] = [];
  for (let i = 0; i < lines.length;) {
    if (kinds.columns && header.test(lines[i])) {
      const table = tableRun(lines,i);
      if (table) { out.push(table.preview); i = table.end; continue; }
    }
    i = appendRun(lines,i,out,kinds.search);
  }
  const preview = out.join('\n');
  if (Buffer.byteLength(text)-Buffer.byteLength(preview) >= 512) return preview;
}

function appendRun(lines:string[], i:number, out:string[], search:boolean) {
  const prefix = search && numbered.exec(lines[i])?.[1];
  if (!prefix) { out.push(lines[i]); return i+1; }
  let end = i+1;
  while (end < lines.length && numbered.exec(lines[end])?.[1] === prefix) end++;
  const label = '[Prefix next ' + (end-i) + ' lines with ' + prefix + ']';
  if (end-i >= 3 && prefix.length*(end-i) > label.length+1) {
    out.push(label);
    while (i < end) out.push(lines[i++].slice(prefix.length));
  } else while (i < end) out.push(lines[i++]);
  return end;
}

// A batch can include unrelated output. Factor only exact adjacent prefixes,
// never attribute a row to a command or infer where a shell pipeline ends.
export function searchRuns(command: string, text: string) {
  if (command.length > 8192 || !/(?:[;\n]|&&)/.test(command) || /#\s*raw|--json|--heading|--null|\$\(|\x60/.test(command) ||
      !/(?:^|[;\n]|&&)[ \t]*(?:rg|grep) +(?:--line-number|-[a-zA-Z]*n[a-zA-Z]*) /.test(command) ||
      text.length < 2000 || Buffer.byteLength(text) > 131072 || /[\x00-\x08\x0b-\x1f]|^\[Prefix /m.test(text)) return;
  const lines = text.split('\n'), out: string[] = [];
  if (!lines.some(line => line && !numbered.test(line))) return;
  for (let i=0; i<lines.length;) i = appendRun(lines,i,out,true);
  const preview = out.join('\n');
  if (text.length - preview.length < 512) return;
  let prefix = '', remaining = 0, index = 0;
  for (const line of out) {
    const header = /^\[Prefix next (\d+) lines with ([\w./@+-]+:)\]$/.exec(line);
    if (header) {
      if (remaining) return;
      prefix = header[2]; remaining = Number(header[1]);
    } else {
      if (lines[index++] !== (remaining ? prefix + line : line)) return;
      if (remaining) remaining--;
    }
  }
  if (!remaining && index === lines.length) return preview;
}
