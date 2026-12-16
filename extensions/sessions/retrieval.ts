import type { ClassifierAnswer, ClassifierContext } from '@earendil-works/pi-ai';

// Each index is private to one already approved branch. No session IDs, filenames,
// tool arguments or original message objects are part of the classifier request.
const blockSize = 1200;
const maxCandidates = 5;
const stop = new Set(`
  the this that these those with what where which were how when for from did was why and are about
  is am an as at be been by do does has have had in into it its of on or our to we you your me my
  can could would should who please tell show remind again latest us there here then
  что как где для это или мы на по из от за при об во до со к у их он она они нас вы мне его ее
  кто чем чего когда зачем почему какой какая какие какое какую каков был было были есть про
  напомни подскажи покажи пожалуйста итоге поводу этом этот эту наш
`.trim().split(/\s+/));

// Conservative Russian noun endings: keep at least four letters. Do not apply
// to code identifiers or Latin words. ё and е commonly alternate in chat.
function term(word: string) {
  const lower = word.toLowerCase().replaceAll('ё', 'е');
  if (stop.has(lower)) return '';
  if (!/^[а-я]+$/.test(lower)) return lower;
  const stem = lower.replace(/(?:иями|ями|ами|иях|иям|ием|ией|ия|ий|ие|ию|ии|ов|ев|ей|ом|ем|ам|ям|ах|ях|ой|ою|ую|а|я|ы|и|у|ю|е|о|ь)$/, '');
  return stem.length >= 4 ? stem : lower;
}

type Word = { key: string; display: string };

// Match standalone code identifiers locally. Their spelling must not cross the
// classifier boundary, even when the query consists solely of an identifier.
function wordsFor(text: string): Word[] {
  const clean = text.replace(/-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/gi, ' ');
  const words: Word[] = [];
  for (const line of clean.split('\n')) {
    if (/token|secret|password|passwd|authorization|cookie|credential|api[ _-]?key|private[ _-]?key|bearer|\b(?:sk-|gh[pousr]_|glpat-|AKIA)|\[Tool result\]|\[Assistant tool calls\]/i.test(line)) continue;
    for (const raw of line.split(/\s+/)) {
      const word = raw.replace(/[,.!?;]$/, '');
      const id = word.replace(/^`([^`]+)`$/, '$1');
      if (/^[A-Za-z][A-Za-z0-9_]{1,63}$/.test(id) && /_|[a-z][A-Z]|\d/.test(id)) {
        words.push({key: '#' + id, display: 'identifier'});
      } else if (/^[\p{L}]{2,18}$/u.test(word)) {
        words.push({key: term(word), display: word});
      }
    }
  }
  return words;
}

// Keep complete words within both existing classifier limits.
function windowAt(words: Word[], focus: number) {
  const start = Math.max(0, focus - 5);
  let length = 0;
  let end = start;
  while (end < words.length && end < start + 18) {
    length += words[end].display.length + (end === start ? 0 : 1);
    if (length > 120) break;
    end++;
  }
  return words.slice(start, end);
}

type Block = { text: string; preview: string; hits: string[]; pairs: number };

function blocksFor(messages: string[], query: Set<string>, phrases: Set<string>): Block[] {
  const blocks: Block[] = [];
  for (const message of messages) {
    const sensitive = /-----BEGIN |\[Assistant tool calls\]|\[Tool result\]/i.test(message);
    for (let start = 0; start < message.length; start += blockSize) {
      const text = message.slice(start, start + blockSize);
      // Never send a clipped credential line or a fragment of a tool result.
      const from = start ? text.indexOf('\n') + 1 : 0;
      const to = start + blockSize < message.length ? text.lastIndexOf('\n') : text.length;
      const words = sensitive || (start && !from) || to <= from ? [] : wordsFor(text.slice(from, to));
      // Focus on the most specific match, not a generic word near the start.
      let focus = -1, best = 0;
      for (const [i, {key}] of words.entries()) {
        if (!query.has(key)) continue;
        const strength = key.startsWith('#') ? 3 : phrases.has(key + ' ' + words[i + 1]?.key) ? 2 : 1;
        if (strength > best) { focus = i; best = strength; }
      }
      const window = focus < 0 ? [] : windowAt(words, focus);
      const hits = new Set<string>(), pairs = new Set<string>();
      for (const [i, {key}] of window.entries()) {
        if (query.has(key)) hits.add(key);
        const pair = key + ' ' + window[i + 1]?.key;
        if (phrases.has(pair)) pairs.add(pair);
      }
      // Only a matching identifier gets the same placeholder as the question.
      const preview = window.map(w => w.key.startsWith('#') && !query.has(w.key) ? 'other' : w.display).join(' ');
      blocks.push({ text, hits: [...hits], pairs: pairs.size, preview });
    }
  }
  return blocks;
}

export function retrievalPlan(messages: string[], question: string) {
  if (messages.reduce((size, text) => size + text.length, 0) < 2400) return;
  const words = wordsFor(question);
  const id = words.findIndex(w => w.key.startsWith('#'));
  const window = windowAt(words, id >= 0 ? id : words.findIndex(w => w.key));
  const prompt = window.map(w => w.display).join(' ');
  const query = new Set(window.map(w => w.key).filter(Boolean));
  if (!query.size) return;
  const phrases = new Set<string>();
  for (const [i, {key}] of window.entries()) {
    if (key && window[i + 1]?.key) phrases.add(key + ' ' + window[i + 1].key);
  }
  const blocks = blocksFor(messages, query, phrases);
  if (blocks.length <= 3) return;
  const frequency = new Map<string, number>();
  for (const { hits } of blocks) {
    for (const hit of hits) frequency.set(hit, (frequency.get(hit) ?? 0) + 1);
  }
  // Count each term and ordered pair once. Ubiquitous words contribute near
  // zero, unlike log(1 + N/df), which gives even universal words log(2).
  const ranked = blocks.map(({ hits, pairs, preview }, index) => ({
    index, preview,
    score: hits.reduce((sum, hit) => {
      const weight = Math.log((blocks.length + 1) / (frequency.get(hit)! + 0.5));
      return sum + weight * (hit.startsWith('#') ? 3 : 1);
    }, pairs * 3),
  })).filter(item => item.score && item.preview)
    .sort((a, b) => b.score - a.score || b.index - a.index).slice(0, maxCandidates);
  if (!ranked.length) return;
  const candidates = ranked.map(({ preview }, i) => ({ id: `c${i}`, snippet: preview }));
  const request: ClassifierContext = {
    state: { query: prompt, candidates },
    questions: Object.fromEntries(candidates.map(({ id }) => [id, {
      type: 'bool', instructions: `Does ${id} directly help answer the query?`,
      criteria: { true: 'Relevant evidence', false: 'Unrelated or uncertain' },
    }])),
  };
  function select(answers: Record<string, ClassifierAnswer>, threshold: number, managedLocal = false): string | undefined {
    const selected: { index: number; probability: number }[] = [];
    for (const [i, candidate] of ranked.entries()) {
      const answer = answers?.[`c${i}`];
      if (answer?.type !== 'bool' || !Number.isFinite(answer.probability) || answer.probability < 0 || answer.probability > 1) return;
      if (answer.probability >= threshold) selected.push({ index: candidate.index, probability: answer.probability });
    }
    if (!selected.length) return;
    selected.sort((a, b) => b.probability - a.probability);
    // A confident classifier can still discard the exact local match. Preserve
    // one extra block at most, and only when excerpts were already approved.
    const keep = new Set<number>();
    const best = ranked[0];
    if (managedLocal && !/\b(?:unsettled|tentative|superseded|obsolete|undecided)\b|устарел|не решено|предварительн/iu.test(best.preview)) {
      keep.add(best.index);
    }
    for (const { index } of selected.slice(0, 2)) {
      for (const n of [index - 1, index, index + 1]) if (blocks[n]) keep.add(n);
    }
    if (keep.size === blocks.length) return;
    return [...keep].sort((a, b) => a - b).map(i => `[Block ${i + 1}] ${blocks[i].text}`).join('\n\n');
  }
  return { request, select };
}
