import type { Feature } from './classifier-config.ts';

type Row = {feature:Feature; model:string; calls:number; errors:number; applied:number;
  elapsed:number; savedChars:number; avoidedWakeups:number; cost?:number};
// Extensions are loaded by separate module loaders. Keep only per-process counters, never payloads.
const id = Symbol.for('pi-core.classifier-stats.v1');
const rows = ((globalThis as typeof globalThis & {[id]?:Map<Feature,Row>})[id] ??= new Map());

export function measured(feature:Feature, model:string, ms:number, success:boolean, cost?:number) {
  const row:Row = rows.get(feature) ?? {feature, model, calls:0, errors:0, applied:0, elapsed:0, savedChars:0, avoidedWakeups:0, cost:0};
  if (row.model !== model) row.model = 'multiple';
  row.calls++;
  if (!success) row.errors++;
  row.elapsed += ms;
  if (row.cost !== undefined && cost !== undefined && Number.isFinite(cost) && cost >= 0) row.cost += cost;
  else delete row.cost;
  rows.set(feature,row);
}

export function applied(feature:Feature, delta:{savedChars?:number; avoidedWakeups?:number} = {}) {
  const row = rows.get(feature);
  if (!row) return;
  row.applied++;
  row.savedChars += delta.savedChars ?? 0;
  row.avoidedWakeups += delta.avoidedWakeups ?? 0;
}

export function classifierStats() {
  return Array.from(rows.values(), ({elapsed,...row}) => ({...row,avgMs:Math.round(elapsed / row.calls)}));
}

// A successful shadow sample applies only to the same effective policy and profile.
const shadowId = Symbol.for('pi-core.classifier-shadow.v1');
const samples = ((globalThis as typeof globalThis & {[shadowId]?:Map<Feature,string>})[shadowId] ??= new Map());
export function observed(feature:Feature, policy:string) { samples.set(feature,policy); }
export function hasSample(feature:Feature, policy:string) { return samples.get(feature) === policy; }
export function resetSample(feature:Feature) { samples.delete(feature); }
