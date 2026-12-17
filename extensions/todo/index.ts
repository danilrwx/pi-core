import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { completeArgs } from "../lib/complete.js";
import { FLOW_CANCEL, FLOW_PROGRESS, type FlowProgress } from "../lib/flow-progress.ts";
import { counts, readProgress, normalizeTodos, sameTodos, summary, type Todo } from "./state.js";
import { showTasks, taskDetails } from "./details.ts";
import { TodoPanel } from "./view.js";

const ENTRY = "pi-core:todo";

export default function todo(pi: ExtensionAPI) {
  const states = new Map<string, Todo[]>();
  let activity = 'Paused';
  let collapsed = false;
  let flow: FlowProgress | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  function setFlow(next?: FlowProgress) {
    flow = next;
    if (!next || next.ended !== undefined || ctx?.mode !== 'tui') {
      clearInterval(timer);
      timer = undefined;
    } else if (!timer) {
      timer = setInterval(() => panel?.set(current(),collapsed,flow,activity),1000);
      timer.unref();
    }
  }
  function clearFlow() {
    if (!flow) return;
    setFlow();
    pi.appendEntry(FLOW_PROGRESS,null);
    render();
  }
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
    if (!todos.length && !flow) { panel = undefined; ctx.ui.setWidget("todo", undefined); return; }
    if (!panel) {
      ctx.ui.setWidget("todo", (tui, theme) => {
        panel = new TodoPanel(tui, theme);
        panel.set(current(), collapsed, flow, activity);
        return panel;
      }, { placement: "aboveEditor" });
    } else panel.set(todos, collapsed, flow, activity);
  }
  function store(todos: Todo[], save = true) {
    const id = sessionId();
    if (!id) return;
    states.set(id, todos);
    if (!todos.length) clearPending.delete(id);
    if (save) pi.appendEntry(ENTRY, { todos, updatedAt: new Date().toISOString() });
    render();
  }
  function restore(_event: unknown, context: ExtensionContext) {
    ctx = context;
    const id = context.sessionManager.getSessionId();
    panel = undefined;
    activity = 'Paused';
    setFlow();
    let todos: Todo[] | undefined;
    for (const entry of context.sessionManager.getBranch()) {
      if (entry.type === 'custom' && entry.customType === FLOW_PROGRESS) {
        const saved = readProgress(entry.data,id);
        if (saved?.ended !== undefined || entry.data === null) setFlow(saved);
      } else if (entry.type === "custom" && entry.customType === ENTRY) {
        const data = entry.data as { todos?: unknown } | undefined;
        try { if (data?.todos !== undefined) todos = normalizeTodos(data.todos); } catch { /* Ignore a malformed historical snapshot. */ }
      } else if (entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "todo_write") {
        const details = entry.message.details as { todos?: unknown } | undefined;
        try { if (!todos && details?.todos !== undefined) todos = normalizeTodos(details.todos); } catch { /* Ignore malformed details. */ }
      }
    }
    if (todos?.length) { states.set(id, todos); if (isTerminal(todos)) clearPending.add(id); else clearPending.delete(id); render(); }
    else { states.set(id, []); clearPending.delete(id); render(); }
  }

  pi.events?.on(FLOW_PROGRESS, data => {
    const id = sessionId();
    if (!id) return;
    const next = readProgress(data,id);
    if (!next) return;
    setFlow(next);
    render();
    if (next.ended !== undefined) pi.appendEntry(FLOW_PROGRESS,next);
  });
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
    if (flow?.ended !== undefined) clearFlow();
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
    setFlow();
    panel = undefined; ctx = undefined;
  });

  pi.registerTool({
    name: "todo_write",
    label: "Todo",
    executionMode: "sequential",
    description: "Create or update the visible task list. Send the complete list every call (replace-all); an empty list clears it. Use for work with three or more steps, and update it after each step so the user can see progress.",
    promptSnippet: "Track multi-step work in the visible todo list",
    promptGuidelines: [
      "Use todo_write for multi-step work (3+ steps), not for trivial tasks. Do not copy delegate or orchestrate subtasks: the panel tracks them automatically.",
      "When you personally inspect missing evidence after incomplete delegation, include agentFollowup with what you checked, concrete source references and remaining limits. Never mark a skipped check as verified.",
      "Send the full list each time; keep exactly one item in_progress while you work, and mark it completed as soon as it is done.",
      "A completed batch does not complete the plan. Continue authorized, unblocked work before answering. If you must stop, update the list, set blocked items to pending with blockedReason, and explain what remains and why. Never replay uncertain actions or treat old todos as authorization.",
      "Keep items short and imperative, and use activeForm for the present-continuous label shown while an item is in progress.",
    ],
    parameters: Type.Object({
      agentFollowup: Type.Optional(Type.String({minLength:1,maxLength:500,description:'Parent follow-up after incomplete delegation: cite what you checked yourself. Does not change agent outcomes.'})),
      todos: Type.Array(Type.Object({
        content: Type.String({ description: "Short imperative task label" }),
        status: Type.Union([Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed"), Type.Literal("cancelled")]),
        blockedReason: Type.Optional(Type.String({minLength:1,maxLength:240,description:'For pending items only: specific blocker and next requirement.'})),
        activeForm: Type.Optional(Type.String({ description: "Present-continuous label, e.g. writing the parser" })),
      }), { description: "The complete list; replaces the previous one" }),
    }, { additionalProperties: false }),
    async execute(_toolCallId, params): Promise<AgentToolResult<{ todos: Todo[]; counts?: ReturnType<typeof counts>; updatedAt?: string }>> {
      let todos: Todo[];
      try { todos = normalizeTodos(params.todos); }
      catch (error) { return { content: [{ type: "text", text: `Error: ${error instanceof Error ? error.message : String(error)}` }], details: { todos: current() }, isError: true }; }
      if (params.agentFollowup?.trim() && flow?.plan==='delegate' && flow.ended!==undefined && ['blocked','partial'].includes(flow.phase)) {
        const next = readProgress({...flow,followup:params.agentFollowup},flow.session);
        if (next) { setFlow(next); pi.appendEntry(FLOW_PROGRESS,next); render(); }
      }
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
    if (!current().length && !flow) return context.ui.notify('No tasks yet.', 'info');
    if (context.mode === 'tui' && typeof context.ui.custom === 'function') {
      const session = sessionId();
      return showTasks(context, () => session === sessionId() ? {todos:current(), flow, activity} : {todos:[]},
        target => pi.events.emit(FLOW_CANCEL, target));
    }
    context.ui.notify(taskDetails(current(), flow, Date.now(), activity).map(section => section.join('\n')).join('\n\n'), 'info');
  }
  pi.registerShortcut('ctrl+shift+y', {description:'View task details', handler:details});
  pi.registerShortcut("alt+t", { description: "Collapse or expand the todo panel", handler: () => { collapsed = !collapsed; render(); } });
  for (const name of ["todos", "tasks"]) pi.registerCommand(name, {
    description: "View tasks and agent progress",
    getArgumentCompletions: (prefix) => completeArgs(prefix, ["clear", "collapse", "expand"], {},
      { clear: "remove every task", collapse: "hide task rows", expand: "show task rows" }),
    handler: async (args, context) => {
      ctx = context;
      const arg = args.trim();
      if (arg === "clear") { clearFlow(); store([]); context.ui.notify("Todos cleared", "info"); return; }
      if (arg === "collapse" || arg === "expand") { collapsed = arg === "collapse"; render(); return; }
      return details(context);
    },
  });
}
