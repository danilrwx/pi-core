import { recordSavings } from '../lib/local-savings.ts';
import { sourceDump, sourcePreview } from './bash-preview.ts';
import { featureConfig } from '../lib/classifier-config.ts';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const HEAD_LINES = 80;
const HEAD_BYTES = 12 * 1024;

const SCAN_BYTES = 1024 * 1024;
const MAX_HITS = 6;

// A protected line need not be a diagnostic: locations, version numbers and
// credentials are reasons not to fold text, not reasons to surface more of it.
const failure = /\b(?:fail(?:ed|ure)?|fatal|panic|traceback|assertion|denied|timeout|timed out|oomkilled|segfault|not ok|err|exit (?:code |status )?[1-9]\d*|HTTP(?:\/\d(?:\.\d)?)? [45]\d\d)\b|(?:error|exception)\b|ошиб|сбой|✗|❌|✖/i;
const zeroCount = /\b(?:0 (?:errors?|failed|failures?|warnings?)|(?:fail(?:ed|ures?)?|errors?|warnings?)[:= ]+0)\b/gi;
const warning = /\b(?:warn(?:ing)?|deprecated|retrying|flaky)\b|предупреж|⚠/i;
const privateData = /password|passwd|secret|credential|api[-_ ]?key|private[-_ ]?key|token|authorization|bearer\s|(?:ghp_|github_pat_|glpat-|AKIA|sk-)[\w-]+|:\/\/[^\s/]+@/i;

function diagnostics(data: Buffer, first: number, last: number) {
  if (data.includes(0)) return '';
  type Hit = {line:number; text:string};
  const errors: Hit[] = [], warnings: Hit[] = [];
  let start = 0;
  for (let line = 1; line <= last && line <= 100_000; line++) {
    const end = data.indexOf(10, start);
    if (end < 0) break; // Never include a partial record at the scan boundary.
    const offset = start;
    start = end + 1;
    if (line < first || end-offset > 512 || end === offset) continue;
    const text = stripVTControlCharacters(data.toString('utf8', offset, end)).replace(/\r$/, '');
    const message = text.replace(zeroCount,'');
    const hits = failure.test(message) ? errors : warning.test(message) ? warnings : undefined;
    if (!hits || /[\p{Cc}\p{Cf}\uFFFD]/u.test(text.replaceAll('\t','')) || privateData.test(text) || hits.some(hit => hit.text === text)) continue;
    // Reserve the final slot for the latest distinct diagnostic in a noisy run.
    hits[Math.min(hits.length, MAX_HITS - 1)] = {line,text};
  }
  const selected = errors.concat(warnings).slice(0, MAX_HITS).sort((a,b) => a.line-b.line);
  return selected.length ? '[selected middle diagnostics]\n' + selected.map(h => `${h.line}: ${h.text}\n`).join('') : '';
}

/** Read only a bounded prefix, even when Pi spooled a huge log. */
async function readPreview(path: string, maxLines: number, maxBytes: number, last = 0) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return {head:'',middle:''};
    const buffer = Buffer.allocUnsafe(last ? Math.max(maxBytes, Math.min(stat.size, SCAN_BYTES)) : maxBytes);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const data = buffer.subarray(0, bytesRead);
    const lines = data.subarray(0,maxBytes).toString('utf8').split('\n', maxLines);
    const head = lines.join('\n');
    const middle = last > lines.length && !/^diff --git /m.test(head)
      ? diagnostics(data,lines.length+1,last) : '';
    return {head,middle};
  } finally { await file.close(); }
}

export async function readHead(path: string, maxLines = HEAD_LINES, maxBytes = HEAD_BYTES): Promise<string> {
  return (await readPreview(path,maxLines,maxBytes)).head;
}

interface Truncation { truncated?: boolean; totalLines?: number; outputLines?: number }

export default function bashHeadTail(pi: ExtensionAPI) {
  pi.on("tool_result", async (event, ctx) => {
    if (event.toolName !== "bash" || event.parentToolCallId !== undefined) return;
    const details = event.details as { fullOutputPath?: string; truncation?: Truncation } | undefined;
    const path = details?.fullOutputPath;
    const truncation = details?.truncation;
    if (!path || !truncation?.truncated) return;
    const total = truncation.totalLines ?? 0;
    const shown = truncation.outputLines ?? 0;
    if (total && total <= shown + HEAD_LINES) return;
    const part = event.content.find((entry) => entry.type === "text");
    if (!part || part.type !== "text" || part.text.includes("[first lines of output]")) return;
    try {
      const mode = featureConfig('output').mode;
      const enabled = mode !== 'off' && mode !== 'shadow';
      const source = sourceDump(event.input?.command);
      const scan = enabled && !source && Number.isSafeInteger(total) && Number.isSafeInteger(shown) && shown > 0;
      const {head,middle} = await readPreview(path, HEAD_LINES, HEAD_BYTES, scan ? total - shown : 0);
      if (!head.trim()) return;
      if (!event.isError && enabled && source) {
        // Pi already spooled the original. Replace its tail notice rather than
        // claiming the entire native tail is still visible.
        const marker = part.text.lastIndexOf('\n\n[Showing lines ');
        if (marker > 0 && part.text.endsWith('Full output: ' + path + ']')) {
          const page = sourcePreview(head + '\n' + part.text.slice(0,marker), true);
          if (page) {
            const output = page + '\n[Full output: ' + path + ']';
            // Compare against Pi's native tail, not the full spooled file.
            recordSavings(ctx?.sessionManager?.getSessionId(), 'Bash source', Buffer.byteLength(part.text) - Buffer.byteLength(output));
            part.text = output;
            return;
          }
        }
      }
      const prefix = `[first lines of output]\n${head}\n${middle}[... ${middle ? 'other ' : ''}middle omitted; full output: ${path}]\n\n[last lines]\n`;
      part.text = prefix + part.text;
    } catch { /* Keep the original tail if the full log disappeared. */ }
  });
}
