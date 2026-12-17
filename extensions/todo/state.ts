import { activityPath, validAgent, FILE_LIMIT, HISTORY_LIMIT, type FlowProgress } from '../lib/flow-progress.ts';
export const STATUSES = ["pending", "in_progress", "completed", "cancelled"] as const;
export type TodoStatus = (typeof STATUSES)[number];
export interface Todo { content: string; status: TodoStatus; activeForm?: string; blockedReason?: string }
export interface TodoSnapshot { todos: Todo[]; updatedAt: string }
export const MAX_TODOS = 50;
const MAX_CONTENT = 500;
const MAX_ACTIVE_FORM = 200;

/** Terminal control sequences and other control characters never belong in a task label. */
export function sanitizeText(value: unknown, max = MAX_CONTENT): string {
  if (typeof value !== "string") throw new Error("Task content must be a string");
  const text = value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) throw new Error("Task content must not be empty");
  return text.slice(0, max);
}

/** Replace-all semantics: the model sends the complete list on every call. */
export function normalizeTodos(input: unknown): Todo[] {
  if (!Array.isArray(input)) throw new Error("todos must be an array");
  if (input.length > MAX_TODOS) throw new Error(`At most ${MAX_TODOS} todos are allowed`);
  return input.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`Todo ${index + 1} must be an object`);
    const item = raw as Record<string, unknown>;
    const status = item.status ?? "pending";
    if (!STATUSES.includes(status as TodoStatus)) throw new Error(`Todo ${index + 1} has an invalid status`);
    const todo: Todo = { content: sanitizeText(item.content), status: status as TodoStatus };
    if (item.activeForm !== undefined) todo.activeForm = sanitizeText(item.activeForm, MAX_ACTIVE_FORM);
    if (item.blockedReason !== undefined) {
      if (status !== 'pending') throw new Error('Use pending for blocked work');
      todo.blockedReason = sanitizeText(item.blockedReason, 240);
    }
    return todo;
  });
}
export function counts(todos: Todo[]) {
  return {
    total: todos.length,
    completed: todos.filter((todo) => todo.status === "completed").length,
    inProgress: todos.filter((todo) => todo.status === "in_progress").length,
    cancelled: todos.filter((todo) => todo.status === "cancelled").length,
  };
}
export function summary(todos: Todo[]): string {
  if (!todos.length) return "Todos cleared";
  const { total, completed, inProgress } = counts(todos);
  const active = todos.find((todo) => todo.status === "in_progress");
  return `Todos updated: ${completed}/${total} completed${active ? ` · in progress: ${active.activeForm ?? active.content}` : ""}`;
}
export function sameTodos(a: Todo[], b: Todo[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Session files and event payloads can contain arbitrary strings. Never render them verbatim.
export function readProgress(value:unknown, session:string):FlowProgress|undefined {
  const flow = value as FlowProgress;
  const delegate = flow?.plan === 'delegate';
  const label = (v:unknown, max=200) => sanitizeText(v,max).replace(/[\x80-\x9f]/g,'');
  const time = (v:unknown) => typeof v==='number' && Number.isFinite(v) && v>=0;
  if (flow?.session!==session || !time(flow.started) || (flow.ended!==undefined && !time(flow.ended)) ||
      !Array.isArray(flow.rows) || !flow.rows.length || flow.rows.length>(delegate ? 16 : 10)) return;
  try {
    const ids = new Set<string>();
    const rows = flow.rows.map(r=>{
      if (!['pending','ready','running','completed','cancelled','failed','blocked'].includes(r.status) ||
          r.started!==undefined && !time(r.started) || r.ended!==undefined && !time(r.ended)) throw new Error('Invalid progress');
      if (ids.has(r.id) || label(r.id,64) !== r.id) throw new Error('Invalid task ID');
      ids.add(r.id);
      const operation = (item: typeof r.current) => typeof item?.tool === 'string' && /^[\w.-]{1,64}$/.test(item.tool)
        ? {tool:item.tool, path:activityPath(item.path) ? item.path : undefined} : undefined;
      const history = Array.isArray(r.history) ? r.history.slice(-HISTORY_LIMIT).map(operation).filter(item => item !== undefined) : undefined;
      const filesRead = Array.isArray(r.filesRead) ? r.filesRead.slice(-FILE_LIMIT).filter(activityPath) : undefined;
      const tokens = typeof r.tokens === 'number' && Number.isSafeInteger(r.tokens) && r.tokens >= 0 ? r.tokens : undefined;
      return {id:r.id, current:operation(r.current), history, filesRead, tokens, role:label(r.role,48), model:r.model ? label(r.model,80) : undefined, status:r.status, goal:r.goal ? label(r.goal,2000) : undefined,
        agent:validAgent(r.agent) ? r.agent : undefined, reused:typeof r.reused === 'boolean' ? r.reused : undefined,
        summary:r.summary ? label(r.summary,4000) : undefined,
        dependsOn:r.dependsOn?.slice(0,delegate ? 15 : 8).map(id=>label(id,64)),started:r.started,ended:r.ended};
    });
    return {session,plan:label(flow.plan,80),phase:label(flow.phase,64),started:flow.started,ended:flow.ended,
      followup:flow.followup ? label(flow.followup,500) : undefined, reason:flow.reason ? label(flow.reason) : undefined, spending:flow.spending ? label(flow.spending) : undefined, rows};
  } catch { return; }
}
