import type { LiveFeature } from './classifier-config.ts';

type Row = {feature:LiveFeature; model:string; calls:number; errors:number; applied:number;
  elapsed:number; savedChars:number; cost?:number};
// Extensions are loaded by separate module loaders. Keep only per-process counters, never payloads.
const id = Symbol.for('pi-core.classifier-stats.v2');
const rows = ((globalThis as typeof globalThis & {[id]?:Map<LiveFeature,Row>})[id] ??= new Map());

export function measured(feature:LiveFeature, model:string, ms:number, success:boolean, cost?:number) {
  const row:Row = rows.get(feature) ?? {feature, model, calls:0, errors:0, applied:0, elapsed:0, savedChars:0, cost:0};
  if (row.model !== model) row.model = 'multiple';
  row.calls++;
  if (!success) row.errors++;
  row.elapsed += ms;
  if (row.cost !== undefined && cost !== undefined && Number.isFinite(cost) && cost >= 0) row.cost += cost;
  else delete row.cost;
  rows.set(feature,row);
}

export function applied(feature:LiveFeature, delta:{savedChars?:number} = {}) {
  const row = rows.get(feature);
  if (!row) return;
  row.applied++;
  row.savedChars += delta.savedChars ?? 0;
}

export function classifierStats() {
  return Array.from(rows.values(), ({elapsed,...row}) => ({...row,avgMs:Math.round(elapsed / row.calls)}));
}

// A successful shadow sample applies only to the same effective policy and profile.
const shadowId = Symbol.for('pi-core.classifier-shadow.v1');
const samples = ((globalThis as typeof globalThis & {[shadowId]?:Map<LiveFeature,string>})[shadowId] ??= new Map());
export function observed(feature:LiveFeature, policy:string) { samples.set(feature,policy); }
export function hasSample(feature:LiveFeature, policy:string) { return samples.get(feature) === policy; }
export function resetSample(feature:LiveFeature) { samples.delete(feature); }
