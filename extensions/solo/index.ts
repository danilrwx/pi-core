import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { compactBuiltins } from './compact.ts';

// Other packages may register delegation tools. Keep them out of the interactive
// chat without taking over Pi's editor or maintaining a second tool registry.
const delegation = new Set(['task', 'delegate', 'orchestrate']);
const direct = (names: string[]) => names.filter(name => !delegation.has(name));

export default function solo(pi: ExtensionAPI) {
  pi.on('before_provider_request', ({payload}) => compactBuiltins(payload));
  pi.on('session_start', (_event, ctx) => {
    if (ctx.mode !== 'tui') return;
    const tools = pi.getActiveTools();
    if (tools.some(name => delegation.has(name))) pi.setActiveTools(direct(tools));
  });
  pi.on('before_agent_start', ({systemPromptOptions}, ctx) => {
    if (ctx.mode === 'tui') systemPromptOptions.selectedTools = direct(systemPromptOptions.selectedTools);
    const o = systemPromptOptions;
    // Only compact the stock prompt with all four core tools declared.
    const only = o.selectedTools.includes('codemode') && ['read','bash','edit','write'].every(name => o.hiddenTools?.includes(name)) &&
      pi.getSettings?.().codemode?.mode === 'only';
    if (o.customPrompt !== undefined || o.forceSystemPrompt !== undefined || (o.hiddenTools?.length && !only) ||
        !['read','bash','edit','write'].every(name => o.selectedTools.includes(name))) return;
    // Only change the rendered section, not the SDK registry or command list.
    if (o.sections.skills === undefined && o.skills?.length) {
      const rows = o.skills.filter(s => !s.disableModelInvocation).map(s =>
        JSON.stringify([s.name, s.description, s.filePath]).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e'));
      if (rows.length) o.sections.skills = [
        'Skills: JSON rows [name, description, absolute path]. When a task matches, use read to load the skill before working. Resolve relative paths against its directory. Use absolute paths in tool calls.',
        ...rows,
      ].join('\n');
    }
    // In Only, Pi lists hidden tools with their guidelines in the CodeMode section.
    const declared = only ? o.selectedTools.filter(name => !o.hiddenTools?.includes(name)) : o.selectedTools;
    const rules = declared.flatMap(name => (o.toolGuidelines[name] ?? []).filter(rule =>
      name !== 'read' || rule !== 'Use read to examine files instead of cat or sed.'));
    o.customPrompt = [
      ...(only ? ['Use tools through codemode.'] : []),
      'You are a coding assistant. Honor explicit command and output requirements. Otherwise prefer read, locate exact symbols with rg -n -w before large reads and filter logs first. Verify changes. For simple outputs validate before writing; avoid redundant confirmation reads. Report concisely with paths.',
      'Make the smallest complete change. Check affected callers. Prefer existing code or standard libraries over new dependencies. Preserve validation and error handling. Test nontrivial changes.',
      "For Pi harness changes, read the relevant installed Pi docs and examples first.",
      ...new Set([...rules, ...o.promptGuidelines]),
    ].join('\n');
  });
  pi.on('tool_call', ({toolName}, ctx) => {
    if (ctx.mode === 'tui' && delegation.has(toolName)) return {block:true, reason:'Delegation is disabled.'};
  });
}
