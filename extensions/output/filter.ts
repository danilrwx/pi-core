import { outputEnabled, setOutputEnabled } from './settings.ts';
import { recordSavings, recordUnfiltered } from '../lib/local-savings.ts';
import { repeatedReads } from './repeated.ts';
import { goJson } from './go-json.ts';
import { batchPreview, searchRuns } from './batch.ts';
import { opsLogs } from './ops-logs.ts';
import { opsDocument, opsJson, kubeColumns } from './ops-table.ts';
import { table, ranges } from './structured.ts';
import { logPreview, sourceDump, sourcePreview } from './bash-preview.ts';
import { readPreview } from './read-preview.ts';
import { enableOutputTools, offerRelease } from './release.ts';
import { originalStore } from './originals.ts';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

import { completeArgs } from '../lib/complete.ts';
import { bashReturns, groupRg, filterMatches, outputMeter, reduction } from './meter.ts';
import { candidate, confirmedTests, failedGoPreview, groupStatus, shortStatus } from './compact.ts';

function providerReport(usage?: {input:number; output:number; cacheRead:number; cacheWrite:number; cost?:{total:number}}) {
  if (!usage) return '';
  const valid = (value:number) => Number.isSafeInteger(value) && value >= 0;
  const {input,output,cacheRead,cacheWrite} = usage;
  const total = [input,cacheRead,cacheWrite].every(valid) ? input + cacheRead + cacheWrite : undefined;
  const hit = total ? (100 * cacheRead / total).toFixed(1) + '%' : 'unknown';
  const amount = usage.cost?.total;
  const cost = amount && Number.isFinite(amount) && amount > 0 ? 'USD ' + amount.toFixed(6) : 'unknown';
  return '\nLast assistant · input ' + (valid(input) ? input : 'unknown') + ' · output ' + (valid(output) ? output : 'unknown') +
    ' · cache hit ' + hit + ' · cost ' + cost;
}

export default function outputFilter(pi: ExtensionAPI, originals = originalStore()) {
  const meter = outputMeter();
  const pending = bashReturns();
  const repeated = repeatedReads(pi, (session,before,after) =>
    recordSavings(session,'Repeated reads',Buffer.byteLength(before) - Buffer.byteLength(after)), outputEnabled);
  pi.on('agent_start', () => { meter.reset(); pending.clear(); });
  pi.on('agent_end', () => { pending.clear(); });
  pi.registerCommand('output', {
    description: 'Filter repetitive Bash output, inspect Token Saver statistics or show an original result.',
    getArgumentCompletions: prefix => completeArgs(prefix, ['on', 'off', 'status', 'show'], {}, {
      on: 'Enable local filtering', off: 'Disable filtering', status: 'Show current settings and statistics', show: 'Open the original by ID',
    }),
    async handler(args, ctx) {
      const [mode, id, extra] = args.trim().split(/\s+/);
      if (mode === 'show') {
        if (!id || extra) return ctx.ui.notify('Use /output show ID', 'error');
        const original = originals.get(id, ctx.sessionManager?.getSessionId() ?? ctx);
        if (!original) {
          return ctx.ui.notify('Original unavailable or expired.', 'warning');
        }
        await ctx.ui.editor('Original output (edits discarded)', original.text);
        return;
      }
      if (!id && (!mode || mode === 'status')) {
        const last = ctx.sessionManager?.getBranch?.().slice().reverse().find(e => e.type === 'message' && e.message.role === 'assistant');
        const info = last?.type === 'message' && last.message.role === 'assistant' ? providerReport(last.message.usage) : '';
        return ctx.ui.notify(`Output filter: ${outputEnabled() ? 'on' : 'off'}. For generated diffs, end git diff with # ranges.${meter.report(ctx.sessionManager?.getSessionId())}${info}`, 'info');
      }
      if (id || (mode !== 'off' && mode !== 'on')) {
        return ctx.ui.notify('Use /output [on|off|status] or /output show ID', 'error');
      }
      try { setOutputEnabled(mode === 'on'); }
      catch { return ctx.ui.notify('Could not update pi-core.json. Check the file and its permissions.', 'error'); }
      if (mode === 'off') pending.clear();
      ctx.ui.notify(`Output filter: ${mode}`, 'info');
    },
  });
  pi.on('tool_result', async (event, ctx) => {
    const row = meter.record(ctx.sessionManager?.getSessionId(),event);
    if (ctx.signal?.aborted || !outputEnabled()) return;
    // A direct start needs a handle and log, not a second copy of the command
    // and process registry. Keep full details, nested tool returns and any mode warning.
    if (event.toolName === 'background_job' && event.input.action === 'start') {
      const job = event.details, part = event.content[0];
      if (!row || event.isError || event.structuredContent !== undefined || event.content.length !== 1 ||
          part.type !== 'text' || !job || typeof job !== 'object' ||
          !('name' in job && typeof job.name === 'string' && 'log' in job && typeof job.log === 'string')) return;
      const original = JSON.stringify(job, null, 2) + '\n';
      if (!part.text.startsWith(original)) return;
      const text = JSON.stringify({name:job.name, log:job.log}) + '\n' + part.text.slice(original.length);
      reduction(row,part.text,text,'Background jobs');
      return {content:[{type:'text' as const,text}]};
    }
    if (event.toolName === 'read') {
      repeated(event,ctx);
      const page = readPreview(event);
      if (page && row && event.content[0].type === "text") reduction(row,event.content[0].text,page.structuredContent,'Read');
      return page;
    }
    if (event.toolName === 'grep') return filterMatches(event,row);
    const bash = pending.match(event,ctx.sessionManager?.getSessionId());
    if (!bash) return;
    const {part,data,command,script,json,before} = bash;
    if (typeof command !== 'string' || /\s# raw\s*$/.test(command)) return;
    const missed = () => {
      if (!script && row) recordUnfiltered(row.session,command,Buffer.byteLength(before));
      if (!script && !event.isError && !event.details) return offerRelease(pi, ctx, part.text);
    };
    // Never pass unsupported event streams or structured documents through generic line filters.
    const stream = command.startsWith('go test ') && command.split(' ').includes('-json');
    const ops = opsDocument(command);
    const document = ops || /^cat (?:-- )?[\w./-]+\.json$/.test(command);
    const patch = /^(?:git diff(?: --(?:cached|staged))?|glab mr diff(?: \d+)?|cat (?:-- )?[\w./-]+\.(?:diff|patch)) # ranges$/.test(command);
    const structured = stream || document || patch;
    const events = stream && typeof data.output === 'string' ? goJson(command,data.output,!!event.isError) : undefined;
    const failed = event.isError && !stream ? failedGoPreview(command,part.text) : undefined;
    if (event.isError && !events && !failed) return missed();
    const api = ops === 'json' ? opsJson(part.text) : undefined;
    const rows = ops === 'columns' ? kubeColumns(part.text) : ops ? api?.preview : document ? table(part.text) : undefined;
    const repeats = opsLogs(command,part.text);
    const blocks = patch ? ranges(part.text) : undefined;
    const status = shortStatus(command);
    const mixed = batchPreview(command,part.text);
    const batch = mixed ?? searchRuns(command,part.text);
    const grouped = status ? groupStatus(part.text) : batch ?? groupRg(command,part.text);
    const log = logPreview(command,part.text);
    const summary = events && event.isError ? events+'\n\nCommand exited with code 1' : events;
    const page = failed ?? summary ?? rows ?? blocks ?? repeats ?? grouped ?? log ?? (sourceDump(command) && sourcePreview(part.text));
    const plan = page || structured ? undefined : candidate(part.text, command);
    const session = ctx.sessionManager?.getSessionId() ?? ctx;
    if (!plan && !page) return missed();
    const local = !plan || plan.kindsPresent.every(kind => kind === 'duplicates' || kind === 'progress') ||
      (plan.kindsPresent.length === 1 && (plan.kindsPresent[0] === 'build' ||
        (plan.kindsPresent[0] === 'tests' && confirmedTests(command,part.text))));
    if (!local) return missed();
    const render = (output:string) => json ? JSON.stringify({...data,output}) : output;
    const format = mixed ? 'Bash batches' : events ? 'Go JSON' : rows ? api?.category ?? 'Tables' : repeats ? 'Ops logs' : blocks ? 'Ranges' : undefined;
    try {
      const compact = page || (plan && plan.render()?.output);
      if (!compact) return;
      const id = originals.save(session, event.toolCallId, part.text, script ? 'codemode' : 'bash', !!event.isError);
      // Keep recovery model-only. The SDK excludes tools outside an explicit allowlist.
      enableOutputTools(pi, ['output_read']);
      const reader = pi.getActiveTools?.().includes('output_read') ? ' or output_read by ID' : '';
      const previewText = `${compact}\n[Original: /output show ${id}${reader} (last 12, 30 min)]`;
      const output = render(previewText);
      if (row) {
        const kind = plan?.kindsPresent[0];
        const category = script ? 'CodeMode' : format ?? (failed ? 'Tests' : status ? 'Git status' : grouped ? 'Search' : log ? 'Bash log' : page ? 'Bash source' :
          kind === 'build' ? 'Build' : kind === 'tests' ? 'Tests' : 'Repeats/progress');
        reduction(row,before,output,category);
      }
      // Preserve the native status and structured data for failures and structured previews.
      if (script) return {content:[event.content[0],{type:'text' as const,text:output}]};
      if (failed || format || batch) return {content:[{type:'text' as const,text:output}],structuredContent:data};
      return {content: [{type: 'text' as const, text: output}], structuredContent: {...data, output}};
    } catch { /* Preserve the native result if preview or recovery fails. */ }
  });
}
