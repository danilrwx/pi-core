export const FLOW_PROGRESS = 'pi-core:flow-progress';
export const FLOW_CANCEL = 'pi-core:flow-cancel';
export interface FlowCancel { session: string; started: number; id: string }
export type Status = 'pending' | 'ready' | 'running' | 'completed' | 'blocked' | 'cancelled' | 'failed';
export interface FlowRow {
  id: string; role: string; status: Status; goal?: string; model?: string; summary?: string; dependsOn?: string[];
  started?: number; ended?: number; tokens?: number | null; agent?: string; reused?: boolean;
  current?: { tool: string; path?: string }; history?: { tool: string; path?: string }[]; filesRead?: string[];
}
export type TaskInfo = Pick<FlowRow, 'goal'|'dependsOn'|'summary'>;
export interface FlowProgress {
  session: string; plan: string; phase: string; started: number; ended?: number;
  rows: FlowRow[]; reason?: string; followup?: string; spending?: string;
}

export function validAgent(value:unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim() === value &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}

export const HISTORY_LIMIT = 12;
export const FILE_LIMIT = 64;
// Activity carries tool names and relative paths only, never arguments or tool output.
export function activityPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && !/^~|[\\:\p{Cc}\p{Cf}]/u.test(value) &&
    value.split('/').every(part => !!part && part !== '.' && part !== '..');
}

// Only the latest stage needs a live panel. Costs and elapsed time span the tool call.
export function trackFlow(session: string, plan: string, emit: (snapshot: FlowProgress) => void) {
  const state: FlowProgress = {session, plan, phase:'starting', started:Date.now(), rows:[]};
  const publish = () => emit(structuredClone(state));
  function task(id: string, role: string, status: Status, info?: TaskInfo) {
    let row = state.rows.find(r => r.id === id);
    if (!row) {
      row = {id, role, status, goal:info?.goal, dependsOn:info?.dependsOn};
      state.rows.push(row);
    }
    row.status = status;
    if (info?.summary) row.summary = info.summary;
    if (status === 'running') row.started ??= Date.now();
    if (['completed','blocked','failed','cancelled'].includes(status)) row.ended = Date.now();
    publish();
  }
  return {
    started: state.started,
    task,
    activity(id: string, tool: string, path?: string) {
      const row = state.rows.find(r => r.id === id);
      if (row?.status !== 'running' || state.ended !== undefined || !/^[\w.-]{1,64}$/.test(tool)) return;
      const file = activityPath(path) ? path : undefined;
      row.current = file ? {tool, path:file} : {tool};
      if (tool !== 'thinking') {
        const history = row.history ??= [];
        // Read start has no path. Successful completion supplies it for that same call.
        const pending = file && history.find(item => item.tool === tool && !item.path);
        if (pending) pending.path = file;
        else history.push(row.current);
        if (history.length > HISTORY_LIMIT) history.shift();
      }
      if (file && ['read', 'snapshot_read', 'repo_read'].includes(tool)) {
        const files = row.filesRead ??= [];
        if (!files.includes(file)) files.push(file);
        if (files.length > FILE_LIMIT) files.shift();
      }
      publish();
    },
    tokens(id: string, delta: number) {
      const row = state.rows.find(r => r.id === id);
      if (!row || state.ended !== undefined || row.tokens === null) return;
      // A missing turn makes the cumulative total unknown, even if later turns report usage.
      const total = (row.tokens ?? 0) + delta;
      row.tokens = delta >= 0 && Number.isSafeInteger(total) ? total : null;
      publish();
    },
    agent(taskId:string, agent:string, reused:boolean) {
      const row = state.rows.find(r => r.id === taskId);
      if (row?.status !== 'running' || state.ended !== undefined || !validAgent(agent) || typeof reused !== 'boolean') return;
      row.agent = agent;
      row.reused = reused;
      publish();
    },
    model(id:string, model:string) {
      const row = state.rows.find(r => r.id === id);
      if (row) { row.model = model; publish(); }
    },
    stage(phase:string) { state.phase = phase; state.rows = []; },
    resume() {
      state.phase = 'analysis';
      state.rows = state.rows.filter(r=>r.status==='completed');
      delete state.ended;
      delete state.reason;
    },
    spending(text:string) { state.spending = text; publish(); },
    finish(phase:string, reason?:string) {
      if (!state.rows.length) return;
      state.phase = phase;
      state.reason = reason;
      state.ended = Date.now();
      for (const row of state.rows) {
        if (row.ended !== undefined) continue;
        row.status = row.status === 'running' && phase !== 'cancelled' ? 'failed' : 'cancelled';
        row.ended = state.ended;
      }
      publish();
    },
  };
}
