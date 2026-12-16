import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { matchesKey } from '@earendil-works/pi-tui';
import type { FlowProgress } from '../lib/flow-progress.ts';
import { frameLines, innerWidth, wrapTextWithAnsi } from '../lib/frame.ts';
import { counts, type Todo } from './state.ts';

export function taskDetails(todos: Todo[], flow?: FlowProgress, now = Date.now()) {
  const totals = counts(todos);
  const sections: string[][] = [];
  if (todos.length) sections.push([`Todos (${totals.completed}/${totals.total})`,
    ...todos.map(t => `[${t.status}] ${t.content}${t.activeForm ? ` — ${t.activeForm}` : ''}`)]);
  if (flow) {
    sections.push([`Agents · ${flow.phase}`, ...[flow.reason, flow.spending].filter((v): v is string => !!v)]);
    for (const row of flow.rows) {
      const seconds = row.started === undefined ? '' : ` · ${Math.max(0, Math.floor(((row.ended ?? flow.ended ?? now)-row.started)/1000))}s`;
      const lines = [`${row.id} · ${row.role} · ${row.status}${seconds}`];
      if (row.model) lines.push('Model: '+row.model);
      if (row.dependsOn?.length) lines.push('Depends on: '+row.dependsOn.join(', '));
      if (row.goal) lines.push(row.goal);
      if (row.summary) lines.push((row.status === 'completed' ? 'Result: ' : 'Reason: ')+row.summary);
      sections.push(lines);
    }
  }
  return sections;
}

export function showTasks(ctx: ExtensionContext, read: () => string[][]) {
  return ctx.ui.custom<void>((tui, theme, _keys, done) => {
    let offset = 0, page = 1, limit = 0, starts: number[] = [];
    return {
      render(width: number) {
        const body: string[] = [];
        starts = [];
        for (const [heading, ...lines] of read()) {
          if (body.length) body.push('');
          starts.push(body.length);
          body.push(...wrapTextWithAnsi(theme.fg('accent', heading), innerWidth(width)));
          for (const line of lines) body.push(...wrapTextWithAnsi(line, innerWidth(width)));
        }
        page = Math.max(1, Math.floor(tui.terminal.rows * 0.8) - 4);
        limit = Math.max(0, body.length-page);
        offset = Math.min(offset, limit);
        return frameLines({theme, width, title:'Tasks', body:body.slice(offset,offset+page),
          footer:[theme.fg('dim','↑/↓ scroll · Tab/Shift+Tab section · Esc close')]});
      },
      handleInput(input: string) {
        if (matchesKey(input,'escape') || matchesKey(input,'ctrl+c') || input==='q') return done();
        if (matchesKey(input,'tab')) offset = offset === limit ? 0 : starts.find(i=>i>offset) ?? 0;
        if (matchesKey(input,'shift+tab')) offset = starts.filter(i=>i<offset).pop() ?? 0;
        if (matchesKey(input,'up')) offset--;
        if (matchesKey(input,'down')) offset++;
        if (matchesKey(input,'pageUp')) offset -= page;
        if (matchesKey(input,'pageDown')) offset += page;
        offset = Math.max(0,offset);
        tui.requestRender();
      },
      invalidate() {},
    };
  }, {overlay:true, overlayOptions:{width:'85%',maxHeight:'80%',minWidth:50,anchor:'center'}});
}
