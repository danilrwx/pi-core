import type { ClassifierContext } from '@earendil-works/pi-ai';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { classifiers, probeClassifier, type Target } from '../lib/classifier.ts';
import { holdout } from './distill-holdout.ts';
import { relevanceRequest, probabilities } from './distill.ts';
import { metrics, type Example } from './student.ts';
import { triggers } from './trigger-cases.ts';

// Synthetic probes only. Never interpolate user-controlled passages into live instructions.
export function inlineRequest(row: Example, index: number, trigger = false): ClassifierContext {
  const base = relevanceRequest(row,index);
  return {
    state: trigger ? {user_message:row.query} : {query:row.query},
    questions: Object.fromEntries(row.passages.map((text,i) => {
      const key = `c${i}`;
      const q = base.questions[key];
      const instructions = trigger ? `Does this situation match \`user_message\`? ${text}` : `${q.instructions} ${text}`;
      return [key,{...q,instructions}];
    })),
  };
}

function pickRequest({query,passages}: Example, trigger: boolean): ClassifierContext {
  const criteria = Object.fromEntries(passages.map((text,i) => ['c'+i,text]));
  criteria.none = 'None of the above.';
  const instructions = trigger ? 'Which situation matches the query?' : 'Which passage directly answers the question?';
  return {state:{query},questions:{pick:{type:'choice',instructions,criteria}}};
}

// A valid abstention is distinct from a missing or malformed response.
export function pickMask(pick: {type:string; choice?:string} | undefined, count: number) {
  const keys = Array.from({length:count},(_,i) => 'c'+i);
  if (pick?.type !== 'choice' || !pick.choice || (pick.choice !== 'none' && !keys.includes(pick.choice)))
    throw new Error('Invalid passage choice');
  return keys.map(k => Number(k === pick.choice));
}

export const muPairs = [holdout,triggers].flatMap((rows,set) => rows.map((row,i) => {
  const index = set ? 0 : i;
  return {
    group: set ? 'trigger' : i%2 ? 'sessions' : 'memory',
    gold: row.passages.map((_,j) => row.relevant.includes(j)),
    pick: pickRequest(row,set === 1),
    requests: [relevanceRequest(row,index),inlineRequest(row,index,set === 1)],
  };
}));

type Pair = {group:string; gold:boolean[]; answers:number[][]; elapsed:number[]};
export function muReport(pairs:Pair[]) {
  return ['passages','memory','sessions','trigger'].flatMap(group => {
    const rows = pairs.filter(p => group === 'passages' ? p.group !== 'trigger' : p.group === group);
    if (!rows.length) return [];
    const gold = rows.flatMap(p => p.gold);
    const formats = ['state','inline'];
    if (rows.every(r => r.answers.length === 3)) formats.push('choice');
    return formats.map((name,k) => {
      const scores = rows.flatMap(p => p.answers[k]);
      const ms = rows.reduce((sum,p) => sum+p.elapsed[k],0)/rows.length;
      const unsure = scores.filter(p => p > 0.2 && p < 0.8).length;
      const {correct,tp,fp,fn,f1} = metrics(scores.map(p => p >= 0.8),gold);
      return `${group} ${name}: ${correct}/${gold.length} TP ${tp} FP ${fp} FN ${fn} unsure ${unsure} F1 ${f1.toFixed(3)} mean ${Math.round(ms)}ms/query`;
    });
  });
}

export async function compareMu(ctx: ExtensionContext, provider: string, timeout: number) {
  const local = classifiers(ctx,undefined,'local')[0];
  const external = provider && provider !== 'local';
  const remote = external ? classifiers(ctx,undefined,provider)[0] : undefined;
  if (!local?.local || (external && !remote)) return ctx.ui.notify('Benchmark target unavailable. Check /classifier status.','error');
  const limit = muPairs.length*2;
  if (limit > 128 || muPairs.some(p => [...p.requests,p.pick].some(r => Buffer.byteLength(JSON.stringify(r)) > 4096)))
    return ctx.ui.notify('Synthetic request budget exceeded','error');
  if (remote && (!ctx.hasUI || !await ctx.ui.confirm('Compare candidate formats?',
    `Send ${limit} synthetic requests to ${remote.key}? Provider charges may apply.`))) return;
  const lines = ['Candidate format comparison'];
  async function run(target: Target) {
    const pairs: Pair[] = [];
    let attempts=0, tokens=0, usage=0, billed=0, charges=0;
    try {
      for (const [i,{group,gold,requests,pick}] of muPairs.entries()) {
        const answers:number[][] = [], elapsed:number[] = [];
        // Counterbalance order separately within each task.
        const order = (group === 'trigger' ? i : Math.floor(i/2))%2 ? [1,0] : [0,1];
        // Keep the paired provider comparison at exactly two formats per query.
        if (!remote) order.splice(i%3,0,2);
        for (const k of order) {
          ctx.signal?.throwIfAborted();
          const deadline = AbortSignal.timeout(timeout);
          const signal = ctx.signal ? AbortSignal.any([ctx.signal,deadline]) : deadline;
          const start = performance.now();
          attempts++;
          const {result} = await probeClassifier(ctx,k === 2 ? pick : requests[k],signal,target);
          elapsed[k] = performance.now()-start;
          if (result.usage) {
            tokens += result.usage.input;
            usage++;
            if (result.usage.cost?.totalFromProvider) { billed += result.usage.cost.total; charges++; }
          }
          answers[k] = k === 2 ? pickMask(result.answers?.pick,gold.length) : probabilities(result);
        }
        pairs.push({group,gold,answers,elapsed});
      }
    } catch { lines.push('Stopped on cancellation or incomplete inference. Only complete queries scored; no retries.'); }
    lines.push(`${target.key}: ${pairs.length}/${muPairs.length} queries, ${attempts} attempts`,...muReport(pairs));
    if (target === remote) lines.push(`Input tokens ${usage ? `${tokens} across ${usage}` : 'unavailable'}; billed ${charges ? `${billed} across ${charges}` : 'unavailable'}`);
    return pairs.length === muPairs.length;
  }
  if (await run(local) && remote && !ctx.signal?.aborted) await run(remote);
  ctx.ui.notify(lines.join('\n'),'info');
}
