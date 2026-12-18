import { logPreview, sourceDump, sourcePreview } from './bash-preview.ts';
import { readPreview } from './read-preview.ts';
import { originalStore } from './originals.ts';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { classify } from '../lib/classifier.ts';
import { applied, hasSample, resetSample } from '../lib/classifier-stats.ts';
import { preview, policyKey, featureConfig, setFeatureMode } from '../lib/classifier-config.ts';

import { completeFirstWords } from '../lib/complete.ts';
import { bashReturns, groupRg, filterMatches, outputMeter, reduction } from './meter.ts';
import { candidate, confirmedTests, groupStatus, shortStatus } from './compact.ts';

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
  pi.on('agent_start', () => { meter.reset(); pending.clear(); });
  pi.on('agent_end', () => { pending.clear(); });
  pi.registerCommand('output', {
    description: 'Filter repetitive Bash output, inspect Token Saver statistics or show an original result.',
    getArgumentCompletions: prefix => completeFirstWords(prefix, ['local', 'auto', 'on', 'off', 'shadow', 'status', 'show'], {
      local: 'Local filters only', auto: 'Preview once before filtering', on: 'Enable after preview', off: 'Disable filtering',
      shadow: 'Preview without changing output', status: 'Show current mode', show: 'Open the original by ID',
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
      const config = featureConfig('output');
      if (!config.order.length) return ctx.ui.notify('Invalid classifier.json. Check /jev status.', 'error');
      if (!id && (!mode || mode === 'status')) {
        const last = ctx.sessionManager?.getBranch?.().slice().reverse().find(e => e.type === 'message' && e.message.role === 'assistant');
        const info = last?.type === 'message' && last.message.role === 'assistant' ? providerReport(last.message.usage) : '';
        return ctx.ui.notify(`Output filter: ${config.mode}. For generated diffs, end git diff with # overview.${meter.report(ctx.sessionManager?.getSessionId())}${info}`, 'info');
      }
      if (id || (mode !== 'local' && mode !== 'auto' && mode !== 'off' && mode !== 'shadow' && mode !== 'on')) {
        return ctx.ui.notify('Use /output [local|auto|on|off|shadow|status] or /output show ID', 'error');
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
      const page = readPreview(event);
      if (page && row && event.content[0].type === "text") reduction(row,event.content[0].text,page.structuredContent,'Read');
      return page;
    }
    if (event.toolName === 'grep' && !ctx.signal?.aborted) return filterMatches(event,row);
    if (ctx.signal?.aborted) return;
    const bash = pending.match(event,ctx.sessionManager?.getSessionId());
    if (!bash) return;
    const {part,data,command,script,json,before} = bash;
    const config = featureConfig('output');
    if (config.mode === 'off') return;
    const status = shortStatus(command);
    const grouped = status ? groupStatus(part.text) : groupRg(command,part.text);
    const log = logPreview(command,part.text);
    const page = grouped ?? log ?? (sourceDump(command) && sourcePreview(part.text));
    const plan = page ? undefined : candidate(part.text, command);
    if (!plan && !page) return;
    const local = !plan || plan.kindsPresent.every(kind => kind === 'duplicates' || kind === 'progress') ||
      (plan.kindsPresent.length === 1 && (plan.kindsPresent[0] === 'build' ||
        (plan.kindsPresent[0] === 'tests' && confirmedTests(command,part.text))));
    if (!local && (script || config.mode === 'local')) return;
    const render = (output:string) => json ? JSON.stringify({...data,output}) : output;
    const shadow = local ? config.mode === 'shadow' : preview('output', config.mode);
    const session = ctx.sessionManager?.getSessionId() ?? ctx;
    try {
      let compact: {output:string; summary:string} | undefined;
      if (page) compact = {output:page, summary:status ? 'repeated status directories' : grouped ? 'repeated search paths' : log ? 'log records' : 'source lines'};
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
        ctx.ui.notify(`${key}: ${compact ? `would omit ${compact.summary}` : 'would keep full output'}. Output unchanged.`, 'info');
      } else if (compact) {
        const id = originals.save(session, event.toolCallId, part.text, script ? 'codemode' : 'bash');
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
          const category = script ? 'CodeMode' : !local ? undefined : status ? 'Git status' : grouped ? 'Search' : log ? 'Bash log' : page ? 'Bash source' :
            kind === 'build' ? 'Build' : kind === 'tests' ? 'Tests' : 'Repeats/progress';
          reduction(row,before,output,category);
        }
        if (!local) applied('output', {savedChars:part.text.length - output.length});
        if (script) return {content:[event.content[0],{type:'text' as const,text:output}]};
        return {content: [{type: 'text' as const, text: output}], structuredContent: {...data, output}};
      }
    } catch { /* Classification must never turn a successful command into a failure. */ }
  });
}
