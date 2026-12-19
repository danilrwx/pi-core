// Output and usage run in separate extension loaders. Share counters only, never text or paths.
export type Category = 'Background jobs' | 'Read' | 'Repeated reads' | 'Bash batches' | 'Ops logs' | 'JSON spacing' | 'Tables' | 'Ranges' | 'Go JSON' | 'Bash source' | 'Bash log' | 'CodeMode' | 'Search' | 'Git status' | 'Build' | 'Tests' | 'Repeats/progress';
type Totals = { count:number; bytes:number };
const families = ['git diff','git log','git status','kubectl get','kubectl logs','kubectl describe','glab mr','glab ci','glab api','sed','go test','rg','cat'] as const;
type Family = typeof families[number] | 'other';
type Session = {saved:Map<Category,Totals>; unfiltered:Map<Family,Totals>};
const key = Symbol.for('pi-core.local-savings.v2');
const sessions = ((globalThis as typeof globalThis & {[key]?:Map<string,Session>})[key] ??= new Map());

function record(session:string | undefined, bucket:keyof Session, category:Category | Family, bytes:number) {
  if (!session || bytes <= 0) return;
  let entry = sessions.get(session);
  if (!entry) {
    if (sessions.size >= 64) sessions.delete(sessions.keys().next().value!);
    sessions.set(session, entry = {saved:new Map(),unfiltered:new Map()});
  }
  const rows:Map<string,Totals> = entry[bucket];
  const row = rows.get(category) ?? {count:0, bytes:0};
  row.count++;
  row.bytes += bytes;
  rows.set(category,row);
}

export function recordSavings(session:string | undefined, category:Category, bytes:number) {
  record(session,'saved',category,bytes);
}

export function recordUnfiltered(session:string | undefined, command:unknown, bytes:number) {
  if (typeof command !== 'string' || bytes < 4096) return;
  const family = families.find(name => command === name || command.startsWith(name+' ')) ?? 'other';
  record(session,'unfiltered',family,bytes);
}

export function unfiltered(session:string) {
  return Array.from(sessions.get(session)?.unfiltered ?? [], ([category,row]) => ({category,...row}))
    .sort((a,b) => b.bytes - a.bytes);
}

export function localSavings(session:string) {
  return Array.from(sessions.get(session)?.saved ?? [], ([category,row]) => ({category,...row}))
    .sort((a,b) => b.bytes - a.bytes);
}
