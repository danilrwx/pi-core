import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { matchesKey, truncateToWidth } from '@earendil-works/pi-tui';
import type { FlowCancel, FlowProgress, FlowRow } from '../lib/flow-progress.ts';
import { frameLines, innerWidth, scrollbarColumn, wrapTextWithAnsi } from '../lib/frame.ts';
import { counts, type Todo } from './state.ts';

function operation(item: NonNullable<FlowRow['current']>) {
  return item.tool + (item.path ? ' ' + item.path : '');
}

function child(row: FlowRow) {
  if (!row.agent && row.reused === undefined) return '';
  const reuse = row.reused === undefined ? 'reuse unknown' : row.reused ? 'reused' : 'new';
  return `${row.agent ?? 'unknown'} · ${reuse}`;
}

function rowDetails(row: FlowRow, flow: FlowProgress, now: number) {
  const seconds = row.started === undefined ? '' : ` · ${Math.max(0, Math.floor(((row.ended ?? flow.ended ?? now)-row.started)/1000))}s`;
  const lines = [`${row.id} · ${row.role} · ${row.status}${seconds}`];
  const identity = child(row);
  if (identity) lines.push('Child: '+identity);
  if (row.model) lines.push('Model: '+row.model);
  lines.push('Tokens: '+(row.tokens ?? 'unknown'));
  if (row.dependsOn?.length) lines.push('Depends on: '+row.dependsOn.join(', '));
  if (row.goal) lines.push('Goal: '+row.goal);
  if (row.status === 'running') lines.push('Current: '+(row.current ? operation(row.current) : 'starting'));
  if (row.history?.length) lines.push('Recent tools:', ...row.history.map(item => '  '+operation(item)));
  if (row.filesRead?.length) lines.push('Files read:', ...row.filesRead.map(path => '  '+path));
  if (row.summary) lines.push((row.status === 'completed' ? 'Result: ' : 'Reason: ')+row.summary);
  else if (row.status === 'blocked' && flow.reason) lines.push('Reason: '+flow.reason);
  return lines;
}

function overview(todos: Todo[], flow?: FlowProgress, activity?:string) {
  const totals = counts(todos);
  const sections: string[][] = [];
  const open = totals.completed + totals.cancelled < totals.total;
  const paused = activity && activity !== 'Running';
  if (todos.length) sections.push([`Todos (${totals.completed}/${totals.total})`+(open && activity ? ' · '+activity : ''),
    ...todos.map(t => `[${t.blockedReason ? "blocked" : paused && t.status==="in_progress" ? "paused" : t.status}] ${t.content}${t.blockedReason ? ` — ${t.blockedReason}` : ''}${!paused && t.activeForm ? ` — ${t.activeForm}` : ''}`)]);
  if (flow) {
    const tracked = flow.rows.filter(r => r.reused !== undefined);
    const reuse = tracked.length ? `Child sessions reused on ${tracked.filter(r => r.reused).length}/${tracked.length} tracked tasks` : undefined;
    sections.push([`Agents · ${flow.phase}`, ...[flow.followup ? 'Parent follow-up: '+flow.followup : undefined, flow.reason, reuse, flow.spending].filter((v): v is string => !!v)]);
  }
  return sections;
}

export function taskDetails(todos: Todo[], flow?: FlowProgress, now = Date.now(), activity?:string) {
  const sections = overview(todos, flow, activity);
  if (flow) for (const row of flow.rows) sections.push(rowDetails(row, flow, now));
  return sections;
}

export function showTasks(ctx: ExtensionContext, read: () => {todos: Todo[]; flow?: FlowProgress; activity?:string}, cancel: (target: FlowCancel) => void) {
  return ctx.ui.custom<void>((tui, theme, _keys, done) => {
    let offset = 0, page = 1, limit = 0, starts: number[] = [];
    let selected: string | undefined, run: number | undefined, focused = false;
    let confirming: FlowCancel | undefined;
    const requested = new Set<string>();
    let listStart = 0;
    function target(flow?: FlowProgress): FlowCancel | undefined {
      if (!flow || flow.plan !== 'delegate' || flow.started !== run || flow.ended !== undefined ||
          flow.session !== ctx.sessionManager.getSessionId() || !selected || requested.has(selected)) return;
      const row = flow.rows.find(r => r.id === selected);
      if (row?.status !== 'running' || row.ended !== undefined || !/^[\w-]{1,64}$/.test(row.id)) return;
      return {session:flow.session, started:flow.started, id:row.id};
    }
    return {
      render(width: number) {
        const {todos, flow, activity} = read();
        const rows = flow?.rows ?? [];
        if (run !== flow?.started || (selected !== undefined && !rows.some(row => row.id === selected))) {
          run = flow?.started;
          selected = (rows.find(row => row.status === 'running') ?? rows[0])?.id;
          focused = false;
          confirming = undefined;
          requested.clear();
          offset = 0;
        }
        const body: string[] = [];
        starts = [];
        const room = innerWidth(width, true);
        function section([heading, ...lines]: string[]) {
          if (body.length) body.push('');
          starts.push(body.length);
          body.push(...wrapTextWithAnsi(theme.fg('accent', heading), room));
          for (const line of lines) {
            if (focused && /^(Goal|Recent tools|Files read|Result|Reason):/.test(line)) starts.push(body.length);
            body.push(...wrapTextWithAnsi(line, room));
          }
        }
        if (!focused) {
          for (const group of overview(todos, flow, activity)) section(group);
          listStart = body.length;
          for (const row of rows) {
            const current = row.id === selected;
            const status = row.status === 'running' && row.current ? operation(row.current) : row.status;
            const text = [`${current ? '›' : ' '} ${row.id}`, row.role, status, child(row)].filter(Boolean).join(' · ');
            body.push(theme.fg(current ? 'accent' : 'muted', truncateToWidth(text, room, '…')));
          }
        }
        const row = rows.find(r => r.id === selected);
        if (row && flow) section(rowDetails(row, flow, Date.now()));
        const canCancel = target(flow);
        if (!canCancel) confirming = undefined;
        const hints = focused ? '↑↓ scroll · Esc back · q close' : rows.length ? '↑↓ select · Enter details · Esc close' : '↑↓ scroll · Esc close';
        const footer = confirming ? [...wrapTextWithAnsi(`Cancel ${confirming.id}?`, room), 'y yes · n/Esc no'] :
          [hints, (canCancel ? 'x cancel · ' : selected && requested.has(selected) ? 'Cancel requested · ' : '')+'PgUp/PgDn scroll · Tab section'];
        page = Math.max(1, Math.floor(tui.terminal.rows * 0.8) - 3 - footer.length);
        limit = Math.max(0, body.length-page);
        offset = Math.min(offset, limit);
        return frameLines({theme, width, title:focused ? `Agent · ${selected}` : 'Tasks', body:body.slice(offset,offset+page),
          scrollbar:scrollbarColumn(body.length,page,offset), footer:footer.map(line => theme.fg('dim',line))});
      },
      handleInput(input: string) {
        const {flow} = read();
        const rows = flow?.rows ?? [];
        const index = rows.findIndex(row => row.id === selected);
        const live = target(flow);
        if (confirming) {
          if (input === 'y' && live && confirming.started === live.started && confirming.session === live.session && confirming.id === live.id) {
            requested.add(live.id);
            cancel(live);
          }
          confirming = undefined;
        } else if (matchesKey(input,'escape') && focused) {
          focused = false;
          offset = Math.max(listStart, listStart + index - page + 1);
        } else if (matchesKey(input,'escape') || matchesKey(input,'ctrl+c') || input==='q') return done();
        else if (input === 'x' && live) confirming = live;
        else if (matchesKey(input,'enter') && index >= 0) { focused = true; offset = 0; }
        else if (matchesKey(input,'tab')) offset = offset === limit ? 0 : starts.find(i=>i>offset) ?? 0;
        else if (matchesKey(input,'shift+tab')) offset = starts.filter(i=>i<offset).pop() ?? 0;
        else if (matchesKey(input,'up') || matchesKey(input,'down')) {
          const step = matchesKey(input,'up') ? -1 : 1;
          const next = index + step;
          if (!focused && index >= 0 && rows[next]) {
            selected = rows[next].id;
            offset = Math.max(listStart + next - page + 1, Math.min(offset, listStart + next));
          } else offset += step;
        } else if (matchesKey(input,'pageUp')) offset -= page;
        else if (matchesKey(input,'pageDown')) offset += page;
        offset = Math.max(0, Math.min(offset, limit));
        tui.requestRender();
      },
      invalidate() {},
    };
  }, {overlay:true, overlayOptions:{width:'85%',maxHeight:'80%',minWidth:50,anchor:'center'}});
}
