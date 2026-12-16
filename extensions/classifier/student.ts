// Experimental relevance head. No provider, file or session access.
export type Example = {query: string; passages: string[]};
const stop = new Set('the this that have with from which where what how why when for are does who should can our and какой какая какие какое как кто что где когда для или это сколько чем какой каком при нужно чтобы после'.split(' '));
function words(s: string) {
  return [...new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => w.length > 1 && !stop.has(w)))];
}

export function signals(row: Example, local: number[], lexical = false) {
  const query = words(row.query);
  const passages = row.passages.map(words);
  const matches = passages.map(p => query.filter(w => p.includes(w)));
  const coverage = matches.map(m => m.length / Math.max(1,query.length));
  const numeric = /how (many|long|often|much)|number|amount|сколько|количеств|размер|лимит/iu.test(row.query);
  return passages.map((p,i) => {
    const shared = matches[i].length;
    const fuzzy = query.filter(w => p.some(t => w === t || (w.length >= 4 && t.startsWith(w.slice(0,4))))).length;
    const other = (values: number[]) => Math.max(0,...values.filter((_,j) => j !== i));
    const hasNumber = /\d|\b(one|two|three|four|five|ten)\b|один|две|три|пять/iu.test(row.passages[i]);
    const features = [1,coverage[i],coverage[i]-other(coverage),shared/Math.max(1,p.length),
      fuzzy/Math.max(1,query.length), Number(shared > 0), Number(fuzzy === query.length),
      Math.min(1,shared/4),Number(numeric && hasNumber),Number(numeric && !hasNumber)];
    if (!lexical) features.push(local[i],local[i]-other(local),local[i]*coverage[i],Number(local[i] >= 0.8));
    return features;
  });
}

export function predict(weights: number[], x: number[]) {
  return 1/(1+Math.exp(-weights.reduce((sum,w,i) => sum+w*x[i],0)));
}

// Soft teacher probabilities, L2 regularization, fixed training schedule.
export function fit(rows: {x:number[]; y:number}[]) {
  if (!rows.length || rows.some(({x,y}) => !Number.isFinite(y) || y < 0 || y > 1 ||
    x.length !== rows[0].x.length || !x.every(Number.isFinite))) throw new Error('Invalid training data');
  const weights: number[] = Array(rows[0].x.length).fill(0);
  for (let step=0; step<600; step++) {
    const grad = weights.map(() => 0);
    for (const {x,y} of rows) {
      const error = predict(weights,x)-y;
      for (let j=0; j<x.length; j++) grad[j] += x[j]*error;
    }
    for (let j=0; j<weights.length; j++) weights[j] -= grad[j]/rows.length + (j ? 0.001*weights[j] : 0);
  }
  return weights;
}

export function metrics(actual: boolean[], expected: boolean[]) {
  if (actual.length !== expected.length) throw new Error('Unpaired evaluation');
  let tp=0, fp=0, fn=0;
  actual.forEach((value,i) => {
    if (value && expected[i]) tp++;
    else if (value) fp++;
    else if (expected[i]) fn++;
  });
  return {correct:actual.length-fp-fn, tp, fp, fn, f1:2*tp/Math.max(1,2*tp+fp+fn)};
}
