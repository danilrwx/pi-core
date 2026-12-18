// Output and usage run in separate extension loaders. Share counters only, never text or paths.
export type Category = 'Read' | 'Sift' | 'Bash source' | 'Bash log' | 'CodeMode' | 'Search' | 'Git status' | 'Build' | 'Tests' | 'Repeats/progress';
type Totals = { count:number; bytes:number };
const key = Symbol.for('pi-core.local-savings.v1');
const sessions = ((globalThis as typeof globalThis & {[key]?:Map<string,Map<Category,Totals>>})[key] ??= new Map());

export function recordSavings(session:string | undefined, category:Category, bytes:number) {
  if (!session || bytes <= 0) return;
  let rows = sessions.get(session);
  if (!rows) {
    if (sessions.size >= 64) sessions.delete(sessions.keys().next().value!);
    sessions.set(session, rows = new Map());
  }
  const row = rows.get(category) ?? {count:0, bytes:0};
  row.count++;
  row.bytes += bytes;
  rows.set(category,row);
}

export function localSavings(session:string) {
  return Array.from(sessions.get(session) ?? [], ([category,row]) => ({category,...row}))
    .sort((a,b) => b.bytes - a.bytes);
}
