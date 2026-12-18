import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { matchesKey } from '@earendil-works/pi-tui';
import { frameLines, innerWidth, scrollbarColumn, wrapTextWithAnsi } from '../lib/frame.ts';
import { counts, type Todo } from './state.ts';

export function taskDetails(todos: Todo[], activity?: string): string[] {
  if (!todos.length) return ['No tasks yet.'];
  const { completed, cancelled, total } = counts(todos);
  const open = completed + cancelled < total;
  const paused = activity && activity !== 'Running';
  const title = `Todos (${completed}/${total})` + (open && activity ? ` · ${activity}` : '');
  return [title, ...todos.map(todo => {
    const status = todo.blockedReason ? 'blocked' : paused && todo.status === 'in_progress' ? 'paused' : todo.status;
    const detail = todo.blockedReason ?? (status === 'in_progress' ? todo.activeForm : undefined);
    return `[${status}] ${todo.content}` + (detail ? ` — ${detail}` : '');
  })];
}

export function showTasks(ctx: ExtensionContext, read: () => { todos: Todo[]; activity?: string }) {
  return ctx.ui.custom<void>((tui, theme, _keys, done) => {
    let offset = 0, page = 1, limit = 0;
    const starts: number[] = [];
    return {
      render(width: number) {
        const { todos, activity } = read();
        const [title, ...lines] = taskDetails(todos, activity);
        const room = innerWidth(width, true);
        const body = wrapTextWithAnsi(theme.fg('accent', title), room);
        starts.length = 0;
        for (const line of lines) {
          starts.push(body.length);
          body.push(...wrapTextWithAnsi(line, room));
        }
        const footer = ['↑↓ scroll · PgUp/PgDn page', 'Tab next task · Esc close'];
        page = Math.max(1, Math.floor(tui.terminal.rows * 0.8) - 3 - footer.length);
        limit = Math.max(0, body.length - page);
        offset = Math.min(offset, limit);
        return frameLines({
          theme, width, title: 'Tasks', body: body.slice(offset, offset + page),
          scrollbar: scrollbarColumn(body.length, page, offset), footer: footer.map(line => theme.fg('dim', line)),
        });
      },
      handleInput(input: string) {
        if (matchesKey(input, 'escape') || matchesKey(input, 'ctrl+c') || input === 'q') return done();
        if (matchesKey(input, 'tab')) offset = offset === limit ? 0 : starts.find(i => i > offset) ?? 0;
        else if (matchesKey(input, 'shift+tab')) offset = starts.filter(i => i < offset).pop() ?? 0;
        else if (matchesKey(input, 'up')) offset--;
        else if (matchesKey(input, 'down')) offset++;
        else if (matchesKey(input, 'pageUp')) offset -= page;
        else if (matchesKey(input, 'pageDown')) offset += page;
        else return;
        offset = Math.max(0, Math.min(offset, limit));
        tui.requestRender();
      },
      invalidate() {},
    };
  }, { overlay: true, overlayOptions: { width: '85%', maxHeight: '80%', minWidth: 50, anchor: 'center' } });
}
