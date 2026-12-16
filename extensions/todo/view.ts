import type { FlowProgress, Status } from "../lib/flow-progress.ts";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { counts, type Todo } from "./state.js";

const GLYPH: Record<Todo["status"], string> = {
  completed: "[✓]", in_progress: "[•]", pending: "[ ]", cancelled: "[x]",
};
interface ThemeLike { fg(token: string, text: string): string; bold?(text: string): string }

export function todoLines(todos: Todo[], options: { collapsed?: boolean; maxRows?: number; width?: number; theme: ThemeLike }): string[] {
  if (!todos.length) return [];
  const { collapsed = false, maxRows = 10, width = 200, theme } = options;
  const totals = counts(todos);
  const active = todos.find((todo) => todo.status === "in_progress");
  const title = `Todos (${totals.completed}/${totals.total})`;
  const head = theme.fg("accent", theme.bold ? theme.bold(title) : title) +
    (active ? theme.fg("muted", ` · ${active.activeForm ?? active.content}`) : "") +
    (collapsed ? theme.fg("dim", " · ctrl+shift+t expand") : "");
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
      : todo.status === "in_progress"
        ? theme.fg("accent", `${todo.content}${todo.activeForm ? ` — ${todo.activeForm}` : ""}`)
        : todo.status === "cancelled" ? theme.fg("muted", todo.content) : theme.fg("text", todo.content);
    lines.push(truncateToWidth(`${theme.fg("muted", `${GLYPH[todo.status]} `)}${text}`, width, ""));
  }
  if (hidden > 0) {
    const hiddenCompleted = todos.filter((todo) => !keepIds.has(todo) && todo.status === "completed").length;
    const hiddenOther = hidden - hiddenCompleted;
    lines.push(truncateToWidth(theme.fg("dim", `+${hidden} more (${hiddenCompleted} completed, ${hiddenOther} other)`), width, ""));
  }
  return lines;
}

const symbols: Record<Status,string> = {pending:'[ ]',ready:'[ ]',running:'[•]',completed:'[✓]',blocked:'[!]',failed:'[!]',cancelled:'[x]'};
const plain = {fg: (_:string,text:string) => text};

export function flowLines(flow:FlowProgress, width=Infinity, collapsed=false, theme:ThemeLike=plain, now=Date.now()) {
  const elapsed = (start:number, end=now) => Math.max(0, Math.floor((end-start)/1000))+'s';
  const done = flow.rows.filter(r=>r.status==='completed').length;
  const running = flow.rows.filter(r=>r.status==='running').length;
  const status = flow.ended === undefined ? running+' active' : flow.phase;
  const filled = Math.round(done/flow.rows.length*8);
  const bar = collapsed && width >= 58 ? ' '+'█'.repeat(filled)+'░'.repeat(8-filled) : '';
  const title = 'Tasks '+done+'/'+flow.rows.length+bar+' · '+status+' · '+elapsed(flow.started,flow.ended);
  const suffix = collapsed && flow.spending ? flow.spending.split(' · ')[0] : flow.plan;
  const lines = [truncateToWidth(theme.fg('accent',title)+' · '+suffix,width,'…')];
  if (collapsed) return lines;
  const columns = Math.min(80,width);
  for (const row of flow.rows) {
    const waiting = row.dependsOn?.filter(id=>!flow.rows.some(r=>r.id===id && r.status==='completed'));
    const detail = row.status==='pending' ? (waiting?.length ? 'waiting '+waiting.join(',') : 'ready') :
      row.status==='running' || row.status==='completed' ? elapsed(row.started ?? flow.started,row.ended ?? flow.ended) : row.status;
    const color = row.status==='completed' ? 'success' : row.status==='running' ? 'accent' :
      row.status==='failed' || row.status==='blocked' ? 'error' : 'muted';
    const text = symbols[row.status]+' '+(row.goal ? row.id+' '+row.goal : row.role);
    const right = (row.goal ? row.role+' · ' : '')+detail;
    const left = Number.isFinite(width) ? truncateToWidth(text,Math.max(4,columns-visibleWidth(right)-2),'…') : text;
    const gap = Number.isFinite(width) ? ' '.repeat(Math.max(1,columns-visibleWidth(left)-visibleWidth(right))) : ' ';
    lines.push(truncateToWidth(theme.fg(color,left)+gap+theme.fg('muted',right),width,'…'));
  }
  if (flow.spending) lines.push(truncateToWidth(theme.fg('dim',flow.spending),width,'…'));
  return lines;
}

/** Persistent panel above the editor; updates repaint in place instead of re-registering. */
export class TodoPanel {
  private state: { todos: Todo[]; collapsed: boolean; flow?: FlowProgress } = { todos: [], collapsed: false };
  private cached?: { width: number; lines: string[] };
  constructor(private tui: { requestRender(): void }, private theme: ThemeLike) {}
  set(todos: Todo[], collapsed: boolean, flow?:FlowProgress): void { this.state = { todos, collapsed, flow }; this.cached = undefined; this.tui.requestRender(); }
  invalidate(): void { this.cached = undefined; }
  render(width: number): string[] {
    if (!this.cached || this.cached.width !== width) {
      const {todos,collapsed,flow} = this.state;
      const lines = flow ? flowLines(flow,width,collapsed,this.theme) : [];
      if (!flow || !collapsed) lines.push(...todoLines(todos, {collapsed:collapsed || !!flow,theme:this.theme,width}));
      this.cached = {width,lines};
    }
    return this.cached.lines;
  }
}
