import { wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { agentTotals, type AgentCall } from '../lib/agent-usage.ts';
import { formatMoney, formatTokens } from './data.ts';

const tokens = (n:number|null) => n === null ? 'unknown' : formatTokens(n);
const money = (n:number|null) => formatMoney(n ?? undefined);
function comparison(t:ReturnType<typeof agentTotals>) {
  if (t.delta === null || !t.baseline) return 'rate comparison unavailable';
  if (Math.abs(t.delta) < 1e-12) return 'same rates';
  const percent = Math.abs(t.delta / t.baseline * 100).toFixed(1);
  return `${money(Math.abs(t.delta))} ${t.delta > 0 ? 'cheaper' : 'more expensive'} (${percent}%)`;
}

export function agentSpending(calls:AgentCall[]) {
  const t = agentTotals(calls);
  if (calls.every(c=>c.subscription)) return tokens(t.tokens)+' tokens · subscription';
  if (calls.some(c=>c.subscription)) {
    const api = agentTotals(calls.filter(c=>!c.subscription));
    return (api.billed === null ? 'est. '+money(api.price) : 'billed '+money(api.billed))+' + subscription';
  }
  const amount = t.billed === null ? 'est. '+money(t.price) : 'billed '+money(t.billed);
  return t.delta == null ? amount : amount+' · '+comparison(t)+' vs parent rates';
}

export function agentSummary(calls:AgentCall[]) {
  const t = agentTotals(calls);
  const counts = `${t.agents} agent${t.agents === 1 ? "" : "s"} · ${t.calls} call${t.calls === 1 ? "" : "s"} · ${tokens(t.tokens)} tokens`;
  const billed = t.billed === null ? "" : ` · billed ${money(t.billed)}`;
  if (calls.every(c => c.subscription)) return counts + " · subscription";
  if (calls.some(c=>c.subscription)) return counts + ' · ' + agentSpending(calls) + ' · rate comparison unavailable';
  return `${counts}${billed} · est. ${money(t.price)} · ${comparison(t)} vs parent rates`;
}

export function renderAgents(calls:AgentCall[], width:number) {
  const lines = ['Agents · current branch'];
  if (!calls.length) lines.push('No orchestrator calls recorded.');
  else {
    const t = agentTotals(calls);
    lines.push(agentSummary(calls), `Same tokens at catalog rates: agents ${money(t.price)} · parent ${money(t.baseline)}`,
      'Rate comparison only, not savings vs doing the task solo. Excludes Jev and parent chat.');
    if (calls.some(c=>c.subscription)) lines.push('Subscription: token counts only, no per-call USD comparison.');
    const groups = new Map<string,AgentCall[]>();
    for (const call of calls) {
      const group = groups.get(call.id) ?? [];
      group.push(call);
      groups.set(call.id,group);
    }
    for (const group of [...groups.values()].reverse()) {
      const first = group[0], row = agentTotals(group);
      lines.push('', `${first.plan} · ${first.role} · ${first.model}${first.failed ? ' · failed' : ''}`,
        `  ${row.calls} call${row.calls === 1 ? "" : "s"} · ${first.seconds.toFixed(1)}s · in ${tokens(row.input)} · out ${tokens(row.output)} · cache read ${tokens(row.read)} / write ${tokens(row.write)}`,
        `  ${row.billed !== null ? 'billed '+money(row.billed)+' · ' : ''}est. ${money(row.price)} vs ${money(row.baseline)} (${first.parent}) · ${comparison(row)}`);
    }
  }
  return lines.flatMap(line=>line ? wrapTextWithAnsi(line,width) : ['']);
}
