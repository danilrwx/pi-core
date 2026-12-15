import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { ClassifierContext } from '@earendil-works/pi-ai';
import { classifiers, probeClassifier } from '../lib/classifier.ts';

import { cases, holdout, criteriaFor } from './cases.ts';

type Observation = typeof cases[number] & { probability:number; ms:number };
export function summarize(rows:Observation[], threshold:number) {
  let fp = 0, fn = 0;
  for (const {probability,expected} of rows) {
    if (probability >= threshold && !expected) fp++;
    if (probability < threshold && expected) fn++;
  }
  return {correct:rows.length-fp-fn, fp, fn};
}

function reportFor(key:string, rows:Observation[], total:number) {
  const elapsed = rows.length ? Math.round(rows.reduce((sum,r) => sum+r.ms,0)/rows.length)+' ms avg' : 'no timings';
  const lines = [key+': '+rows.length+'/'+total+' answered · '+(total-rows.length)+' unanswered · '+elapsed];
  if (!rows.length) return lines[0];
  for (const threshold of [0.5,0.8]) {
    const {correct,fp,fn} = summarize(rows,threshold);
    lines.push('≥'+threshold+' · '+correct+'/'+rows.length+' correct · FP '+fp+' · FN '+fn);
  }
  const split = (name:string, subset:Observation[]) => name+' '+summarize(subset,0.5).correct+'/'+subset.length;
  const groups = ['en','ru'].map(lang=>split(lang,rows.filter(r=>r.language===lang)));
  if (rows.some(r=>r.original)) groups.unshift(split('original',rows.filter(r=>r.original)));
  lines.push('≥0.5 · '+groups.join(' · '));
  const features = new Set(rows.map(r=>r.feature));
  lines.push([...features].map(f=>split(f,rows.filter(r=>r.feature===f))).join(' · '));
  return lines.join('\n');
}

export async function compare(ctx:ExtensionContext, order:string, timeout:number, validation=false) {
  const samples = validation ? holdout : cases;
  const names = [...new Set(order.split(','))];
  if (names.length > 4 || names.some(n => !n)) return ctx.ui.notify('Use /classifier compare local[,provider/model,...] (up to 4)', 'error');
  const targets = names.map(name => classifiers(ctx,undefined,name)[0]);
  if (targets.some(t => !t)) return ctx.ui.notify(`Unavailable: ${names.filter((_,i) => !targets[i]).join(', ')}. Check /classifier status.`, 'error');
  const unique = [...new Map(targets.map(t => [t.key,t])).values()];
  if (unique.some(t => !t.local) && (!ctx.hasUI || !await ctx.ui.confirm('Compare classifiers?',
    `Send ${samples.length} fixed synthetic examples each to ${unique.map(t => t.key).join(', ')}? Provider charges may apply.`))) return;
  const report: string[] = [];
  for (const target of unique) {
    const rows:Observation[] = [];
    const tuned:Observation[] = [];
    for (const sample of samples) {
      const {text,instructions} = sample;
      if (ctx.signal?.aborted) return;
      const start = performance.now();
      try {
        const deadline = AbortSignal.timeout(timeout);
        const signal = ctx.signal ? AbortSignal.any([ctx.signal,deadline]) : deadline;
        async function score(criteria:{true:string;false:string}) {
          const request:ClassifierContext = {state:{text},questions:{decision:{type:'bool',instructions,criteria}}};
          const {result} = await probeClassifier(ctx,request,signal,target);
          const a = result.answers?.decision;
          if (a?.type !== 'bool' || !Number.isFinite(a.probability) || a.probability < 0 || a.probability > 1) throw Error('Invalid answer');
          return a.probability;
        }
        const base = await score({true:'Yes',false:'No'});
        rows.push({...sample, probability:base, ms:performance.now()-start});
        if (validation && target.local) {
          // Frozen before validation. An experimental score, not a calibrated probability.
          const domain = await score(criteriaFor(sample.feature));
          const explicit = await score({true:'The answer to the question is yes.',false:'The answer to the question is no.'});
          tuned.push({...sample, probability:Math.max(base,explicit)*domain, ms:performance.now()-start});
        }
      } catch { break; }
    }
    report.push(reportFor(target.key, rows, samples.length));
    if (validation && target.local) report.push(reportFor(target.key+' experimental ×3', tuned, samples.length));
  }
  ctx.ui.notify(report.join('\n'),'info');
}
