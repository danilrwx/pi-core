import { randomUUID } from 'node:crypto';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { classifiers, classify } from '../lib/classifier.ts';
import { applied, hasSample, measured, observed, resetSample } from '../lib/classifier-stats.ts';
import { collapseEligible } from '../lib/routine-rules.ts';
import { preview, policyKey, featureConfig, setFeatureMode } from '../lib/classifier-config.ts';

import { candidate } from './compact.ts';

export default function outputFilter(pi: ExtensionAPI) {
  // Never persist raw output in the session, classifier request or filesystem.
  const originals = new Map<string, {session:string | object; text:string; timer:NodeJS.Timeout}>();
  pi.registerCommand('output-original', {
    description: 'Review a recent unfiltered bash result locally: /output-original <id>',
    async handler(args, ctx) {
      const original = originals.get(args.trim());
      if (!original || original.session !== (ctx.sessionManager?.getSessionId() ?? ctx)) {
        return ctx.ui.notify('Original unavailable or expired.', 'warning');
      }
      await ctx.ui.editor('Original output (edits discarded)', original.text);
    },
  });
  pi.registerCommand('output-filter', {
    description: 'Filter repetitive bash results: /output-filter [auto|shadow|on|off]. For generated diffs, end git diff with # overview.',
    async handler(args, ctx) {
      const config = featureConfig('output');
      if (!config.order.length) return ctx.ui.notify('Invalid classifier.json. Check /classifier status.', 'error');
      const mode = args.trim();
      if (!mode) return ctx.ui.notify(`Output filter: ${config.mode}`, 'info');
      if (mode !== 'auto' && mode !== 'off' && mode !== 'shadow' && mode !== 'on') return ctx.ui.notify('Use /output-filter auto|shadow|on|off', 'error');
      if (mode === 'on' && config.mode !== 'on' && (config.mode !== 'shadow' || !hasSample('output', policyKey('output')))) {
        return ctx.ui.notify('Run /output-filter shadow and review a suggestion first.', 'warning');
      }
      await setFeatureMode('output', mode);
      resetSample('output');
      ctx.ui.notify(`Output filter: ${mode}`, 'info');
    },
  });
  pi.on('tool_result', async (event, ctx) => {
    if (event.toolName !== 'bash' || event.parentToolCallId || event.isError || ctx.signal?.aborted || event.content.length !== 1) return;
    const part = event.content[0], data = event.structuredContent;
    if (part.type !== 'text' || part.text.length < 512 || !data || typeof data !== 'object' || Array.isArray(data) || !('exit_code' in data) ||
        data.exit_code !== 0 || data.truncated !== false || data.output !== part.text) return;
    const config = featureConfig('output');
    if (config.mode === 'off' || part.text.length > 128 * 1024) return;
    const plan = candidate(part.text, event.input?.command);
    if (!plan) return;
    const shadow = preview('output', config.mode);
    const session = ctx.sessionManager?.getSessionId() ?? ctx;
    try {
      const approved = new Set<typeof plan.kindsPresent[number]>();
      let key = 'rules/local';
      if (config.order[0] === 'local') {
        const start = performance.now();
        for (const kind of plan.kindsPresent) {
          if (collapseEligible(plan.state[kind])) approved.add(kind);
        }
        measured('output', key, performance.now() - start, true, 0);
        if (shadow) observed('output', policyKey('output'));
      } else {
        const timeout = AbortSignal.timeout(config.timeoutMs);
        const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
        const provider = classifiers(ctx, 'output')[0]?.model.provider;
        const decision = await classify(ctx, plan.request(provider === 'local' || provider === 'llama.cpp'), signal, 'output');
        if (signal.aborted || session !== (ctx.sessionManager?.getSessionId() ?? ctx) ||
            JSON.stringify(featureConfig('output')) !== JSON.stringify(config)) return;
        key = decision.key;
        for (const kind of plan.kindsPresent) {
          const answer = decision.result.answers?.[kind];
          if (answer?.type !== 'bool' || !Number.isFinite(answer.probability) || answer.probability < 0 || answer.probability > 1) return;
          if (answer.probability >= config.threshold) approved.add(kind);
        }
      }
      const compact = plan.render(approved);
      if (shadow) {
        ctx.ui.notify(`${key}: ${compact ? `would omit ${compact.summary}` : 'would keep full output'}. Output unchanged.`, 'info');
      } else if (compact) {
        const id = randomUUID();
        const output = `${compact.output}\n[Original: /output-original ${id} (last 12, 30 min)]`;
        if (originals.size >= 12) {
          const oldest = originals.keys().next().value!;
          clearTimeout(originals.get(oldest)!.timer);
          originals.delete(oldest);
        }
        const timer = setTimeout(() => originals.delete(id), 30 * 60_000).unref();
        originals.set(id, {session, text:part.text, timer});
        applied('output', {savedChars:part.text.length - output.length});
        return {content: [{type: 'text' as const, text: output}], structuredContent: {...data, output}};
      }
    } catch { /* Classification must never turn a successful command into a failure. */ }
  });
}
