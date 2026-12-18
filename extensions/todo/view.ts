import { truncateToWidth } from "@earendil-works/pi-tui";
import { counts, type Todo } from "./state.js";

const GLYPH: Record<Todo["status"], string> = {
  completed: "[✓]", in_progress: "[•]", pending: "[ ]", cancelled: "[x]",
};
interface ThemeLike { fg(token: string, text: string): string; bold?(text: string): string }

export function todoLines(todos: Todo[], options: { activity?: string; collapsed?: boolean; maxRows?: number; width?: number; theme: ThemeLike }): string[] {
  if (!todos.length) return [];
  const { collapsed = false, maxRows = 10, width = 200, theme } = options;
  const totals = counts(todos);
  const active = todos.find((todo) => todo.status === "in_progress");
  const activity = totals.total > totals.completed + totals.cancelled ? options.activity : undefined;
  const paused = activity && activity !== 'Running';
  const title = `Todos (${totals.completed}/${totals.total})`;
  const head = theme.fg("accent", theme.bold ? theme.bold(title) : title) +
    (activity ? theme.fg(paused ? 'warning' : 'accent', ' · '+activity) : '') +
    (paused ? theme.fg('muted', ' · '+(totals.total-totals.completed-totals.cancelled)+' open') : active ? theme.fg("muted", ` · ${active.activeForm ?? active.content}`) : "") +
    (collapsed ? theme.fg("dim", " · alt+t expand") : "");
  if (collapsed) return [truncateToWidth(head, width, "")];
  const pick = (budget: number) => {
    const nonCompleted = todos.filter((todo) => todo.status !== "completed");
    if (nonCompleted.length >= budget) return new Set(nonCompleted.slice(0, budget));
    const roomForCompleted = budget - nonCompleted.length;
    return new Set([...nonCompleted, ...todos.filter((todo) => todo.status === "completed").slice(0, roomForCompleted)]);
  };
  // One row is the heading. When the overflow footer is needed it takes a row too.
  let budget = Math.max(1, maxRows - 1);
  let keepIds = pick(budget);
  if (todos.length - keepIds.size > 0 && budget > 1) { budget -= 1; keepIds = pick(budget); }
  const visible = todos.filter((todo) => keepIds.has(todo));
  const hidden = todos.length - visible.length;
  const lines = [truncateToWidth(head, width, "")];
  for (const todo of visible) {
    const text = todo.status === "completed"
      ? theme.fg("success", todo.content)
      : todo.status === "in_progress" && !paused
        ? theme.fg("accent", `${todo.content}${todo.activeForm ? ` — ${todo.activeForm}` : ""}`)
        : todo.status === "cancelled" ? theme.fg("muted", todo.content) : theme.fg("text", todo.content);
    const glyph = todo.blockedReason ? '[!]' : paused && todo.status==='in_progress' ? '[ ]' : GLYPH[todo.status];
    const reason = todo.blockedReason ? theme.fg('warning',' — '+todo.blockedReason) : '';
    lines.push(truncateToWidth(theme.fg('muted', glyph+' ')+text+reason, width, '…'));
  }
  if (hidden > 0) {
    const hiddenCompleted = todos.filter((todo) => !keepIds.has(todo) && todo.status === "completed").length;
    const hiddenOther = hidden - hiddenCompleted;
    lines.push(truncateToWidth(theme.fg("dim", `+${hidden} more (${hiddenCompleted} completed, ${hiddenOther} other)`), width, ""));
  }
  return lines;
}

/** Persistent panel above the editor; updates repaint in place instead of re-registering. */
export class TodoPanel {
  private state: { todos: Todo[]; collapsed: boolean; activity?: string } = { todos: [], collapsed: false };
  private cached?: { width: number; lines: string[] };
  constructor(private tui: { requestRender(): void }, private theme: ThemeLike) {}
  set(todos: Todo[], collapsed: boolean, activity?:string): void { this.state = { todos, collapsed, activity }; this.cached = undefined; this.tui.requestRender(); }
  invalidate(): void { this.cached = undefined; }
  render(width: number): string[] {
    if (!this.cached || this.cached.width !== width) {
      const { todos, collapsed, activity } = this.state;
      const lines = todoLines(todos, { collapsed, activity, theme: this.theme, width });
      this.cached = {width,lines};
    }
    return this.cached.lines;
  }
}
