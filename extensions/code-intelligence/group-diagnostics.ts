import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { preview, featureConfig, policyKey } from '../lib/classifier-config.ts';
import { classify } from '../lib/classifier.ts';
import { applied } from '../lib/classifier-stats.ts';

// Only automatic reports. Preserve severity, every location and the full message.
export async function groupDiagnostics(ctx: ExtensionContext, lines: string[]) {
  const original = lines.join('\n');
  if (lines.length < 3 || original.length < 512) return original;
  const config = featureConfig('output');
  if (config.mode === 'off') return original;
  const shadow = preview('output', config.mode);
  const policy = policyKey('output');
  const grouped: string[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    const match = /^(\w+) (\[\d+:\d+\]) (.*)$/s.exec(line);
    if (!match) { grouped.push(line); continue; }
    const [,severity,position,message] = match;
    const positions = [position];
    while (i < lines.length) {
      const next = /^(\w+) (\[\d+:\d+\]) (.*)$/s.exec(lines[i]);
      if (!next || next[1] !== severity || next[3] !== message) break;
      positions.push(next[2]);
      i++;
    }
    grouped.push(`${severity} ${positions.join(' ')} ${message}`);
  }
  const compact = grouped.join('\n');
  const savedChars = original.length - compact.length;
  if (savedChars < 512) return original;
  try {
    const { result } = await classify(ctx, {
      state: { diagnostics: lines.length, groups: grouped.length, savedChars },
      questions: { group: { type:'bool', instructions:'Group identical consecutive diagnostic messages while retaining every position?',
        criteria:{true:'Substantial repetition', false:'Little repetition'} } },
    }, ctx.signal ?? AbortSignal.timeout(config.timeoutMs), 'output');
    const answer = result.answers?.group;
    if (ctx.signal?.aborted || policy !== policyKey('output') || answer?.type !== 'bool' ||
        !Number.isFinite(answer.probability) || answer.probability < 0 || answer.probability > 1) return original;
    const group = answer.probability >= config.threshold;
    if (shadow) ctx.ui.notify(`LSP shadow: would save ${group ? savedChars : 0} characters.`, 'info');
    else if (group) { applied('output', {savedChars}); return compact; }
  } catch { /* Diagnostics must survive classifier failures. */ }
  return original;
}
