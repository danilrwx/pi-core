import { calculateCost, type Usage } from '@earendil-works/pi-ai';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

export const AGENT_USAGE = 'pi-core:agent:v1';
type Model = NonNullable<ExtensionContext['model']>;
type Meta = { id:string; plan:string; role:string; parent:string; seconds:number; failed:boolean; subscription:boolean };
export type AgentCall = Meta & { model:string; usage:Usage; price:number|null; baseline:number|null };
type RecordUsage = Parameters<ExtensionAPI['appendUsage']>[0];

// Price each individual turn: long-context tiers can differ between turns.
function price(model:Model, usage:Usage) {
  const keys = ['input','output','cacheRead','cacheWrite'] as const;
  if (!model.cost || !keys.some(k => usage[k] > 0) || keys.some(k => !Number.isSafeInteger(usage[k]) || usage[k] < 0)) return null;
  const cost = calculateCost(model, {...usage, cost:{...usage.cost}});
  // Pi uses zero prices for unpriced models and unsupported cache categories.
  if (keys.some(k => usage[k] > 0 && !(cost[k] > 0))) return null;
  return Number.isFinite(cost.total) ? cost.total : null;
}

export function agentRecord(meta:Omit<Meta,'parent'>, model:Model, parent:Model, usage:Usage, parentSubscription = meta.subscription):RecordUsage {
  const note = {...meta, parent:`${parent.provider}/${parent.id}`, price:meta.subscription ? null : price(model, usage),
    baseline:parentSubscription ? null : price(parent, usage)};
  return {kind:AGENT_USAGE, provider:model.provider, model:model.id, usage, note:JSON.stringify(note)};
}

export function agentCalls(entries:readonly unknown[]):AgentCall[] {
  const calls:AgentCall[] = [];
  for (const entry of entries) {
    const e = entry as RecordUsage & {type?:string};
    if (e?.type !== 'usage' || e.kind !== AGENT_USAGE || !e.note || !e.usage?.cost) continue;
    try {
      const m = JSON.parse(e.note);
      if (![m.id,m.plan,m.role,m.parent,e.model,e.provider].every(v => typeof v === 'string' && !/[\x00-\x1f\x7f-\x9f]/.test(v)) ||
          !Number.isFinite(m.seconds) || ![m.price,m.baseline].every(v => v === null || (Number.isFinite(v) && v > 0))) continue;
      calls.push({...m,model:`${e.provider}/${e.model}`,usage:e.usage});
    } catch { /* Skip malformed session metadata. */ }
  }
  return calls;
}

export function agentTotals(calls:AgentCall[]) {
  const sum = (get:(row:AgentCall)=>number|null) => {
    let total = 0;
    for (const row of calls) {
      const value = get(row);
      if (value == null || !Number.isFinite(value) || value < 0) return null;
      total += value;
    }
    return total;
  };
  const price = sum(c=>c.price), baseline = sum(c=>c.baseline);
  const billed = sum(c=>!c.subscription && c.usage.cost.totalFromProvider ? c.usage.cost.total : null);
  const input = sum(c=>c.usage.input), output = sum(c=>c.usage.output);
  const read = sum(c=>c.usage.cacheRead), write = sum(c=>c.usage.cacheWrite);
  const tokens = sum(c=>c.usage.input+c.usage.output+c.usage.cacheRead+c.usage.cacheWrite);
  const delta = baseline && price != null ? baseline - price : null;
  return {agents:new Set(calls.map(c=>c.id)).size, calls:calls.length, input,output,read,write,tokens,price,baseline,billed,delta};
}
