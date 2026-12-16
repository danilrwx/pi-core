import { calibrationReport, propertyLabels } from './property-calibration.ts';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { classifierConfig, localOptions } from '../lib/classifier-config.ts';
import { classifyLocal, readyOnDisk } from '../lib/local-classifier.ts';
import { holdout } from './property-holdout.ts';
import type { ClassifierContext, ClassifierResult } from '@earendil-works/pi-ai';
import { levels, taskProfile } from '../../flow/task-profile.ts';
import { development, validation } from './task-cases.ts';

const flag = (instructions:string, yes:string, no:string) => ({
  type:'bool' as const, instructions, criteria:{true:yes, false:no},
});
export const properties = {
  read: flag('Is the user asking only for information?', 'Explanation, inspection or advice only', 'Run tests or make changes'),
  edit: flag('Must files be changed?', 'Implement a change to code, configuration or text', 'No edits requested'),
  diagnose: flag('Is there an unexplained problem?', 'Find an unknown cause of unexpected behavior', 'No unknown cause to investigate'),
  design: flag('Does the task require a design decision?', 'Choose an architecture or strategy', 'No design choice required'),
  multi: flag('Are multiple software components involved?', 'Two or more interacting components', 'One component or none'),
  loss: flag('Is persistent data at risk?', 'Records may be permanently lost or corrupted', 'No risk to stored records'),
  concurrent: flag('Does correctness depend on timing between operations?', 'Concurrent operations can interfere', 'No concurrent access issue'),
  compatible: flag('Is backwards compatibility explicitly required?', 'Existing clients or formats must still work', 'No compatibility requirement stated'),
  migrate: flag('Must existing persistent data move?', 'Transfer or convert stored records', 'No existing records to migrate'),
  unclear: flag('Is essential information missing?', 'Need clarification before doing the task', 'Enough context to proceed'),
} satisfies ClassifierContext['questions'];
export const keys = Object.keys(properties);
export function propertyRequest(task:string) { return {state:{task},questions:properties}; }
export function probabilities(answers:ClassifierResult['answers']) {
  return keys.map(key=>{
    const a=answers[key];
    if(a?.type!=='bool' || !Number.isFinite(a.probability) || a.probability<0 || a.probability>1) throw Error(`Invalid probability: ${key}`);
    return a.probability;
  });
}

// Four regularized logistic fits estimate P(level > boundary). No tuning on evaluation labels.
export function trainOrdinal(x:number[][], gold:number[]) {
  const width=x[0]?.length;
  if (!width || x.length!==gold.length || x.some(row=>row.length!==width || !row.every(Number.isFinite)) ||
      gold.some(y=>!Number.isInteger(y) || y<0 || y>=levels.length)) throw Error('Invalid training split');
  const dot=(w:number[],row:number[])=>w.reduce((s,v,j)=>s+v*row[j],0);
  const sigmoid=(v:number)=>1/(1+Math.exp(-v));
  const features=x.map(row=>[1,...row]);
  const weights=levels.slice(1).map((_,boundary)=>{
    const w=Array<number>(width+1).fill(0);
    for(let step=0;step<400;step++) {
      const g=w.map(()=>0);
      for(const [i,row] of features.entries()) {
        const residual=Number(gold[i]>boundary)-sigmoid(dot(w,row));
        for(let j=0;j<w.length;j++) g[j]+=residual*row[j];
      }
      for(let j=0;j<w.length;j++) w[j]+=0.4*(g[j]/x.length-(j===0?0:0.02*w[j]));
    }
    return w;
  });
  return (row:number[], q:number)=>{
    if(row.length!==width || !row.every(Number.isFinite) || !(q>0 && q<1)) throw Error('Invalid prediction');
    const augmented=[1,...row];
    // Rearrange crossing cumulative estimates to give a monotone CDF.
    const cdf=weights.map(w=>1-sigmoid(dot(w,augmented))).sort((a,b)=>a-b);
    return cdf.filter(p=>p<q).length;
  };
}

function localFeatures(text:string) {
  const {kind,level}=taskProfile(text);
  return [...levels.map(l=>Number(level===l)), ...['question','research','review','fix','feature','verify'].map(k=>Number(kind===k)),
    Math.min(3,text.length/100),Number(/[а-яё]/i.test(text))];
}

export const splits={
  development:development.map(([text,,level])=>({text,gold:levels.indexOf(level)})),
  validation:validation.map(([text,,level])=>({text,gold:levels.indexOf(level)})),
  holdout:holdout.map(([text,gold])=>({text,gold})),
};
function validateRows(rows:number[][], size:number) {
  if(rows.length!==size || rows.some(row=>row.length!==keys.length || !row.every(p=>Number.isFinite(p) && p>=0 && p<=1)))
    throw Error('Incomplete property replay');
}
export function difficultyReport(train:number[][], test:number[][], split:'validation'|'holdout') {
  const cases=splits[split];
  validateRows(train,development.length);
  validateRows(test,cases.length);
  const summarize=(name:string, predictions:number[])=>{
    let exact=0, near=0, fn=0, fp=0, error=0;
    cases.forEach(({gold},i)=>{
      const d=Math.abs(predictions[i]-gold);
      exact+=Number(!d); near+=Number(d<=1); error+=d;
      fn+=Number(gold===4 && predictions[i]<4); fp+=Number(gold!==4 && predictions[i]===4);
    });
    return `${name}: ${exact}/${cases.length} exact, within one ${near}, MAE ${(error/cases.length).toFixed(2)}, expert FN ${fn} FP ${fp}`;
  };
  const lines=[summarize('rules',cases.map(({text})=>levels.indexOf(taskProfile(text).level)))];
  for(const mode of ['local','properties','combined']) {
    const vector=(text:string,values:number[])=>[
      ...(mode==='properties'?[]:localFeatures(text)),
      ...(mode==='local'?[]:values.map(p=>2*p-1)),
    ];
    const fit=trainOrdinal(splits.development.map(({text},i)=>vector(text,train[i])),splits.development.map(r=>r.gold));
    for(const q of [0.5,0.8]) lines.push(summarize(`${mode} q${q}`,cases.map(({text},i)=>fit(vector(text,test[i]),q))));
  }
  return lines;
}

// Report discrimination separately from difficulty. Rare properties make raw accuracy misleading.
export function propertyStats(rows:number[][]) {
  validateRows(rows,holdout.length);
  return keys.map((key,j)=>{
    const yes:number[]=[],no:number[]=[];
    holdout.forEach(([,,labels],i)=>(labels.includes(key)?yes:no).push(rows[i][j]));
    const tp=yes.filter(p=>p>=0.5).length, fp=no.filter(p=>p>=0.5).length;
    let wins=0;
    for(const a of yes) for(const b of no) wins+=a===b ? 0.5 : Number(a>b);
    return {key,positive:yes.length,tp,fp,balanced:(tp/yes.length+1-fp/no.length)/2,auc:wins/(yes.length*no.length)};
  });
}

export async function benchmarkProperties(ctx:ExtensionContext) {
  const config=classifierConfig();
  if(!config) return ctx.ui.notify('Invalid classifier configuration','warning');
  const local=localOptions(config.local);
  if(!readyOnDisk(local)) return ctx.ui.notify('Install the local model with /classifier local first.','warning');
  const results:Record<keyof typeof splits,number[][]>={development:[],validation:[],holdout:[]};
  try {
    for(const split of ['development','validation','holdout'] as const) {
      const rows=results[split];
      for(const {text} of splits[split]) {
        ctx.signal?.throwIfAborted();
        if(rows.length%10===0) ctx.ui.setStatus?.('property-replay',`${split} ${rows.length}/${splits[split].length}`);
        const timeout=AbortSignal.timeout(30000);
        const signal=ctx.signal?AbortSignal.any([ctx.signal,timeout]):timeout;
        const r=await classifyLocal(local,propertyRequest(text),signal);
        if(r.stopReason!=='stop') throw Error('Incomplete prediction');
        rows.push(probabilities(r.answers));
      }
    }
    const lines=[`Property replay · local/${local.model} · trained on ${results.development.length}`];
    for(const split of ['validation','holdout'] as const)
      lines.push(split,...difficultyReport(results.development,results[split],split));
    const gold = propertyLabels('development',splits.development.map(r=>r.text),keys);
    const actual = propertyLabels('validation',splits.validation.map(r=>r.text),keys);
    lines.push('Validation calibration', calibrationReport(results.development,gold,results.validation,actual));
    for(const s of propertyStats(results.holdout)) lines.push(
      `${s.key}: TP ${s.tp}/${s.positive} FP ${s.fp}, balanced accuracy ${s.balanced.toFixed(3)}, AUC ${s.auc.toFixed(3)}`);
    ctx.ui.notify(lines.join('\n'),'info');
  } catch {
    if(!ctx.signal?.aborted) ctx.ui.notify('Incomplete property replay. Check /classifier status. No fallback.','warning');
  } finally { ctx.ui.setStatus?.('property-replay',undefined); }
}
