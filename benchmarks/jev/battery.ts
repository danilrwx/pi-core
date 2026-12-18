import type { ClassifierContext, ClassifierResult } from '@earendil-works/pi-ai';
import { levels, taskProfile } from './task-profile.ts';

const steps = {
  lookup: 'Find a fact or run a known command without interpreting the results',
  relay: 'Explain or summarize facts already available',
  specified: 'Apply an exact edit such as a typo, rename or value change',
  implement: 'Write code for known requirements but work out the implementation',
  diagnose: 'Determine why unexpected behavior occurs',
  design: 'Choose an architecture or resolve design tradeoffs',
  review: 'Assess correctness of an existing solution or patch',
  unstated: 'The request does not identify any concrete work',
};
const rubric = [
  'Direct lookup or short factual answer', 'Routine single step or exact edit',
  'Standard implementation or analysis', 'Complex investigation or coordinated changes across components',
  'Expert judgment about security, concurrency, migration or irreversible data loss',
];
const binary = (instructions:string, yes:string, no:string) => ({
  type:'bool' as const, instructions, criteria:{true:yes,false:no},
});

export function batteryQuestions() {
  return {
    step: {type:'choice' as const, instructions:'What work is requested in public_hint?', criteria:{...steps}},
    difficulty: {type:'score' as const, instructions:'How hard is the task?', criteria:[
      'Mechanical, no judgment needed','Routine engineering','Needs careful design','Hard even for an expert',
    ]},
    reasoning: {type:'score' as const, instructions:'How much reasoning does the task need?',
      criteria:['Almost none','Some','A lot','Deep multi-step reasoning']},
    costly: binary('Would a wrong step be expensive?', 'Data loss, outage, security breach or costly rollback', 'A local, easily reversed mistake'),
    specified: binary('Is the solution fully specified?', 'Exact action already decided', 'The solution requires judgment'),
    diagnose: binary('Is diagnosis required?', 'Find an unknown cause', 'No cause to discover'),
    design: binary('Is a design decision required?', 'Choose between approaches', 'No architectural choice'),
    parallel: binary('Can distinct assignments proceed independently?', 'Multiple independent workstreams', 'Single task or dependent steps'),
  } satisfies ClassifierContext['questions'];
}

export function ordinalQuestion() {
  return {type:'choice' as const, instructions:'Which level of engineering difficulty fits the task?',
    criteria:Object.fromEntries(levels.map((key,i)=>[key,rubric[i]]))};
}

// The Pi score codec does not expose a probability vector. Use a separate ordinal
// choice distribution for the experimental mean and quantile, not score.confidence.
export function batteryProbe(public_hint:string): ClassifierContext {
  return {state:{public_hint},questions:{...batteryQuestions(),
    ordinal:ordinalQuestion(),
    rated:{type:'score', instructions:'Rate the engineering difficulty of the task.', criteria:[...rubric]},
  }};
}

type Answers = ClassifierResult['answers'];
const unit = (p:number) => Number.isFinite(p) && p >= 0 && p <= 1;
function distribution(a:Answers[string], keys:readonly string[]) {
  if (a?.type !== 'choice' || !keys.includes(a.choice) || !unit(a.confidence) || !a.probabilities ||
      Object.keys(a.probabilities).length !== keys.length) throw Error('Invalid battery choice');
  const values = keys.map(k=>a.probabilities[k]);
  const total = values.reduce((x,y)=>x+y,0);
  if (!values.every(unit) || Math.abs(total-1)>0.01 || a.probabilities[a.choice] < Math.max(...values)) throw Error('Invalid probability mass');
  return values.map(p=>p/total);
}
function score(a:Answers[string], max:number) {
  if (a?.type !== 'score' || !unit(a.confidence) || !Number.isFinite(a.score) || !unit(a.score/max)) throw Error('Invalid battery score');
  return a.score;
}
const ranks = {lookup:0,relay:0,specified:1,implement:2,diagnose:3,design:3,review:3,unstated:2};

// A four-step model rating and a reasoning rating are separate signals. The
// five-level proxy is used for paired evaluation; no averaging across questions.
export function readBattery(answers:Answers, hint:string) {
  const step = answers.step;
  if (step?.type !== 'choice') throw Error('Missing step');
  const keys = Object.keys(steps) as (keyof typeof steps)[];
  const mass = distribution(step, keys);
  const kind = step.choice as keyof typeof steps;
  const flag = (key:string) => {
    const a = answers[key];
    if (a?.type !== 'bool' || !unit(a.probability)) throw Error('Invalid battery flag');
    return a.probability;
  };
  const costly = flag('costly'), specified = flag('specified'), diagnose = flag('diagnose');
  const design = flag('design'), parallel = flag('parallel');
  const difficulty = score(answers.difficulty,3), reasoning = score(answers.reasoning,3);
  const thinking = reasoning >= 2.4 ? 'high' : reasoning >= 1.1 ? 'medium' : 'low';
  const expensive = costly >= 0.6 && !['lookup','relay','unstated'].includes(kind);
  const distill = Math.min(4,ranks[kind]+Number(expensive));
  const profile = taskProfile(hint);
  // Unknown step or weak evidence: fall back to the local profile, not a cheap default.
  const trusted = kind !== 'unstated' && mass[keys.indexOf(kind)] >= 0.6;
  let hybrid = trusted ? distill : levels.indexOf(profile.level);
  if (design >= 0.8 || diagnose >= 0.8) hybrid = Math.max(3,hybrid);
  if (specified >= 0.8 && kind === 'specified' && !expensive && design < 0.2 && diagnose < 0.2) hybrid = 1;
  if (profile.level === 'expert' || (costly >= 0.8 && hybrid >= 3)) hybrid = 4;
  return {kind, difficulty, reasoning, thinking, costly, specified, diagnose, design, parallel,
    distill, hybrid, trusted, confidence:step.confidence};
}

export function ordinalQuantile(answer:Answers[string], q:number) {
  if (!unit(q) || !q) throw Error('Invalid quantile');
  const mass = distribution(answer,levels);
  let cumulative=0;
  return mass.findIndex((p,i)=>(cumulative+=p)>=q || i===mass.length-1);
}

export function batteryScores(answers:Answers, hint:string) {
  const b = readBattery(answers,hint);
  const mass = distribution(answers.ordinal,levels);
  const mean = mass.reduce((sum,p,i)=>sum+p*i,0);
  const quantile = ordinalQuantile(answers.ordinal,0.75);
  return {mu:b.difficulty*4/3, distill:b.distill, expected:mean, quantile, hybrid:b.hybrid,
    score:score(answers.rated,4), rules:levels.indexOf(taskProfile(hint).level)};
}
