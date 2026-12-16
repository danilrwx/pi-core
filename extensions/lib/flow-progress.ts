export const FLOW_PROGRESS = 'pi-core:flow-progress';
export type Status = 'pending' | 'ready' | 'running' | 'completed' | 'blocked' | 'cancelled' | 'failed';
export interface FlowRow {
  id: string; role: string; status: Status; goal?: string; model?: string; summary?: string; dependsOn?: string[];
  started?: number; ended?: number;
}
export type TaskInfo = Pick<FlowRow, 'goal'|'dependsOn'|'summary'>;
export interface FlowProgress {
  session: string; plan: string; phase: string; started: number; ended?: number;
  rows: FlowRow[]; reason?: string; spending?: string;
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
    if (status === 'running') row.started = Date.now();
    if (['completed','blocked','failed','cancelled'].includes(status)) row.ended = Date.now();
    publish();
  }
  return {
    task,
    model(id:string, model:string) {
      const row = state.rows.find(r => r.id === id);
      if (row) { row.model = model; publish(); }
    },
    stage(phase:string) { state.phase = phase; state.rows = []; },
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
