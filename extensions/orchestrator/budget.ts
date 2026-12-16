import { assess } from '../../flow/complexity.ts';
import type { Task } from './graph.ts';

// Limits control new work, not the price of requests already in flight.
export function limitsFor(tasks: Task[], bytes: number, sources: number) {
  const scope = bytes > 262144 || sources > 50 ? 3 : bytes > 32768 || sources > 12 ? 2 : bytes > 8192 || sources > 2 ? 1 : 0;
  function turns(task:Task) {
    const {difficulty} = assess({plan:{request:task.goal},files:{}}, task.role==='explorer'?'research':task.role);
    return Math.min(24, (difficulty>=2.5 ? 12 : difficulty>0 ? 6 : 4) + scope*4);
  }
  const units = tasks.reduce((n,task)=>n+turns(task),0);
  return {turns, seconds:Math.min(600, Math.max(60, units*10)), tokens:Math.min(600000,units*8000)};
}

export function tokenBudget(limit:number) {
  let used = 0, missing = false;
  const stop = new AbortController();
  return {
    signal:stop.signal,
    charge(delta:number) {
      if (!Number.isSafeInteger(delta) || delta<=0) missing = true;
      else used+=delta;
      if (used>=limit) stop.abort(new Error('Team token budget reached'));
    },
    report:()=>({limit,used:missing?null:used,exhausted:stop.signal.aborted}),
  };
}
