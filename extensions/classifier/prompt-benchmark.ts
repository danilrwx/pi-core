import { batteryCases, batteryReport, quantileCases, quantileReport, type QuantileRow } from './battery-benchmark.ts';
import type { ClassifierContext, ClassifierResult } from '@earendil-works/pi-ai';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { routeQuestions } from '../../flow/routing.ts';
import { levels } from '../../flow/task-profile.ts';
import { classifiers, probeClassifier } from '../lib/classifier.ts';
import { validation } from './task-cases.ts';
import { intent } from './task-benchmark.ts';
import { blockerCases, blockerQuestions } from './blocker-cases.ts';

// Frozen after Julia-1 development probes. Never include a label, plan or chat history in state.
const ru = {type:'choice' as const, instructions:'Что просит сделать пользователь?', criteria:{
  discussion:'Объяснить понятие', research:'Изучить код, найти причину или сделать ревью',
  change:'Внести изменения, добавить функцию или исправить ошибку', verify:'Запустить проверки или тесты',
}};
const {verify, ...rest} = ru.criteria;
const taskQuestions = {
  base: routeQuestions(false).intent,
  ru, reordered: {...ru,criteria:{verify,...rest}},
  simple: {type:'choice' as const, instructions:'How difficult is this task?', criteria:Object.fromEntries(levels.map(v => [v,v]))},
};

type Case = {request: ClassifierContext; expected: Record<string,string>; group:'tasks'|'blockers'; ru:boolean};
export const promptCases: Case[] = [
  ...validation.map(([public_hint,kind,level]) => ({group:'tasks' as const,ru:/[а-яё]/i.test(public_hint),
    request:{state:{public_hint},questions:taskQuestions}, expected:{base:intent[kind],ru:intent[kind],reordered:intent[kind],simple:level}})),
  ...blockerCases.map(([public_hint,label]) => ({group:'blockers' as const,ru:/[а-яё]/i.test(public_hint),
    request:{state:{public_hint},questions:blockerQuestions}, expected:{base:label,tuned:label}})),
];

type Row = {sample:Case; answers:ClassifierResult['answers']};
export function promptReport(rows: Row[]) {
  const stats = new Map<string,{n:number; hits:number; ru:number; ruHits:number; fp:number; fn:number; high:number; errors:number}>();
  for (const {sample,answers} of rows) for (const [key,label] of Object.entries(sample.expected)) {
    const answer = answers[key];
    if (answer?.type !== 'choice' || !Object.hasOwn(sample.request.questions[key].criteria,answer.choice) ||
        !Number.isFinite(answer.confidence) || answer.confidence < 0 || answer.confidence > 1) throw Error('Incomplete prediction');
    const name = `${sample.group}/${key}`;
    const s = stats.get(name) ?? {n:0,hits:0,ru:0,ruHits:0,fp:0,fn:0,high:0,errors:0};
    const hit = label === answer.choice;
    s.n++; s.hits += Number(hit); s.ru += Number(sample.ru); s.ruHits += Number(sample.ru && hit);
    if (answer.confidence >= 0.8) { s.high++; s.errors += Number(!hit); }
    const critical = sample.group === 'blockers' ? 'user_decision' : 'expert';
    s.fp += Number(!hit && answer.choice === critical);
    s.fn += Number(!hit && label === critical);
    stats.set(name,s);
  }
  return [...stats].map(([name,s]) => `${name}: ${s.hits}/${s.n}, RU ${s.ruHits}/${s.ru}, EN ${s.hits-s.ruHits}/${s.n-s.ru}, wrong at ≥0.8 ${s.errors}/${s.high}` +
    (name.startsWith('blockers/') ? `, user_decision FP ${s.fp} FN ${s.fn}` : name === 'tasks/simple' ? `, expert FP ${s.fp} FN ${s.fn}` : ''));
}

export async function benchmarkPrompts(ctx: ExtensionContext, args: string, timeoutMs: number, suite: 'prompts'|'battery'|'quantiles' = 'prompts') {
  const battery = suite === 'battery';
  const sweep = suite === 'quantiles';
  const samples = sweep ? quantileCases : battery ? batteryCases : promptCases;
  const title = sweep ? 'Difficulty quantiles' : battery ? 'Step battery' : 'Routing prompts';
  const [provider,from,extra] = args.trim().split(/\s+/);
  const first = from ? Number(from) : 1;
  if (extra || !Number.isSafeInteger(first) || first < 1 || first > samples.length)
    return ctx.ui.notify(`Use benchmark ${suite} [PROVIDER [FIRST]] with a one-based task number.`, 'warning');
  const cases = samples.slice(first-1);
  const local = !provider || provider === 'local';
  const target = classifiers(ctx,undefined,local ? 'local' : provider)[0];
  if (!target || (local ? !target.local : !/(?:^|\/)jev(?:-|$)/.test(target.model.id)))
    return ctx.ui.notify('Choose the managed local classifier or a registered Jev model.', 'warning');
  if (samples.length !== (sweep ? 300 : battery ? 40 : 260) || samples.some(c=>Buffer.byteLength(JSON.stringify(c.request))>4096))
    return ctx.ui.notify('Synthetic request budget exceeded.', 'error');
  if (!local && (!ctx.hasUI || !await ctx.ui.confirm(sweep ? 'Compare difficulty quantiles?' : battery ? 'Compare step battery?' : 'Compare routing prompts?',
    `Send ${cases.length} synthetic requests to ${target.key} starting at ${first}? Provider charges may apply.`))) return;
  const rows: Row[] = [];
  const ratings: QuantileRow[] = [];
  const steps: Parameters<typeof batteryReport>[0] = [];
  let attempts=0, tokens=0, usage=0, cost=0, billed=0;
  const start = performance.now();
  try {
    for (const sample of cases) {
      ctx.signal?.throwIfAborted();
      const deadline = AbortSignal.timeout(local && !battery ? timeoutMs : Math.max(timeoutMs,15000));
      const signal = ctx.signal ? AbortSignal.any([ctx.signal,deadline]) : deadline;
      attempts++;
      const {result} = await probeClassifier(ctx,structuredClone(sample.request),signal,target);
      if (result.usage) {
        usage++; tokens += result.usage.input;
        if (result.usage.cost?.totalFromProvider) { billed++; cost += result.usage.cost.total; }
      }
      // Reject incomplete answers before starting another paid request.
      if ('split' in sample) {
        const row = {sample,answers:result.answers};
        quantileReport([row]);
        ratings.push(row);
      } else if ('gold' in sample) {
        const row = {sample,answers:result.answers};
        batteryReport([row]);
        steps.push(row);
      } else {
        const row = {sample,answers:result.answers};
        promptReport([row]);
        rows.push(row);
      }
    }
  } catch { /* No retries or alternate targets. Only complete pairs are scored. */ }
  const completed = rows.length + steps.length + ratings.length;
  ctx.ui.notify([`${title} · ${target.key} · ${completed}/${cases.length} complete, ${attempts} attempts, start ${first}`,
    ...promptReport(rows), ...batteryReport(steps), ...quantileReport(ratings), `Mean ms/attempt ${attempts ? Math.round((performance.now()-start)/attempts) : 'n/a'}`,
    `Input tokens ${usage ? `${tokens} across ${usage}` : 'unavailable'}; billed ${billed ? `${cost} across ${billed}` : 'unavailable'}`,
    ...(completed === cases.length ? [] : [`Stopped early. No retries. Last attempted index: ${attempts ? first+attempts-1 : 'none'}.`])].join('\n'), 'info');
}
