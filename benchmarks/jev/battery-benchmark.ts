import type { ClassifierResult } from '@earendil-works/pi-ai';
import { batteryProbe, batteryScores, ordinalQuantile } from '../../flow/battery.ts';
import { levels } from '../../flow/task-profile.ts';
import { development, validation } from './task-cases.ts';

// Freeze by input order, before inference. Four prompts per language and level.
export const batteryCases = levels.flatMap(level => [true,false].flatMap(ru =>
  validation.filter(([q,,label])=>label === level && /[а-яё]/i.test(q) === ru).slice(0,4)
    .map(([text])=>({request:batteryProbe(text), gold:levels.indexOf(level)}))));

type Row = {sample:typeof batteryCases[number]; answers:ClassifierResult['answers']};
export function batteryReport(rows:Row[]) {
  const stats = new Map<string,{exact:number; near:number; error:number; misses:number; falseAlarms:number}>();
  const experts = rows.filter(r=>r.sample.gold === 4).length;
  for (const {sample,answers} of rows) {
    const scores = batteryScores(answers,String(sample.request.state.public_hint));
    for (const [name,value] of Object.entries(scores)) {
      const s = stats.get(name) ?? {exact:0,near:0,error:0,misses:0,falseAlarms:0};
      const level = Math.round(value);
      s.exact += Number(level === sample.gold);
      s.near += Number(Math.abs(level-sample.gold)<=1);
      s.error += Math.abs(value-sample.gold);
      s.misses += Number(level<4 && sample.gold===4);
      s.falseAlarms += Number(level===4 && sample.gold<4);
      stats.set(name,s);
    }
  }
  return [...stats].map(([name,s])=>`${name}: ${s.exact}/${rows.length} exact, within one ${s.near}, MAE ${(s.error/rows.length).toFixed(2)}, expert FN ${s.misses}/${experts} FP ${s.falseAlarms}`);
}

// Compare short Russian criteria against the original ordinal question on the same hints.
export const quantileCases = [development,validation].flatMap((set,i)=>set.map(([public_hint,,level])=>({
  split:i===0?'development':'validation', gold:levels.indexOf(level),
  request:{state:{public_hint},questions:{
    ordinal:batteryProbe(public_hint).questions.ordinal,
    ru:{type:'choice' as const,instructions:'Насколько сложна задача?',criteria:{
      trivial:'Узнать факт',easy:'Простая правка или команда',medium:'Обычная реализация или анализ',
      hard:'Сложная диагностика или несколько компонентов',expert:'Критичные данные, безопасность или конкуренция',
    }},
  }},
})));
export type QuantileRow = {sample:typeof quantileCases[number];answers:ClassifierResult['answers']};
export function quantileReport(rows:QuantileRow[]) {
  const lines:string[]=[];
  for(const split of ['development','validation']) {
    const group=rows.filter(r=>r.sample.split===split);
    if(!group.length) continue;
    for(const key of ['ordinal','ru']) for(const q of [0.3,0.4,0.5,0.6,0.7,0.75,0.8,0.9,0.95]) {
      let exact=0,under=0,over=0,miss=0,fp=0;
      for(const {sample:{gold},answers} of group) {
        const level=ordinalQuantile(answers[key],q);
        exact+=Number(level===gold); under+=Number(level<gold); over+=Number(level>gold);
        miss+=Number(gold===4 && level<4); fp+=Number(gold<4 && level===4);
      }
      lines.push(`${split} ${key} q${q}: ${exact}/${group.length} exact, under ${under}, over ${over}, expert FN ${miss} FP ${fp}`);
    }
  }
  return lines;
}
