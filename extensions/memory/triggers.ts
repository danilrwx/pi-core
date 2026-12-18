// Automatic rule recall matches the condition, never the stored lesson. Keep
// manual full-text search independent so a user can still find the lesson.
const ignore = new Set(('the a an with from when during after before for and but only that this how why what to on in of by if is are ' +
  'fix add make find using use while it its ' +
  'при для когда после перед если или как почему что это только без из под над на по во от до за ' +
  'исправь добавь найди проверь сделай').split(' '));
function tokens(text:string) {
  return new Set(text.toLowerCase().replace(/ё/g,'е').match(/[\p{L}\p{N}]+/gu) ?? []);
}
function terms(words:Set<string>) {
  return [...words].filter(t => t.length >= 2 && !ignore.has(t));
}
const before = ['before','перед','до'];
const after = ['after','после'];
const has = (words:Set<string>, options:string[]) => options.some(word => words.has(word));

// Automatic recall uses whole words. Manual /memory search remains substring-based.
export function rankNotes<T extends {text:string;description:string;tags:string[];updatedAt:string;trigger?:string}>(notes:T[], query:string) {
  const keys = terms(tokens(query)).filter(k => !['project','проект','проекта','проекте'].includes(k));
  return notes.flatMap(note => {
    if (note.trigger) return [];
    const title = tokens([note.description, ...note.tags].join(' '));
    const body = tokens(note.text);
    const hits = keys.filter(k => title.has(k) || body.has(k)).length;
    const head = keys.filter(k => title.has(k)).length;
    return hits ? [{note,hits,head}] : [];
  }).sort((a,b) => b.hits-a.hits || b.head-a.head || b.note.updatedAt.localeCompare(a.note.updatedAt));
}

// Phase words are normally stop words, but matter when bypassing semantic review.
export function clearCondition(trigger:string, query:string) {
  const condition = tokens(trigger);
  const keys = terms(condition);
  const sentences = query.split(/[.!?;\n]+/).map(tokens).filter(words => keys.some(k => words.has(k)));
  if (sentences.length !== 1 || !keys.every(k => sentences[0].has(k))) return false;
  const words = sentences[0];
  const negatives = ['no','not','never','without','не','без','никогда'];
  return !has(condition,negatives) && !has(words,negatives) &&
    [before,after].every(phase => !has(condition,phase) || has(words,phase)) &&
    !(has(words,before) && has(words,after));
}

export function rankRules<T extends {trigger?:string;updatedAt:string}>(notes:T[], query:string) {
  const words = tokens(query);
  const roots = new Set(terms(words).filter(t => t.length >= 5).map(t => t.slice(0,5)));
  return notes.flatMap(note => {
    if (!note.trigger) return [];
    const condition = tokens(note.trigger);
    if ((has(condition,before) && has(words,after) && !has(words,before)) ||
        (has(condition,after) && has(words,before) && !has(words,after))) return [];
    const keys = terms(condition);
    if (!keys.length) return [];
    // Count each shared stem once, even if a word appears in several forms.
    const hits = new Set(keys.filter(t => words.has(t) || (t.length >= 5 && roots.has(t.slice(0,5))))
      .map(t => t.slice(0,5))).size;
    const exact = keys.every(t => words.has(t));
    if (!exact && hits < 2) return [];
    const strong = exact || hits >= 3;
    return [{note,hits,exact,coverage:hits/keys.length,strong}];
  }).sort((a,b) => Number(b.strong)-Number(a.strong) || b.hits-a.hits || b.coverage-a.coverage ||
    b.note.updatedAt.localeCompare(a.note.updatedAt));
}
