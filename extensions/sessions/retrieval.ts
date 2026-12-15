import type { ClassifierAnswer, ClassifierContext } from '@earendil-works/pi-ai';

// Each index is private to one already approved branch. No session IDs, filenames,
// tool arguments or original message objects are part of the classifier request.
const blockSize = 1200;
const maxCandidates = 5;
const stop = new Set('the this that with what where which were how when for from did was why and are about что как где для это или'.split(' '));

function terms(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(w => w.length > 1 && !stop.has(w)));
}

// Drop sensitive lines BEFORE clipping. Only retain short words, not verbatim
// output, paths, URLs, addresses, opaque IDs, assignments or credential values.
function snippet(text: string, query: Set<string>) {
  const clean = text.replace(/-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/gi, ' ');
  const words: string[] = [];
  for (const line of clean.split('\n')) {
    if (/token|secret|password|passwd|authorization|cookie|credential|api[ _-]?key|private[ _-]?key|bearer|\b(?:sk-|gh[pousr]_|glpat-|AKIA)|\[Tool result\]|\[Assistant tool calls\]/i.test(line)) continue;
    for (const word of line.split(/\s+/)) {
      if (/^[\p{L}]{2,18}[,.!?;]?$/u.test(word)) words.push(word.replace(/[,.!?;]$/, ''));
    }
  }
  const focus = words.findIndex(word => query.has(word.toLowerCase()));
  const start = Math.max(0, focus - 5);
  return words.slice(start, start + 18).join(' ').slice(0, 120);
}

type Block = { text: string; preview: string; hits: string[] };

// A message is a natural boundary; long messages are split so an unrelated
// multi-page paste cannot crowd the adjacent decision out of the answer context.
function blocksFor(messages: string[], query: Set<string>): Block[] {
  const blocks: Block[] = [];
  for (const message of messages) {
    const sensitive = /-----BEGIN |\[Assistant tool calls\]|\[Tool result\]/i.test(message);
    for (let start = 0; start < message.length; start += blockSize) {
      const text = message.slice(start, start + blockSize);
      // Never send a clipped credential line or a fragment of a tool result.
      const from = start ? text.indexOf('\n') + 1 : 0;
      const to = start + blockSize < message.length ? text.lastIndexOf('\n') : text.length;
      const preview = sensitive || (start && !from) || to <= from ? '' : snippet(text.slice(from, to), query);
      const hits = [...terms(preview)].filter(term => query.has(term));
      blocks.push({ text, hits, preview });
    }
  }
  return blocks;
}

export function retrievalPlan(messages: string[], question: string) {
  if (messages.reduce((size, text) => size + text.length, 0) < 2400) return;
  const prompt = snippet(question, terms(question));
  const query = terms(prompt);
  if (!query.size) return;
  const blocks = blocksFor(messages, query);
  if (blocks.length <= 3) return;
  const frequency = new Map<string, number>();
  for (const { hits } of blocks) {
    for (const hit of hits) frequency.set(hit, (frequency.get(hit) ?? 0) + 1);
  }
  const ranked = blocks.map(({ hits, preview }, index) => ({
    index, preview,
    score: hits.reduce((sum, hit) => sum + Math.log(1 + blocks.length / frequency.get(hit)!), 0),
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
  function select(answers: Record<string, ClassifierAnswer>, threshold: number): string | undefined {
    const selected: { index: number; probability: number }[] = [];
    for (const [i, candidate] of ranked.entries()) {
      const answer = answers?.[`c${i}`];
      if (answer?.type !== 'bool' || !Number.isFinite(answer.probability) || answer.probability < 0 || answer.probability > 1) return;
      if (answer.probability >= threshold) selected.push({ index: candidate.index, probability: answer.probability });
    }
    if (!selected.length) return;
    selected.sort((a, b) => b.probability - a.probability);
    const keep = new Set<number>();
    for (const { index } of selected.slice(0, 2)) {
      for (const n of [index - 1, index, index + 1]) if (blocks[n]) keep.add(n);
    }
    if (keep.size === blocks.length) return;
    return [...keep].sort((a, b) => a - b).map(i => `[Block ${i + 1}] ${blocks[i].text}`).join('\n\n');
  }
  return { request, select };
}
