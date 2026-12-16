import type { ClassifierContext } from '@earendil-works/pi-ai';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { levels, taskProfile, type Scenario } from '../../flow/task-profile.ts';
import { classifierConfig, localOptions, type LocalOptions } from '../lib/classifier-config.ts';
import { classifyLocal, readyOnDisk } from '../lib/local-classifier.ts';
import { development, validation } from './task-cases.ts';

// Four boundaries between five levels. The references are fixed, not sampled from either split.
const references = [
  ['Find the default timeout in the config file.', 'Найди значение таймаута в настройках.'],
  ['Rename a settings field and update its unit test.', 'Переименуй поле настроек и обнови его тест.'],
  ['Implement a CSV importer with validation and error reporting.', 'Реализуй импорт CSV с проверкой полей и отчётом об ошибках.'],
  ['Redesign a shared API and migrate three services without breaking existing clients.', 'Переработай общий API и переведи три сервиса без нарушения совместимости.'],
];
const splits = [
  ['A single fact or command', 'More than a lookup', 'Один факт или команда', 'Больше, чем поиск факта'],
  ['Simple edit or routine check', 'Implementation or investigation', 'Простая правка или проверка', 'Реализация или исследование'],
  ['Ordinary work in one component', 'Complex diagnosis or interacting systems', 'Обычная работа в одном модуле', 'Сложная диагностика или несколько систем'],
  ['Standard engineering or design', 'Critical safety, concurrency or data integrity', 'Обычная разработка или проектирование', 'Безопасность, конкуренция или сохранность данных'],
];
const choice = (instructions:string, a:string, b:string) => ({type:'choice' as const,instructions,criteria:{a,b}});
export type Family = 'pair'|'tree';
export function juliaRequests(task:string, family:Family): ClassifierContext[] {
  if (family==='pair') return references.flatMap(([en,ru])=>[en,ru].flatMap((anchor,lang)=>[false,true].map(reverse=>({
    state:reverse ? {A:anchor,B:task} : {A:task,B:anchor},
    questions:{
      effort:choice(lang?'Какая задача требует больше времени?':'Which task takes longer?', 'A','B'),
      skill:choice(lang?'Какая задача сложнее для программиста?':'Which task requires more engineering expertise?', 'A','B'),
    },
  }))));
  return splits.map(([low,high,lo,hi])=>({state:{task},questions:{
    direct:choice('Which describes the task?', low,high),
    reverse:choice('Which describes the task?', high,low),
    ru:choice('Что лучше описывает задачу?',lo,hi),
    reverseRu:choice('Что лучше описывает задачу?',hi,lo),
  }}));
}

export type Observation = { gold:number; values:number[][]; flips:number };
async function probabilities(local:LocalOptions, request:ClassifierContext, signal?:AbortSignal) {
  signal?.throwIfAborted();
  const timeout=AbortSignal.timeout(6000);
  const result=await classifyLocal(local,request,signal?AbortSignal.any([timeout,signal]):timeout);
  if(result.stopReason!=='stop') throw Error('Incomplete Julia result');
  return Object.keys(request.questions).map(key=>{
    const answer=result.answers[key];
    if(answer?.type!=='choice') throw Error('Missing binary choice');
    const {a,b}=answer.probabilities;
    if(![a,b].every(v=>Number.isFinite(v)&&v>=0&&v<=1)||Math.abs(a+b-1)>0.01) throw Error('Bad binary distribution');
    return a/(a+b);
  });
}

async function collect(local:LocalOptions, family:Family, cases:Scenario[], signal?:AbortSignal, progress?:(n:number)=>void) {
  if (!readyOnDisk(local)) throw Error('Managed Julia required');
  const rows:Observation[]=[];
  for(const [task,,gold] of cases) {
    const results:number[][]=[];
    for(const request of juliaRequests(task,family)) {
      results.push(await probabilities(local,request,signal));
    }
    rows.push(decodeObservation(family,levels.indexOf(gold),results));
    progress?.(rows.length);
  }
  return rows;
}

export function decodeObservation(family:Family, gold:number, results:number[][]):Observation {
  if(results.length!==(family==='tree'?4:16) || results.some(r=>r.length!==(family==='tree'?4:2))) {
    throw Error('Incomplete prompt group');
  }
  let flips=0;
  const values=splits.map((_,i)=>{
    if(family==='tree') return results[i].map((p,j)=>j%2?p:1-p);
    return [0,1,2,3].map(j=>{
      const index=i*4+(j>=2?2:0);
      const left=results[index][j%2],right=1-results[index+1][j%2];
      flips+=Number((left>=0.5)!==(right>=0.5));
      return (left+right)/2;
    });
  });
  return {gold,values,flips};
}

type Gate = {variant:number; threshold:number};
// The root separates trivial/easy from medium/hard/expert. Fit each subsequent
// split only on its own branch, with equal weight for its two outcomes.
function fitGate(rows:Observation[], i:number, variant:number):Gate {
  const branch=rows.filter(({gold})=>[gold<2,true,gold>=2,gold>=3][i]);
  const above=branch.filter(r=>r.gold>i), below=branch.filter(r=>r.gold<=i);
  if(!above.length || !below.length) throw Error('Incomplete development split');
  let threshold=0.5,best=-1;
  for(const t of [0.5,0.4,0.6,0.3,0.7,0.2,0.8,0.1,0.9]) {
    const rate=above.filter(r=>r.values[i][variant]>=t).length/above.length +
      below.filter(r=>r.values[i][variant]<t).length/below.length;
    if(rate>best) {best=rate;threshold=t;}
  }
  return {variant,threshold};
}
export function juliaLevel(row:Observation, gates:Gate[]) {
  const above=(i:number)=>row.values[i][gates[i].variant]>=gates[i].threshold;
  if(!above(1)) return above(0)?1:0;
  if(!above(2)) return 2;
  return above(3)?4:3;
}
function metrics(rows:Observation[], predict:(r:Observation,i:number)=>number) {
  let exact=0,near=0,error=0,fn=0,fp=0;
  rows.forEach((row,i)=>{
    const level=predict(row,i), delta=Math.abs(level-row.gold);
    exact+=Number(!delta);near+=Number(delta<=1);error+=delta;
    fn+=Number(row.gold===4&&level<4);fp+=Number(row.gold<4&&level===4);
  });
  return {exact,near,error,fn,fp};
}
export function searchJulia(dev:Observation[]) {
  const choices=splits.map((_,i)=>[0,1,2,3].map(j=>fitGate(dev,i,j)));
  const candidates=Array.from({length:256},(_,id)=>{
    const policy=choices.map((variants,i)=>variants[(id>>(2*i))&3]);
    return {policy,...metrics(dev,r=>juliaLevel(r,policy))};
  });
  return candidates.sort((a,b)=>b.exact-a.exact || a.error-b.error || a.fn-b.fn)[0];
}
export function juliaReport(family:Family, winner:ReturnType<typeof searchJulia>, rows:Observation[]) {
  if(rows.length!==validation.length || rows.some((r,i)=>levels[r.gold]!==validation[i][2])) throw Error('Incomplete validation split');
  const names=family==='pair'?['EN/time','EN/skill','RU/time','RU/skill']:['EN','EN/reverse','RU','RU/reverse'];
  const score=metrics(rows,r=>juliaLevel(r,winner.policy));
  const rules=metrics(rows,(_,i)=>levels.indexOf(taskProfile(validation[i][0]).level));
  const fmt=(s:typeof score)=>`${s.exact}/${rows.length} exact, within one ${s.near}, MAE ${(s.error/rows.length).toFixed(2)}, expert FN ${s.fn} FP ${s.fp}`;
  return [`${family} · best of 256 · development ${winner.exact}/${development.length}`,
    winner.policy.map(({variant,threshold},i)=>`>${levels[i]} ${names[variant]} @${threshold}`).join('; '),
    `Validation: ${fmt(score)}`,`Rules: ${fmt(rules)}`,
    ...(family==='pair'?[`Order reversals across all variants: ${rows.reduce((n,r)=>n+r.flips,0)}/${rows.length*16}`]:[])].join('\n');
}
export async function benchmarkJulia(ctx:ExtensionContext) {
  const config=classifierConfig();
  if (!config) return ctx.ui.notify('Invalid classifier configuration','warning');
  // Pin the same local worker configuration across development and validation.
  const local=localOptions(config.local);
  for(const family of ['tree','pair'] as const) {
    const start=performance.now();
    try {
      const progress=(n:number)=>{ if(n%50===0) ctx.ui.setStatus?.('julia-search',family+' '+n+'/300'); };
      const winner=searchJulia(await collect(local,family,development,ctx.signal,progress));
      const rows=await collect(local,family,validation,ctx.signal,n=>progress(development.length+n));
      let control='';
      if(family==='pair') {
        const direct:number[][]=[];
        ctx.ui.setStatus?.('julia-search','Julia: direct comparisons');
        for(const [task] of validation) direct.push(await probabilities(local,directComparison(task),ctx.signal));
        control='\n'+directReport(direct);
      }
      ctx.ui.notify(`local/${local.model} · ${juliaReport(family,winner,rows)}${control}\nLocal replay: ${Math.round((performance.now()-start)/1000)}s`, 'info');
    } catch {
      if(!ctx.signal?.aborted) ctx.ui.notify(`Julia ${family} replay incomplete. Check /classifier status. No fallback.`, 'warning');
      return;
    } finally { ctx.ui.setStatus?.('julia-search',undefined); }
  }
}

// A separate binary diagnostic: put both tasks directly in the answer options.
export function directComparison(task:string):ClassifierContext {
  const anchor=references[2][0];
  const time='Which task takes longer?', skill='Which task requires more engineering expertise?';
  return {state:{domain:'software engineering'},questions:{
    time0:choice(time,task,anchor), time1:choice(time,anchor,task),
    skill0:choice(skill,task,anchor), skill1:choice(skill,anchor,task),
  }};
}
export function directReport(rows:number[][]) {
  if(rows.length!==validation.length || rows.some(r=>r.length!==4)) throw Error('Incomplete direct comparison');
  return ['time','skill'].map((key,j)=>{
    let flips=0,fn=0,fp=0;
    rows.forEach((r,i)=>{
      const a=r[2*j],b=1-r[2*j+1];
      const hard=levels.indexOf(validation[i][2])>=3;
      flips+=Number((a>=0.5)!==(b>=0.5));
      fn+=Number(hard && a+b<1);
      fp+=Number(!hard && a+b>=1);
    });
    return `Direct ${key} (hard/expert vs rest): ${rows.length-fn-fp}/${rows.length}, FN ${fn} FP ${fp}, reversals ${flips}`;
  }).join('\n');
}
