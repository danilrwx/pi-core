import { access, constants } from 'node:fs/promises';
import { recordSavings, recordUnfiltered } from '../lib/local-savings.ts';
import { repeatedReads } from './repeated.ts';
import { goJson } from './go-json.ts';
import { batchPreview, searchRuns } from './batch.ts';
import { opsLogs } from './ops-logs.ts';
import { opsDocument, opsJson, kubeColumns } from './ops-table.ts';
import { table, ranges } from './structured.ts';
import { siftPath, siftPreview } from './sift.ts';
import { logPreview, sourceDump, sourcePreview } from './bash-preview.ts';
import { readPreview } from './read-preview.ts';
import { originalStore } from './originals.ts';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { classify } from '../lib/classifier.ts';
import { applied, hasSample, resetSample } from '../lib/classifier-stats.ts';
import { classifierConfig, saveClassifier, preview, policyKey, featureConfig, setFeatureMode } from '../lib/classifier-config.ts';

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
    recordSavings(session,'Repeated reads',Buffer.byteLength(before) - Buffer.byteLength(after)));
  let siftSample:string | object | undefined;
  pi.on('agent_start', () => { meter.reset(); pending.clear(); });
  pi.on('agent_end', () => { pending.clear(); });
  pi.registerCommand('output', {
    description: 'Filter repetitive Bash output, inspect Token Saver statistics or show an original result.',
    getArgumentCompletions: prefix => completeArgs(prefix, ['local', 'auto', 'on', 'off', 'shadow', 'status', 'show', 'sift'], {sift:['shadow','on','off']}, {
      sift: 'Optional local Sift fallback',
      local: 'Local filters only', auto: 'Preview once before filtering', on: 'Enable after preview', off: 'Disable filtering',
      shadow: 'Preview without changing output', status: 'Show current mode', show: 'Open the original by ID',
    }),
    async handler(args, ctx) {
      const [mode, id, extra] = args.trim().split(/\s+/);
      if (mode === 'sift') {
        const root = classifierConfig();
        if (!root) return ctx.ui.notify('Invalid classifier.json. Check /jev status.', 'error');
        if (extra || (id !== 'shadow' && id !== 'on' && id !== 'off')) return ctx.ui.notify('Use /output sift shadow|on|off. Binary: '+siftPath(), 'info');
        if (id === 'on' && root.sift !== 'on' && (root.sift !== 'shadow' || siftSample !== (ctx.sessionManager?.getSessionId() ?? ctx))) {
          return ctx.ui.notify('Run /output sift shadow and review a Sift preview first.', 'warning');
        }
        if (id !== 'off') {
          try { await access(siftPath(),constants.X_OK); }
          catch { return ctx.ui.notify('Install a trusted Sift executable at '+siftPath(), 'warning'); }
        }
        await saveClassifier({...root,sift:id});
        siftSample = undefined;
        return ctx.ui.notify('Sift: '+id+'. Binary: '+siftPath(), 'info');
      }
      if (mode === 'show') {
        if (!id || extra) return ctx.ui.notify('Use /output show ID', 'error');
        const original = originals.get(id, ctx.sessionManager?.getSessionId() ?? ctx);
        if (!original) {
          return ctx.ui.notify('Original unavailable or expired.', 'warning');
        }
        await ctx.ui.editor('Original output (edits discarded)', original.text);
        return;
      }
      const config = featureConfig('output');
      if (!config.order.length) return ctx.ui.notify('Invalid classifier.json. Check /jev status.', 'error');
      if (!id && (!mode || mode === 'status')) {
        const last = ctx.sessionManager?.getBranch?.().slice().reverse().find(e => e.type === 'message' && e.message.role === 'assistant');
        const info = last?.type === 'message' && last.message.role === 'assistant' ? providerReport(last.message.usage) : '';
        return ctx.ui.notify(`Output filter: ${config.mode}. Sift: ${classifierConfig()?.sift ?? 'off'}. For generated diffs, end git diff with # overview.${meter.report(ctx.sessionManager?.getSessionId())}${info}`, 'info');
      }
      if (id || (mode !== 'local' && mode !== 'auto' && mode !== 'off' && mode !== 'shadow' && mode !== 'on')) {
        return ctx.ui.notify('Use /output [local|auto|on|off|shadow|status], /output sift shadow|on|off or /output show ID', 'error');
      }
      if (mode === 'on' && config.mode !== 'on' && (config.mode !== 'shadow' || !hasSample('output', policyKey('output')))) {
        return ctx.ui.notify('Run /output shadow and review a suggestion first.', 'warning');
      }
      await setFeatureMode('output', mode);
      resetSample('output');
      ctx.ui.notify(`Output filter: ${mode}`, 'info');
    },
  });
  pi.on('tool_result', async (event, ctx) => {
    const row = meter.record(ctx.sessionManager?.getSessionId(),event);
    if (event.toolName === "read" && !ctx.signal?.aborted) {
      const mode = featureConfig("output").mode;
      if (mode === "off" || mode === "shadow") return;
      repeated(event,ctx);
      const page = readPreview(event);
      if (page && row && event.content[0].type === "text") reduction(row,event.content[0].text,page.structuredContent,'Read');
      return page;
    }
    if (event.toolName === 'grep' && !ctx.signal?.aborted) return filterMatches(event,row);
    if (ctx.signal?.aborted) return;
    const bash = pending.match(event,ctx.sessionManager?.getSessionId());
    if (!bash) return;
    const {part,data,command,script,json,before} = bash;
    const root = classifierConfig();
    const config = featureConfig('output',root);
    if (config.mode === 'off') return;
    if (typeof command !== 'string' || /\s# raw\s*$/.test(command)) return;
    const missed = () => {
      if (!script && row) recordUnfiltered(row.session,command,Buffer.byteLength(before));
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
    let page = failed ?? summary ?? rows ?? blocks ?? repeats ?? grouped ?? log ?? (sourceDump(command) && sourcePreview(part.text));
    const plan = page || structured ? undefined : candidate(part.text, command);
    const session = ctx.sessionManager?.getSessionId() ?? ctx;
    let sift: Awaited<ReturnType<typeof siftPreview>>;
    if (!plan && !page) {
      if (script || !root?.sift || root.sift === 'off') return missed();
      sift = await siftPreview(command,part.text,ctx.signal);
      if (!sift) return missed();
      if (ctx.signal?.aborted || session !== (ctx.sessionManager?.getSessionId() ?? ctx) ||
          JSON.stringify(root) !== JSON.stringify(classifierConfig())) return;
      page = sift.output;
    }
    const local = !plan || plan.kindsPresent.every(kind => kind === 'duplicates' || kind === 'progress') ||
      (plan.kindsPresent.length === 1 && (plan.kindsPresent[0] === 'build' ||
        (plan.kindsPresent[0] === 'tests' && confirmedTests(command,part.text))));
    if (!local && (script || config.mode === 'local')) return missed();
    const render = (output:string) => json ? JSON.stringify({...data,output}) : output;
    const shadow = local ? config.mode === 'shadow' || (!!sift && root?.sift === 'shadow') : preview('output', config.mode);
    const format = mixed ? 'Bash batches' : events ? 'Go JSON' : rows ? api?.category ?? 'Tables' : repeats ? 'Ops logs' : blocks ? 'Ranges' : undefined;
    try {
      let compact: {output:string; summary:string} | undefined;
      if (page) compact = {output:page, summary:format ?? (sift ? 'Sift' : failed ? 'passing Go tests' : status ? 'repeated status directories' : grouped ? 'repeated search paths' : log ? 'log records' : 'source lines')};
      let key = 'local';
      if (!page && plan) {
        const approved = new Set<typeof plan.kindsPresent[number]>();
        if (local) {
          for (const kind of plan.kindsPresent) approved.add(kind);
        } else {
          const timeout = AbortSignal.timeout(config.timeoutMs);
          const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
          const {key: model, result} = await classify(ctx, plan.request(), signal, 'output');
          key = model;
          if (signal.aborted || session !== (ctx.sessionManager?.getSessionId() ?? ctx) ||
              JSON.stringify(featureConfig('output')) !== JSON.stringify(config)) return;
          for (const kind of plan.kindsPresent) {
            const answer = result.answers?.[kind];
            if (answer?.type !== 'bool' || !Number.isFinite(answer.probability) || answer.probability < 0 || answer.probability > 1) return;
            if (answer.probability >= config.threshold) approved.add(kind);
          }
        }
        compact = plan.render(approved);
      }
      if (shadow) {
        if (row && compact) row.preview += Buffer.byteLength(before) - Buffer.byteLength(render(compact.output));
        if (sift) {
          siftSample = session;
          ctx.ui.notify('Sift preview: '+sift.before+' → '+sift.after+' o200k_base tokens before recovery notice. Output unchanged.', 'info');
          return;
        }
        if (format && compact) ctx.ui.notify(format + ' preview: ' + before.length + ' → ' + compact.output.length + ' characters before recovery notice. Output unchanged.', 'info');
        else ctx.ui.notify(`${key}: ${compact ? `would omit ${compact.summary}` : 'would keep full output'}. Output unchanged.`, 'info');
      } else if (compact) {
        const id = originals.save(session, event.toolCallId, part.text, script ? 'codemode' : 'bash', !!event.isError);
        // Keep recovery model-only. The SDK excludes tools outside an explicit allowlist.
        const active = pi.getActiveTools?.();
        const defaults = pi.getSettings?.().defaultTools;
        // Only extend the stock set or modifier-only profiles that did not opt out.
        const allowLazy = defaults === undefined || (Array.isArray(defaults) && defaults.length > 0 &&
          defaults.every(name => typeof name === 'string' && /^[+-]/.test(name) && name !== '-output_read'));
        if (allowLazy && active?.includes("bash") && !active.includes("output_read") &&
            pi.getAllTools?.().some(t => t.name === "output_read" && t.exposure === "model-only")) {
          pi.setActiveTools([...active, "output_read"]);
        }
        const reader = pi.getActiveTools?.().includes('output_read') ? ' or output_read by ID' : '';
        const previewText = `${compact.output}\n[Original: /output show ${id}${reader} (last 12, 30 min)]`;
        const output = render(previewText);
        if (row) {
          const kind = plan?.kindsPresent[0];
          const category = script ? 'CodeMode' : !local ? undefined : format ?? (sift ? 'Sift' : failed ? 'Tests' : status ? 'Git status' : grouped ? 'Search' : log ? 'Bash log' : page ? 'Bash source' :
            kind === 'build' ? 'Build' : kind === 'tests' ? 'Tests' : 'Repeats/progress');
          reduction(row,before,output,category);
        }
        if (!local) applied('output', {savedChars:part.text.length - output.length});
        // Preserve the native status and structured data for failures and structured previews.
        if (script) return {content:[event.content[0],{type:'text' as const,text:output}]};
        if (failed || sift || format || batch) return {content:[{type:'text' as const,text:output}],structuredContent:data};
        return {content: [{type: 'text' as const, text: output}], structuredContent: {...data, output}};
      }
    } catch { /* Classification must never turn a successful command into a failure. */ }
  });
}
