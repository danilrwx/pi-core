import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';
import { parseTasks } from './graph.ts';

const short = Type.String({ minLength: 1, maxLength: 64 });
export const delegation = Type.Object({
  context: Type.String({ minLength: 1, maxLength: 8192, description: 'Shared goal, constraints and relevant evidence only. No secrets or chat history.' }),
  commands: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 2048 }), {
    maxItems: 4, uniqueItems: true, description: 'Exact bash commands already completed for this user request, e.g. glab mr diff 969. Attach their text outputs without rerunning them.',
  })),
  tasks: Type.Array(Type.Object({
    id: short,
    role: Type.Union([Type.Literal('explorer'), Type.Literal('reviewer'), Type.Literal('tester')]),
    goal: Type.String({ minLength: 1, maxLength: 2000 }),
    dependsOn: Type.Optional(Type.Array(short, { maxItems: 7 })),
  }, { additionalProperties: false }), { minItems: 1, maxItems: 8 }),
}, { additionalProperties: false });

// Reference only explicit, successful bash results since the last user message.
// Never run a command, expose tool details, or fall back to an older matching result.
function attachments(ctx: ExtensionContext, commands: string[]) {
  const files: Record<string, string> = {};
  if (!commands.length) return files;
  const branch = ctx.sessionManager.getBranch();
  const selected = new Map<string, string | undefined>();
  const outputs = new Map<string, string>();
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry.type !== 'message') continue;
    const msg = entry.message;
    if (msg.role === 'user') break;
    if (msg.role === 'toolResult' && msg.toolName === 'bash' && !msg.isError) {
      outputs.set(msg.toolCallId, msg.content.map(c => c.type === 'text' ? c.text : '').join('\n'));
    }
    if (msg.role !== 'assistant') continue;
    for (const call of [...msg.content].reverse()) {
      if (call.type !== 'toolCall' || call.name !== 'bash') continue;
      const command = call.arguments.command;
      if (typeof command === 'string' && commands.includes(command) && !selected.has(command)) {
        selected.set(command, outputs.get(call.id));
      }
      outputs.delete(call.id);
    }
  }
  for (const [i, command] of commands.entries()) {
    const text = selected.get(command);
    if (!text?.trim() || Buffer.byteLength(text) > 65536 || /[\0\p{Cs}]/u.test(text)) {
      throw new Error(`Missing, failed or oversized bash result ${i+1}. Supply a focused excerpt in context instead.`);
    }
    files[`result-${i+1}.txt`] = text;
  }
  return files;
}

export function prepareDelegation(ctx: ExtensionContext, args: Static<typeof delegation>) {
  if (!args.context.trim() || args.context.length > 8192 || (args.commands?.length ?? 0) > 4) throw new Error('Invalid delegation context');
  const tasks = parseTasks(JSON.stringify(args.tasks.map(t => ({...t, dependsOn:t.dependsOn ?? [], write:[]}))), []);
  const files = attachments(ctx, args.commands ?? []);
  const brief = JSON.stringify({context:args.context, files:Object.keys(files).map((path,i) => ({path, command:args.commands![i]}))});
  return {tasks, files, brief};
}
