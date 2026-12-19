import { randomUUID } from 'node:crypto';
import type { ExtensionAPI, ExtensionContext, ProjectedSessionEntry } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { featureConfig } from '../lib/classifier-config.ts';

function outputEnabled() {
  return ['local', 'auto', 'on'].includes(featureConfig('output').mode);
}

const tag = (id: string) => `\n[output_release: ${id}]`;
const marker = (id: string) => `[Released Bash output. Recover with output_read id=${id}]`;

function active(pi: ExtensionAPI) {
  const tools = pi.getActiveTools?.();
  return tools?.includes('output_release') && tools.includes('output_read') && tools.includes('bash');
}

export function enableOutputTools(pi: ExtensionAPI, names: string[]) {
  const active = pi.getActiveTools?.();
  if (!active?.includes('bash') || names.every(name => active.includes(name))) return;
  const defaults = pi.getSettings?.().defaultTools;
  if (defaults !== undefined && (!Array.isArray(defaults) || !defaults.length ||
      !defaults.every(name => typeof name === 'string' && /^[+-]/.test(name) && !names.some(tool => name === '-' + tool)))) return;
  const available = pi.getAllTools?.();
  if (names.every(name => available?.some(t => t.name === name && t.exposure === 'model-only'))) {
    pi.setActiveTools([...new Set([...active, ...names])]);
  }
}

// Only offer complete, successful, unfiltered top-level Bash results.
export function offerRelease(pi: ExtensionAPI, ctx: ExtensionContext, text: string) {
  if (text.length < 16 * 1024) return;
  if (!active(pi)) {
    if (process.env.PI_OUTPUT_RELEASE === '0') return;
    const usage = ctx.getContextUsage?.();
    if (usage?.tokens == null || !(usage.contextWindow > 0 && usage.tokens >= usage.contextWindow * 0.2)) return;
    enableOutputTools(pi, ['output_read', 'output_release']);
    if (!active(pi)) return;
  }
  const id = randomUUID();
  return { content: [{ type: 'text' as const, text: text + tag(id) }], details: { releaseId: id } };
}

// Bind access to the exact projected result. Never look up an arbitrary raw entry by ID.
function* outputs(entries: ProjectedSessionEntry[]) {
  for (const { sourceEntry, messages } of entries) {
    if (sourceEntry.type !== 'message' || messages.length !== 1) continue;
    const raw = sourceEntry.message, visible = messages[0];
    if (raw.role !== 'toolResult' || raw.toolName !== 'bash' || raw.isError || raw.content.length !== 1 ||
        visible.role !== 'toolResult' || visible.content.length !== 1) continue;
    const details = raw.details, part = raw.content[0], shown = visible.content[0];
    if (!details || typeof details !== 'object' || !('releaseId' in details) || typeof details.releaseId !== 'string' ||
        part.type !== 'text' || shown.type !== 'text') continue;
    const id = details.releaseId;
    if (!part.text.endsWith(tag(id))) continue;
    const text = part.text.slice(0, -tag(id).length);
    const replacement = `${marker(id)}\n${Array.from(text.slice(-512)).slice(-256).join('')}`;
    if (shown.text === part.text || shown.text === replacement) {
      yield { id, targetId: sourceEntry.id, text, replacement, released: shown.text === replacement };
    }
  }
}

export function releasedOutput(entries: ProjectedSessionEntry[], id: string) {
  for (const item of outputs(entries)) if (item.id === id && item.released) return item.text;
}

export function installRelease(pi: ExtensionAPI) {
  pi.registerTool({
    name: 'output_release', label: 'Release Bash output', exposure: 'model-only', defaultActive: false,
    description: 'Release large Bash results by their output_release IDs once processed. Keep the last 256 characters and a recoverable pointer. Prefer recent results: editing older history loses cached input. Never release needed evidence.',
    parameters: Type.Object({ ids: Type.Array(Type.String({ minLength: 36, maxLength: 36 }), { minItems: 1, maxItems: 12 }) }, { additionalProperties: false }),
    async execute(_call, { ids }, signal, _update, ctx) {
      signal?.throwIfAborted();
      if (!active(pi) || !outputEnabled()) throw new Error('Output release requires Bash, output_read and filtering.');
      const available = new Set<string>();
      for (const item of outputs(ctx.sessionManager.buildSessionProjection().entries)) if (!item.released) available.add(item.id);
      if (ids.some(id => !available.has(id))) throw new Error('Unknown or already released Bash output.');
      return { content: [{ type: 'text', text: 'Release scheduled.' }], details: { ids } };
    },
  });

  pi.on('turn_end', event => {
    if (event.outcome !== 'completed') return;
    const ids = new Set<string>();
    for (const result of event.toolResults) {
      if (result.toolName !== 'output_release' || result.isError) continue;
      const d = result.details;
      if (d && typeof d === 'object' && 'ids' in d && Array.isArray(d.ids)) {
        for (const id of d.ids) if (typeof id === 'string') ids.add(id);
      }
    }
    if (!ids.size || !active(pi) || !outputEnabled()) return;
    const entries = [...event.entries];
    for (const item of outputs(event.context.contextEntries)) {
      if (!item.released && ids.delete(item.id)) {
        entries.push({ type: 'context_edit', targetId: item.targetId, replacement: { content: item.replacement } });
      }
    }
    if (!ids.size) return { entries };
  });
}
