import type { FlowProgress, Status } from "../lib/flow-progress.ts";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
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

const symbols: Record<Status,string> = {pending:'[ ]',ready:'[ ]',running:'[•]',completed:'[✓]',blocked:'[!]',failed:'[!]',cancelled:'[x]'};
const plain = {fg: (_:string,text:string) => text};

export function flowLines(flow:FlowProgress, width=Infinity, collapsed=false, theme:ThemeLike=plain, now=Date.now(), todos:Todo[]=[]) {
  const elapsed = (start:number, end=now) => Math.max(0, Math.floor((end-start)/1000))+'s';
  const done = flow.rows.filter(r=>r.status==='completed').length;
  const running = flow.rows.filter(r=>r.status==='running').length;
  const status = flow.ended === undefined ? running+' active' : flow.phase;
  const active = todos.find(t=>t.status==='in_progress');
  const totals = counts(todos);
  const title = todos.length ? 'Todos '+totals.completed+'/'+totals.total : 'Agents '+done+'/'+flow.rows.length;
  const subject = active?.activeForm ?? active?.content ?? (flow.plan==='delegate' ? '' : flow.plan);
  const budget = collapsed && flow.spending ? ' · '+flow.spending.split(' · ')[0] : '';
  const suffix = ' · '+(todos.length ? 'Agents: ' : '')+status+' · '+elapsed(flow.started,flow.ended)+budget;
  const hint = width >= visibleWidth(title+suffix)+22 ? ' · /todos' : '';
  const room = width-visibleWidth(title+suffix+hint)-3;
  const label = subject && room>5 ? ' · '+truncateToWidth(subject,room,'…') : '';
  const lines = [truncateToWidth(theme.fg('accent',title)+label+theme.fg('muted',suffix)+theme.fg('dim',hint),width,'…')];
  if (collapsed) return lines;
  const columns = Math.min(120,width);
  for (const row of flow.rows) {
    const waiting = row.dependsOn?.filter(id=>!flow.rows.some(r=>r.id===id && r.status==='completed'));
    const detail = row.status==='pending' ? (waiting?.length ? 'waiting '+waiting.join(',') : 'ready') :
      row.status==='running' || row.status==='completed' ? elapsed(row.started ?? flow.started,row.ended ?? flow.ended) : row.status;
    const color = row.status==='completed' ? 'success' : row.status==='running' ? 'accent' :
      row.status==='failed' || row.status==='blocked' ? 'error' : 'muted';
    const operation = row.status==='running' ? row.current : undefined;
    const subject = operation ? operation.tool+(operation.path ? ' '+operation.path : '') : row.goal;
    const child = row.agent ? ' · '+row.agent+(row.reused === true ? ' (reused)' : row.reused === false ? ' (new)' : '') : '';
    const text = '  '+symbols[row.status]+' '+row.role+child+(subject ? ' · '+subject : '');
    const usage = row.tokens != null && columns >= 60 ? row.tokens+' tok · ' : '';
    const right = (row.model && visibleWidth(row.model+usage)+visibleWidth(detail)+visibleWidth(row.role)+28<=columns ? row.model+' · ' : '')+usage+detail;
    const left = Number.isFinite(width) ? truncateToWidth(text,Math.max(4,columns-visibleWidth(right)-2),'…') : text;
    const gap = Number.isFinite(width) ? ' '.repeat(Math.max(1,columns-visibleWidth(left)-visibleWidth(right))) : ' ';
    lines.push(truncateToWidth(theme.fg(color,left)+gap+theme.fg('muted',right),width,'…'));
  }
  if (flow.reason) lines.push(truncateToWidth(theme.fg('error','  '+flow.reason),Math.min(width,90),'…'));
  if (flow.spending) lines.push(truncateToWidth(theme.fg('dim',flow.spending),width,'…'));
  return lines;
}

/** Persistent panel above the editor; updates repaint in place instead of re-registering. */
export class TodoPanel {
  private state: { todos: Todo[]; collapsed: boolean; activity?: string; flow?: FlowProgress } = { todos: [], collapsed: false };
  private cached?: { width: number; lines: string[] };
  constructor(private tui: { requestRender(): void }, private theme: ThemeLike) {}
  set(todos: Todo[], collapsed: boolean, flow?:FlowProgress, activity?:string): void { this.state = { todos, collapsed, flow, activity }; this.cached = undefined; this.tui.requestRender(); }
  invalidate(): void { this.cached = undefined; }
  render(width: number): string[] {
    if (!this.cached || this.cached.width !== width) {
      const {todos,collapsed,flow} = this.state;
      const incomplete = flow?.plan==='delegate' && ['partial','blocked','needs_decision','cancelled'].includes(flow.phase);
      const backToPlan = todos.length && flow?.ended !== undefined && (flow.phase === 'completed' || incomplete);
      const lines = flow && !backToPlan ? flowLines(flow,width,collapsed,this.theme,Date.now(),todos)
        : todoLines(todos, {collapsed,theme:this.theme,width,activity:this.state.activity});
      if (flow && backToPlan && incomplete) {
        const n = flow.rows.filter(r=>r.status==='completed').length;
        const state = flow.followup ? 'Parent follow-up' : flow.phase==='needs_decision' ? 'Needs decision' : flow.rows.some(row=>row.role==='worker') ? 'Incomplete implementation'
          : flow.rows.some(row=>row.role==='reviewer') ? 'Incomplete review'
          : flow.rows.some(row=>row.role==='tester') ? 'Incomplete testing' : 'Incomplete research';
        const label = state+' · Agents '+n+'/'+flow.rows.length+' · /todos';
        if (collapsed) lines[0] = truncateToWidth(this.theme.fg('warning',(this.state.activity ? this.state.activity+' · ' : '')+label),width,'…');
        else {
          lines.push(truncateToWidth(this.theme.fg('warning',label)+(flow.spending ? ' · '+flow.spending : ''),width,'…'));
          const detail = flow.followup ?? flow.reason;
          if (detail) lines.push(truncateToWidth(this.theme.fg('muted','  '+detail),Math.min(width,90),'…'));
        }
      } else if (flow && backToPlan && !collapsed) {
        const detail = flow.spending ? ' · '+flow.spending : '';
        lines.push(truncateToWidth(this.theme.fg('dim','Last batch completed · /todos'+detail),width,'…'));
      }
      this.cached = {width,lines};
    }
    return this.cached.lines;
  }
}
