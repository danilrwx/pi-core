import { calculateCost, type Usage } from '@earendil-works/pi-ai';
import { validAgent } from './flow-progress.ts';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

export const AGENT_USAGE = 'pi-core:agent:v1';
type Model = NonNullable<ExtensionContext['model']>;
// id groups the turns of one dispatch. agent identifies the child across dispatches.
type Meta = { id:string; plan:string; role:string; parent:string; seconds:number; failed:boolean; subscription:boolean; agent?:string; reused?:boolean };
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
      // Older records lack child metadata. Keep their accounting, never guess reuse.
      if (!validAgent(m.agent)) delete m.agent;
      if (typeof m.reused !== 'boolean') delete m.reused;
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
  const count = (key:'input'|'output'|'cacheRead'|'cacheWrite') => sum(c=>Number.isSafeInteger(c.usage[key]) ? c.usage[key] : null);
  const input = count('input'), output = count('output');
  const read = count('cacheRead'), write = count('cacheWrite');
  const prompt = input === null || read === null || write === null ? null : input + read + write;
  const cacheRatio = prompt && read !== null ? read / prompt : null;
  const tokens = prompt === null || output === null ? null : prompt + output;
  const delta = baseline && price != null ? baseline - price : null;
  const runs = new Map(calls.map(c=>[c.id,c]));
  const children = calls.length && calls.every(c=>c.agent && c.agent===runs.get(c.id)?.agent)
    ? new Set(calls.map(c=>c.agent)).size : null;
  const reused = calls.length && calls.every(c=>typeof c.reused==='boolean' && c.reused===runs.get(c.id)?.reused)
    ? [...runs.values()].filter(c=>c.reused).length : null;
  return {agents:runs.size, children, reused, cacheRatio, calls:calls.length, input,output,read,write,tokens,price,baseline,billed,delta};
}
