import type { ClassifierContext, ClassifierResult } from '@earendil-works/pi-ai';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { classifiers, probeClassifier, type Target } from '../lib/classifier.ts';
import { training } from './distill-training.ts';
import { holdout } from './distill-holdout.ts';
import { fit, metrics, predict, signals, type Example } from './student.ts';

export function relevanceRequest({query,passages}: Example, index: number): ClassifierContext {
  const memory = index%2 === 0;
  const candidates = memory
    ? passages.map((description,i) => ({id:`project/note${i}`,description,type:"project",tags:[]}))
    : passages.map((snippet,i) => ({id:`c${i}`,snippet}));
  const questions = Object.fromEntries(candidates.map(({id},i) => [`c${i}`, {
    type:'bool' as const,
    instructions:memory ? `Does candidate ${i+1} (${id}) directly help answer the query?` : `Does ${id} directly help answer the query?`,
    criteria:memory ? {true:'Directly useful',false:'Not useful'} : {true:'Relevant evidence',false:'Unrelated or uncertain'},
  }]));
  return {state:{query,candidates},questions};
}

export function probabilities(result: ClassifierResult) {
  return Array.from({length:5},(_,i) => {
    const a = result.answers?.[`c${i}`];
    if (a?.type !== 'bool' || !Number.isFinite(a.probability) || a.probability < 0 || a.probability > 1)
      throw new Error('Missing probability');
    return a.probability;
  });
}

export async function distill(ctx: ExtensionContext, provider: string, timeout: number) {
  const local = classifiers(ctx,undefined,'local')[0];
  const teacher = provider && provider !== 'local' ? classifiers(ctx,undefined,provider)[0] : undefined;
  if (!local?.local || !teacher || teacher.local) return ctx.ui.notify('Choose an available teacher: /classifier benchmark distill PROVIDER','error');
  const requests = [...training,...holdout].map(relevanceRequest);
  if (requests.length > 440 || requests.some(r => Buffer.byteLength(JSON.stringify(r)) > 4096))
    return ctx.ui.notify('Synthetic request budget exceeded','error');
  if (!ctx.hasUI || !await ctx.ui.confirm('Train experimental relevance head?',
    `Send ${requests.length} synthetic requests to ${teacher.key} for training and evaluation? Provider charges may apply.`)) return;
  let attempts=0, tokens=0, usage=0, billed=0, charges=0;
  const lines: string[] = [];
  async function run(target: Target, start: number, end: number) {
    const answers: number[][] = [];
    const t = performance.now();
    for (const request of requests.slice(start,end)) {
      ctx.signal?.throwIfAborted();
      const deadline = AbortSignal.timeout(timeout);
      const signal = ctx.signal ? AbortSignal.any([ctx.signal,deadline]) : deadline;
      if (target === teacher) attempts++;
      const {result} = await probeClassifier(ctx,request,signal,target);
      if (target === teacher && result.usage) {
        tokens += result.usage.input;
        usage++;
        if (result.usage.cost?.totalFromProvider) { billed += result.usage.cost.total; charges++; }
      }
      answers.push(probabilities(result));
      if (target === teacher && attempts%100 === 0) ctx.ui.notify(`Teacher progress: ${attempts}/${requests.length}`,"info");
    }
    lines.push(`${target.key}: ${answers.length} queries, mean ${Math.round((performance.now()-t)/answers.length)}ms/query`);
    return answers;
  }
  try {
    const localTrain = await run(local,0,training.length);
    const labels = await run(teacher,0,training.length);
    const train = (lexical: boolean) => fit(training.flatMap((row,i) =>
      signals(row,localTrain[i],lexical).map((x,j) => ({x,y:labels[i][j]}))));
    const weights = train(false), lexical = train(true);
    lines.push(`Frozen weights: ${JSON.stringify({weights,lexical})}`);
    const localTest = await run(local,training.length,requests.length);
    const evaluate = (name:string, scores:number[][], threshold:number) => {
      for (const group of ['all','memory','sessions']) {
        const indices = holdout.map((_,i) => i).filter(i => group === 'all' || i%2 === (group === 'memory' ? 0 : 1));
        const expected = indices.flatMap(i => holdout[i].passages.map((_,j) => holdout[i].relevant.includes(j)));
        const actual = indices.flatMap(i => scores[i].map(p => p >= threshold));
        const {correct,tp,fp,fn,f1} = metrics(actual,expected);
        lines.push(`${name} ${group}: ${correct}/${actual.length} TP ${tp} FP ${fp} FN ${fn} F1 ${f1.toFixed(3)}`);
      }
    };
    evaluate('Reject all',localTest,2);
    evaluate('Local',localTest,0.8);
    for (const [name,w] of [['Lexical',lexical],['Student',weights]] as const) {
      const start = performance.now();
      const scores = holdout.map((row,i) => signals(row,localTest[i],w === lexical).map(x => predict(w,x)));
      lines.push(`${name} head ${((performance.now()-start)/holdout.length).toFixed(3)}ms/query`);
      evaluate(name,scores,0.5);
    }
    evaluate('Teacher',await run(teacher,training.length,requests.length),0.8);
  } catch {
    lines.push('Stopped on cancellation or incomplete inference. No retry.');
  }
  lines.push(`Teacher attempts ${attempts}; input tokens ${usage ? `${tokens} across ${usage}` : 'unavailable'}; billed ${charges ? `${billed} across ${charges}` : 'unavailable'}`);
  ctx.ui.notify('Distillation report\n'+lines.join('\n'),'info');
}
