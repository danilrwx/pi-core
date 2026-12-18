import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { completeArgs } from "../lib/complete.js";
import { counts, normalizeTodos, sameTodos, summary, type Todo } from "./state.js";
import { showTasks, taskDetails } from "./details.ts";
import { TodoPanel } from "./view.js";

const ENTRY = "pi-core:todo";

export default function todo(pi: ExtensionAPI) {
  const states = new Map<string, Todo[]>();
  let activity = 'Paused';
  let collapsed = false;
  let panel: TodoPanel | undefined;
  let ctx: ExtensionContext | undefined;
  const clearPending = new Set<string>();

  const sessionId = () => ctx?.sessionManager.getSessionId();
  const isTerminal = (todos: Todo[]) => todos.length > 0 && todos.every((todo) => todo.status === "completed" || todo.status === "cancelled");
  const current = () => {
    const id = sessionId();
    return id ? states.get(id) ?? [] : [];
  };
  function render() {
    if (!ctx || ctx.mode !== "tui") return;
    const todos = current();
    if (!todos.length) { panel = undefined; ctx.ui.setWidget("todo", undefined); return; }
    if (!panel) {
      ctx.ui.setWidget("todo", (tui, theme) => {
        panel = new TodoPanel(tui, theme);
        panel.set(current(), collapsed, activity);
        return panel;
      }, { placement: "aboveEditor" });
    } else panel.set(todos, collapsed, activity);
  }
  function store(todos: Todo[]) {
    const id = sessionId();
    if (!id) return;
    states.set(id, todos);
    if (!todos.length) clearPending.delete(id);
    pi.appendEntry(ENTRY, { todos, updatedAt: new Date().toISOString() });
    render();
  }
  function restore(_event: unknown, context: ExtensionContext) {
    ctx = context;
    const id = context.sessionManager.getSessionId();
    panel = undefined;
    activity = 'Paused';
    let snapshot: Todo[] | undefined;
    let fallback: Todo[] | undefined;
    for (const entry of context.sessionManager.getBranch()) {
      try {
        if (entry.type === 'custom' && entry.customType === ENTRY) {
          snapshot = normalizeTodos((entry.data as { todos?: unknown })?.todos);
        } else if (!snapshot && entry.type === 'message' && entry.message.role === 'toolResult' &&
                   entry.message.toolName === 'todo_write' && !entry.message.isError) {
          fallback = normalizeTodos((entry.message.details as { todos?: unknown })?.todos);
        }
      } catch { /* Ignore malformed historical entries. */ }
    }
    const todos = snapshot ?? fallback ?? [];
    states.set(id, todos);
    if (isTerminal(todos)) clearPending.add(id); else clearPending.delete(id);
    render();
  }

  pi.on("session_start", restore);
  pi.on("session_tree", restore);
  pi.on('agent_start', () => { activity = 'Running'; render(); });
  pi.on("agent_end", (event) => {
    let stop: string | undefined;
    for (let i=(event.messages?.length ?? 0)-1; i>=0; i--) {
      const message=event.messages[i];
      if (message.role==='assistant') { stop=message.stopReason; break; }
    }
    activity = stop === 'aborted' ? 'Interrupted' : stop === 'error' ? 'Model error' : stop === 'length' ? 'Output limit' : 'Paused';
    render();
    const id = sessionId();
    if (!id) return;
    if (isTerminal(current())) clearPending.add(id); else clearPending.delete(id);
  });
  pi.on("before_agent_start", (event, context) => {
    if (event.messageType !== "user") return;
    ctx = context;
    const id = sessionId();
    if (!id || !clearPending.has(id)) return;
    clearPending.delete(id);
    if (isTerminal(current())) store([]);
  });
  pi.on("session_shutdown", () => {
    const id = sessionId();
    if (id) {
      states.delete(id);
      clearPending.delete(id);
    }
    if (ctx?.mode === "tui") ctx.ui.setWidget("todo", undefined);
    panel = undefined; ctx = undefined;
  });

  pi.registerTool({
    name: "todo_write",
    label: "Todo",
    executionMode: "sequential",
    description: "Replace task list; [] clears.",
    promptSnippet: "Track requested checklists or 3+ distinct milestones",
    promptGuidelines: [
      "Use todo_write on request or for 3+ distinct milestones. One fix including investigation and tests counts as one. Batch updates; send full list, short imperatives, one in_progress. Complete promptly.",
      "Continue authorized, unblocked work. Explain stops; mark blockers pending with blockedReason. Old todos grant no authority. Never replay uncertain actions.",
    ],
    parameters: Type.Object({
      todos: Type.Array(Type.Object({
        content: Type.String(),
        status: Type.Union([Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed"), Type.Literal("cancelled")]),
        blockedReason: Type.Optional(Type.String({minLength:1,maxLength:240,description:'Pending only: blocker and need.'})),
        activeForm: Type.Optional(Type.String({ description: "Present participle" })),
      })),
    }, { additionalProperties: false }),
    async execute(_toolCallId, params): Promise<AgentToolResult<{ todos: Todo[]; counts?: ReturnType<typeof counts>; updatedAt?: string }>> {
      let todos: Todo[];
      try { todos = normalizeTodos(params.todos); }
      catch (error) { return { content: [{ type: "text", text: `Error: ${error instanceof Error ? error.message : String(error)}` }], details: { todos: current() }, isError: true }; }
      const previous = current();
      if (sameTodos(previous, todos)) {
        return { content: [{ type: "text", text: "No change: todos already match the requested list" }], details: { todos, counts: counts(todos) } };
      }
      store(todos);
      return {
        content: [{ type: "text", text: summary(todos) }],
        details: { todos, counts: counts(todos), updatedAt: new Date().toISOString() },
      };
    },
  });

  function details(context: ExtensionContext) {
    ctx = context;
    if (!current().length) return context.ui.notify('No tasks yet.', 'info');
    if (context.mode === 'tui' && typeof context.ui.custom === 'function') {
      const session = sessionId();
      return showTasks(context, () => session === sessionId() ? { todos: current(), activity } : { todos: [] });
    }
    context.ui.notify(taskDetails(current(), activity).join('\n'), 'info');
  }
  pi.registerShortcut('ctrl+shift+y', {description:'View task details', handler:details});
  pi.registerShortcut("alt+t", { description: "Collapse or expand the todo panel", handler: () => { collapsed = !collapsed; render(); } });
  for (const name of ["todos", "tasks"]) pi.registerCommand(name, {
    description: "View tasks",
    getArgumentCompletions: (prefix) => completeArgs(prefix, ["clear", "collapse", "expand"], {},
      { clear: "remove every task", collapse: "hide task rows", expand: "show task rows" }),
    handler: async (args, context) => {
      ctx = context;
      const arg = args.trim();
      if (arg === "clear") { store([]); context.ui.notify("Todos cleared", "info"); return; }
      if (arg === "collapse" || arg === "expand") { collapsed = arg === "collapse"; render(); return; }
      return details(context);
    },
  });
}
