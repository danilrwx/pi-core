// Offline benchmark only. No weights or thresholds are installed in the live classifier.
import { createHash } from 'node:crypto';
import { labels } from './property-labels.ts';

type Point = {p:number; y:number};
export function propertyLabels(split:keyof typeof labels, texts:string[], keys:string[]) {
  const {sha256,positive} = labels[split];
  if(createHash('sha256').update(JSON.stringify(texts)).digest('hex')!==sha256)
    throw Error('Property labels no longer match the fixtures');
  const columns = keys.map(key=>new Set<number>(positive[key as keyof typeof positive]));
  return texts.map((_,i)=>columns.map(indices=>Number(indices.has(i))));
}

// Pool adjacent violators, grouping equally scored examples before fitting.
function isotonic(sorted:Point[]) {
  const blocks:{lo:number;hi:number;sum:number;n:number}[]=[];
  for(const {p,y} of sorted) {
    const tail=blocks.at(-1);
    if(tail && tail.hi===p) { tail.n++; tail.sum+=y; }
    else blocks.push({lo:p,hi:p,n:1,sum:y});
  }
  const stack:typeof blocks=[];
  for(const b of blocks) {
    while(stack.length) {
      const a=stack.at(-1)!;
      if(a.sum/a.n<=b.sum/b.n) break;
      stack.pop(); b.lo=a.lo; b.sum+=a.sum; b.n+=a.n;
    }
    stack.push(b);
  }
  return (p:number)=>{
    const i=stack.findIndex(b=>p<=b.hi);
    if(i<0) return stack.at(-1)!.sum/stack.at(-1)!.n;
    const b=stack[i];
    if(!i || p>=b.lo) return b.sum/b.n;
    const a=stack[i-1];
    return a.sum/a.n+(b.sum/b.n-a.sum/a.n)*(p-a.hi)/(b.lo-a.hi);
  };
}

// Regularized Platt scaling of bounded log-odds. Do not reverse a weak ranking.
function platt(points:Point[]) {
  const logit=(p:number)=>Math.log((p+1e-5)/(1-p+1e-5));
  const sigmoid=(x:number)=>1/(1+Math.exp(-x));
  const data=points.map(({p,y})=>({x:logit(p),y}));
  let a=1,b=0;
  for(let step=0;step<800;step++) {
    let da=0,db=0;
    for(const {x,y} of data) {
      const error=sigmoid(a*x+b)-y;
      da+=error*x; db+=error;
    }
    a=Math.max(0,a-0.05*(da/data.length+0.01*a));
    b-=0.05*db/data.length;
  }
  return (p:number)=>sigmoid(a*logit(p)+b);
}

export function fitProperty(points:Point[]) {
  if(!points.length || points.some(({p,y})=>!(p>=0 && p<=1) || (y!==0 && y!==1))) throw Error('Invalid calibration data');
  const positives=points.reduce((sum,r)=>sum+r.y,0);
  const negatives=points.length-positives;
  if(!positives || !negatives) return undefined;
  const sorted=[...points].sort((a,b)=>a.p-b.p);
  let threshold=0.5,best=-1;
  for(const cut of new Set([0.5,...sorted.map(r=>r.p)])) {
    let tp=0,fp=0;
    for(const {p,y} of points) if(p>=cut) { tp+=y; fp+=1-y; }
    const score=tp/positives-fp/negatives;
    if(score>best || (score===best && Math.abs(cut-0.5)<Math.abs(threshold-0.5))) { best=score; threshold=cut; }
  }
  return {threshold,platt:platt(sorted),isotonic:isotonic(sorted)};
}

export function calibrationReport(train:number[][], gold:number[][], test:number[][], actual:number[][]) {
  const width=train[0]?.length;
  if(!width || !test.length || train.length!==gold.length || test.length!==actual.length ||
    [...train,...gold,...test,...actual].some(row=>row.length!==width)) throw Error('Unaligned calibration data');
  const fits=train[0].map((_,j)=>fitProperty(train.map((row,i)=>({p:row[j],y:gold[i][j]}))));
  const columns=fits.flatMap((f,j)=>f && actual.some(r=>r[j]===1) && actual.some(r=>r[j]===0) ? [j] : []);
  if(!columns.length) return 'No comparable properties';
  const summary=[`Calibratable properties: ${columns.length}/${width}`];
  for(const method of ['raw','threshold','platt','isotonic'] as const) {
    let balanced=0,brier=0;
    for(const j of columns) {
      const f=fits[j]!;
      let tp=0,fp=0,pos=0;
      for(const [i,row] of test.entries()) {
        const y=actual[i][j];
        const p=method==='raw' || method==='threshold' ? row[j] : f[method](row[j]);
        if(p>=(method==='threshold'?f.threshold:0.5)) { tp+=y; fp+=1-y; }
        pos+=y; brier+=(p-y)**2;
      }
      balanced+=(tp/pos+1-fp/(test.length-pos))/2;
    }
    summary.push(`${method}: balanced ${(balanced/columns.length).toFixed(3)}, Brier ${(brier/columns.length/test.length).toFixed(3)}`);
  }
  return summary.join('\n');
}
