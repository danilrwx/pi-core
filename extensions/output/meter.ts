import { recordSavings, type Category } from '../lib/local-savings.ts';
import { classifierStats } from '../lib/classifier-stats.ts';
import { safeGrep } from './literals.ts';
import { createHash } from 'node:crypto';
import type { ToolResultEvent } from '@earendil-works/pi-coding-agent';
import { featureConfig } from '../lib/classifier-config.ts';

type Row = { session:string; calls:number; raw:number; sent:number; repeated:number; grouped:number; chars:number; removed:number; overlap:number; restored:number; preview:number };
const readers = new Set(['read','grep','find','ls']);
const names = new Set([...readers,'bash','edit','write','codemode','background_job','output_read']);

export function reduction(row:Row, before:string, after:string, category?:Category) {
  const bytes = Buffer.byteLength(before) - Buffer.byteLength(after);
  if (category) recordSavings(row.session,category,bytes);
  row.sent -= bytes;
  row.removed += before.length - after.length;
}

export function outputMeter() {
  const sessions = new Map<string,Map<string,Row>>();
  function report(session:string) {
    const rows = sessions.get(session);
    if (!rows?.size) return '';
    let raw = 0, sent = 0, chars = 0, removed = 0;
    for (const row of rows.values()) {
      raw += row.raw; sent += row.sent; chars += row.chars; removed += row.removed;
    }
    const jev = classifierStats().find(s => s.feature === 'output');
    const summary = [
      '\nToken Saver · session · UTF-8 bytes at filter (before → after)',
      'Total: ' + raw + ' → ' + sent + ' · reduced ' + (raw-sent) + ' (' + ((raw-sent)*100/raw).toFixed(1) + '%)',
      'Estimated text tokens (~4 chars/token): ' + Math.ceil(chars/4) + ' → ' + Math.ceil((chars-removed)/4),
      'Original pages: ' + (rows.get('output_read')?.restored ?? 0) + ' · provider usage: /usage · cache: /cache',
    ];
    if (jev) summary.push('Jev output (process): ' + jev.calls + ' calls · ' + jev.errors + ' errors · cost ' + (jev.cost === undefined ? 'unknown' : '$' + jev.cost.toFixed(6)));
    for (const [name,r] of rows) summary.push(name + ' ×' + r.calls + ': ' + r.raw + ' → ' + r.sent +
      (r.repeated ? ' · repeat (shadow) ' + r.repeated : '') + (r.overlap ? ' · line overlap (shadow) ' + r.overlap : '') +
      (r.preview ? ' · preview −' + r.preview : '') + (r.grouped ? ' · grep preview −' + r.grouped : ''));
    return summary.join('\n');
  }
  // Hashes are local to one extension instance and one agent turn. Never use a
  // hit to change a read: compaction may have already removed the first copy.
  // Match exact content at the same path and line. Do not retain source or paths.
  const lines = new Set<string>();
  function overlap(session:string, path:string, offset:number, text:string) {
    const hash = createHash('sha256').update(JSON.stringify([session,path]));
    let total = 0;
    for (const line of text.replace(/\n\n\[\d+ more lines in file\. Use offset=\d+ to continue\.\]$/, '').split('\n')) {
      const n = offset++;
      if (!line.trim()) continue;
      const key = hash.copy().update(':'+n+':').update(line).digest('hex');
      if (lines.has(key)) total += Buffer.byteLength(line);
      else if (lines.size < 8192) lines.add(key);
    }
    return total;
  }
  const seen = new Set<string>();
  function record(session:string, event:ToolResultEvent) {
    if (!session || event.parentToolCallId !== undefined) return;
    const bytes = event.content.reduce((n,p) => n + (p.type === 'text' ? Buffer.byteLength(p.text) : 0), 0);
    if (!bytes) return;
    let rows = sessions.get(session);
    if (!rows) {
      if (sessions.size >= 64) sessions.delete(sessions.keys().next().value!);
      sessions.set(session, rows = new Map());
    }
    const key = names.has(event.toolName) ? event.toolName : 'other';
    const row = rows.get(key) ?? {session,calls:0,raw:0,sent:0,repeated:0,grouped:0,chars:0,removed:0,overlap:0,restored:0,preview:0};
    rows.set(key,row);
    row.calls++;
    row.chars += event.content.reduce((n,p) => n + (p.type === 'text' ? p.text.length : 0), 0);
    if (key === 'output_read' && !event.isError) row.restored++;
    row.raw += bytes;
    row.sent += bytes;
    const part = event.content[0];
    if (event.toolName === 'read' && !event.isError && !event.details && event.content.length === 1 && part.type === 'text' &&
        typeof event.input?.path === 'string' && bytes <= 64 * 1024 &&
        (event.structuredContent === undefined || event.structuredContent === part.text) &&
        !/(?:^|\/)(?:skills?\/|docs?\/)|\.(?:mdx?|rst|txt)$/i.test(event.input.path)) {
      const start = event.input.offset ?? 1;
      if (typeof start === 'number' && Number.isSafeInteger(start) && start > 0) row.overlap += overlap(session,event.input.path,start,part.text);
    }
    if (readers.has(event.toolName) && !event.isError && bytes >= 2000 && event.content.length === 1 && part.type === 'text' &&
        !event.details && (event.structuredContent === undefined || event.structuredContent === part.text) &&
        event.input && !('limit' in event.input || 'offset' in event.input) &&
        !(event.toolName === 'read' && /(?:^|\/)(?:skills?\/|docs?\/)|\.(?:mdx?|rst|txt)$/i.test(String(event.input.path)))) {
      try {
        const digest = createHash('sha256').update(JSON.stringify([session,event.toolName,event.input,part.text])).digest('hex');
        if (seen.has(digest)) row.repeated += bytes;
        else if (seen.size < 256) seen.add(digest);
      } catch { /* Unknown tool arguments are not candidates. */ }
    }
    return row;
  }
  return {record, report, reset: () => { seen.clear(); lines.clear(); }};
}

// Pi grep: only complete match lines with unambiguous relative paths. Preserve
// line numbers, ordering, spaces and every source literal. Reject context lines.
export function groupMatches(event:ToolResultEvent) {
  const part = event.content[0];
  if (event.toolName !== 'grep' || event.parentToolCallId !== undefined || event.isError || event.details ||
      event.structuredContent !== undefined || event.content.length !== 1 || part.type !== 'text' ||
      part.text.length > 128 * 1024 || Buffer.byteLength(part.text) < 2000 || !event.input ||
      'context' in event.input || 'offset' in event.input || 'limit' in event.input) return;
  return groupRows(part.text, false);
}

// Deliberately not a shell parser: allow one direct rg invocation only.
const numberedRg = /^rg -n (?:-w )?(?:-C ?([1-9]\d?) (?:-w )?)?(?:'[^'\r\n-][^'\r\n]*'|[\w.]+)(?: [\w./@+][\w./@+-]*)*$/;
const filesRg = /^rg --files(?: [\w./@+][\w./@+-]*)*$/;
const searchPath = /^[\p{L}\p{N}_./@+ -]+$/u;

export function groupRg(command:unknown, text:string) {
  if (typeof command !== 'string' || /[\x00-\x1f]/.test(command) || text.length < 2000 ||
      text.length > 128 * 1024 || /[\x00-\x08\x0b-\x1f]/.test(text)) return;
  const files = filesRg.test(command), numbered = numberedRg.exec(command);
  if (!files && !numbered) return;
  const context = !!numbered?.[1];
  const end = text.endsWith('\n') ? '\n' : '';
  const body = end ? text.slice(0,-1) : text;
  const rows = body.split('\n');
  const grouped:string[] = [];
  let path = '', block = '', last = 0, matched = false, hasContext = false;
  for (const row of rows) {
    if (files) {
      if (!searchPath.test(row) || row.endsWith('/') || row === '--') return;
      grouped.push(row);
      continue;
    }
    if (context && row === '--') {
      if (!matched) return;
      grouped.push(row);
      block = ''; matched = false;
      continue;
    }
    // Context uses path-N-text instead of path:N:text. Take the first
    // delimiter and require the whole block to agree with its match path.
    const match = context ? /^([\p{L}\p{N}_./@+ -]+?)([:-])([1-9]\d*)\2/u.exec(row)
      : /^([\p{L}\p{N}_./@+ -]+)(:)([1-9]\d*):/u.exec(row);
    if (!match) return;
    const [,file,separator,number] = match;
    if (context) {
      const n = Number(number);
      if (!Number.isSafeInteger(n) || (block && (file !== block || n !== last+1))) return;
      block = file; last = n;
      if (separator === ':') matched = true;
      else hasContext = true;
    }
    if (path !== file) grouped.push('File: ' + (path = file));
    grouped.push(row.slice(file.length+1));
  }
  if (context && (!matched || !hasContext)) return;
  const plain = grouped.join('\n');
  const dirs = groupDirectories(grouped,files);
  // Preserve the familiar full path headers for marginal improvements.
  const output = plain.length - dirs.length >= 128 ? dirs : plain;
  if (body.length - output.length < 512) return;
  const valid = files || context || output !== plain ? verifySearch(rows,output,files) : safeGrep(body,output,true);
  if (valid) return output + end;
}

// Keep the order, including repeated directories. Compare sibling groups
// with a shared ancestor (for deep trees containing one result per folder).
function groupDirectories(lines:string[], files:boolean) {
  const label = files ? '' : 'File: ';
  let common:string | undefined, previous = '';
  const siblings:string[] = [];
  for (const line of lines) {
    if (!line.startsWith(label)) { siblings.push(line); continue; }
    const path = line.slice(label.length), dir = path.slice(0,path.lastIndexOf('/')+1);
    if (common === undefined) common = dir;
    else if (!dir.startsWith(common)) {
      let i = 0;
      while (i < common.length && common[i] === dir[i]) i++;
      common = i ? common.slice(0,common.lastIndexOf('/',i-1)+1) : '';
    }
    if (dir !== previous) {
      siblings.push('Dir: ' + (dir || '(root)'));
      previous = dir;
    }
    siblings.push(label + path.slice(dir.length));
  }
  const local = siblings.join('\n');
  if (!common) return local;
  const prefix = common;
  const shared = ['Dir: ' + prefix,...lines.map(line => line.startsWith(label) ? label + line.slice(label.length+prefix.length) : line)].join('\n');
  return shared.length < local.length ? shared : local;
}

// Decode the rendered headers independently and compare every original row,
// including separators and the distinction between context and match lines.
function verifySearch(rows:string[], output:string, files:boolean) {
  let dir = '', path = '', index = 0;
  for (const line of output.split('\n')) {
    if (line.startsWith('Dir: ')) { dir = line === 'Dir: (root)' ? '' : line.slice(5); path = ''; continue; }
    if (files) {
      if (rows[index++] !== dir + line) return false;
    } else if (line.startsWith('File: ')) path = dir + line.slice(6);
    else if (line === '--') {
      if (rows[index++] !== line) return false;
    } else {
      const separator = /^[1-9]\d*([:-])/.exec(line)?.[1];
      if (!path || !separator || rows[index++] !== path + separator + line) return false;
    }
  }
  return index === rows.length;
}

function groupRows(text:string, rg:boolean) {
  const lines:string[] = [];
  let previous = '';
  for (const line of text.split('\n')) {
    const match = /^([\p{L}\p{N}_./@+ -]+):([1-9]\d*:.*)$/u.exec(line);
    if (!match) return;
    if (match[1] !== previous) lines.push('File: ' + (previous = match[1]));
    lines.push(match[2]);
  }
  const output = lines.join('\n');
  if (text.length - output.length >= 512 && safeGrep(text,output,rg)) return output;
}

export function filterMatches(event:ToolResultEvent, row:Row | undefined) {
  if (!row) return;
  const output = groupMatches(event);
  if (!output) return;
  const mode = featureConfig('output').mode;
  if (mode === 'off') return;
  const before = event.content[0].type === 'text' ? event.content[0].text : '';
  const delta = Buffer.byteLength(before) - Buffer.byteLength(output);
  if (mode !== 'local' && (mode !== 'on' || !row.grouped)) { row.grouped += delta; return; }
  reduction(row,before,output,'Search');
  return {content:[{type:'text' as const,text:output}]};
}

function completeBash(event:ToolResultEvent) {
  const part = event.content[0], data = event.structuredContent;
  if (event.toolName !== 'bash' || event.content.length !== 1 ||
      part.type !== 'text' || part.text.length < 512 || part.text.length > 128 * 1024 || !data || typeof data !== 'object' ||
      Array.isArray(data) || !('exit_code' in data) || data.truncated !== false || typeof data.output !== 'string') return;
  if (event.isError) {
    if (event.parentToolCallId !== undefined || data.exit_code !== 1 ||
        part.text !== data.output + '\n\nCommand exited with code 1') return;
  } else if (data.exit_code !== 0 || data.output !== part.text) return;
  return {part,data};
}

// Nested calls are observations only. Accept an outer script result only when
// it exactly reproduces one complete Bash output or its SDK JSON envelope.
export function bashReturns() {
  type Complete = NonNullable<ReturnType<typeof completeBash>>;
  const pending = new Map<string,{session:string; id:string; command:string; bash:Complete}>();
  function match(event:ToolResultEvent, session?:string) {
    const bash = completeBash(event);
    if (event.parentToolCallId !== undefined) {
      const command = event.input?.command;
      if (bash && session && typeof command === 'string' && pending.size < 12 && featureConfig('output').mode !== 'off') {
        pending.set(event.parentToolCallId,{session,id:event.toolCallId,command,bash});
      }
      return;
    }
    if (bash) return {...bash,command:event.input?.command,script:false,json:false,before:bash.part.text};
    if (event.toolName !== 'codemode') return;
    const saved = pending.get(event.toolCallId);
    pending.delete(event.toolCallId);
    const [header,body] = event.content;
    const details = event.details as {fullOutputPath?:string; calls?:{id:string;name:string;status:string}[]} | undefined;
    const call = details?.calls?.length === 1 ? details.calls[0] : undefined;
    if (!saved || saved.session !== session || event.isError || details?.fullOutputPath || event.structuredContent !== undefined ||
        call?.id !== saved.id || call.name !== 'bash' || call.status !== 'ok' || event.content.length !== 2 ||
        header.type !== 'text' || !header.text.startsWith('Script completed\n') || body.type !== 'text') return;
    const json = body.text !== saved.bash.part.text;
    if (json) {
      try { if (body.text !== JSON.stringify(saved.bash.data)) return; }
      catch { return; } // A third-party wrapper can supply non-JSON metadata.
    }
    return {...saved.bash,command:saved.command,script:true,json,before:body.text};
  }
  return {match,clear:() => pending.clear()};
}

// A batch can include unrelated output. Factor only exact adjacent prefixes,
// never attribute a row to a command or infer where a shell pipeline ends.
export function searchRuns(command: string, text: string) {
  if (!command.startsWith('rg -n ') || !/[;\n]/.test(command) || /# raw|--json|--heading/.test(command) ||
      text.length < 2000 || Buffer.byteLength(text) > 131072 || /[\x00-\x08\x0b-\x1f]|^\[Prefix /m.test(text)) return;
  const lines = text.split('\n'), out: string[] = [];
  const prefixes = lines.map(line => /^([\w./@+-]+:)[1-9]\d*:/.exec(line)?.[1]);
  if (!lines.some((line,i) => line && !prefixes[i])) return;
  for (let i = 0; i < lines.length;) {
    const prefix = prefixes[i];
    let end = i+1;
    if (prefix) while (prefixes[end] === prefix) end++;
    const label = '[Prefix next ' + (end-i) + ' lines with ' + prefix + ']';
    if (prefix && end-i >= 3 && prefix.length*(end-i) > label.length+1) {
      out.push(label);
      while (i < end) out.push(lines[i++].slice(prefix.length));
    } else while (i < end) out.push(lines[i++]);
  }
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
