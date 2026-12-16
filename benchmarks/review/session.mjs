// Offline adapter for a fresh, single-review Pi JSONL session. Never import Pi,
// recreate a session or replay a tool call. Only the final review is exported.
const categories = ['input', 'output', 'cacheRead', 'cacheWrite'];
const amount = n => Number.isFinite(n) && n >= 0;
const tokens = n => Number.isSafeInteger(n) && n >= 0;

export function sumKnown(values) {
  return values.length && values.every(amount) ? values.reduce((a,b) => a + b, 0) : null;
}

function account(turns, seconds) {
  const sum = fn => sumKnown(turns.map(fn));
  return {
    calls: turns.length,
    tokens: sum(({usage}) => {
      if (tokens(usage?.totalTokens) && usage.totalTokens > 0) return usage.totalTokens;
      if (!categories.every(k => tokens(usage?.[k]))) return null;
      // An all-zero usage stub provides no evidence that inference was free.
      return sumKnown(categories.map(k => usage[k])) || null;
    }),
    seconds,
    billedUsd: sum(({usage, note}) => !note?.subscription && usage?.cost?.totalFromProvider === true
      ? usage.cost.total : null),
    estimatedUsd: sum(({usage, note}) => {
      if (note) return !note.subscription && note.price > 0 ? note.price : null;
      // Reject missing prices for any consumed category. Never treat a billed
      // total as a catalog quote, or add cache subsets to the token total.
      if (!categories.every(k => tokens(usage?.[k]) && (!usage[k] || usage.cost?.[k] > 0))) return null;
      return sumKnown(categories.map(k => usage[k] ? usage.cost[k] : 0)) || null;
    }),
  };
}

function parse(text) {
  try { return JSON.parse(text); }
  catch { throw new Error('Invalid JSON in session, child metadata or final review'); }
}

export function exportSession(text, fixture, variant) {
  const [header, ...entries] = text.trim().split(/\r?\n/).filter(s => s.trim()).map(parse);
  if (header?.type !== 'session') throw new Error('Expected Pi session header');
  let previous = null;
  const ids = new Set();
  for (const entry of entries) {
    if (!entry.id || ids.has(entry.id) || entry.parentId !== previous) {
      throw new Error('Use a fresh linear session, without forks or duplicate entries');
    }
    ids.add(entry.id);
    previous = entry.id;
  }
  const messages = entries.filter(e => e.type === 'message');
  const users = messages.filter(e => e.message.role === 'user');
  const parents = messages.filter(e => e.message.role === 'assistant');
  const last = parents.at(-1);
  if (users.length !== 1 || messages[0] !== users[0] || !last || messages.at(-1) !== last || last.message.stopReason !== 'stop') {
    throw new Error('Expected one review prompt and a completed final answer');
  }
  const answer = parse(last.message.content.filter(c => c.type === 'text').map(c => c.text).join('\n'));
  if (!Array.isArray(answer?.findings) || !answer.findings.every(x => typeof x === 'string' && x.trim()) ||
      !Array.isArray(answer.reviewedFiles) || !answer.reviewedFiles.every(x => typeof x === 'string')) {
    throw new Error('Final JSON must contain findings and reviewedFiles arrays of strings');
  }
  const children = [];
  const stages = new Map();
  for (const entry of entries) {
    if (entry.type !== 'usage' || entry.kind !== 'pi-core:agent:v1') continue;
    const note = parse(entry.note);
    if (typeof note?.id !== 'string' || !note.id) throw new Error('Missing child stage id');
    children.push({usage:entry.usage, note});
    // One note per assistant turn, but duration belongs to the whole stage.
    if (stages.has(note.id) && stages.get(note.id) !== note.seconds) throw new Error('Conflicting stage times');
    stages.set(note.id, note.seconds);
  }
  const tools = messages.filter(e => e.message.role === 'toolResult' && ['delegate', 'orchestrate'].includes(e.message.toolName));
  const delegated = children.length || tools.length || parents.some(e => e.message.content.some(c =>
    c.type === 'toolCall' && ['delegate','orchestrate'].includes(c.name)));
  // The last delegate result can include the same observations as an earlier
  // attempt. Keep counters for auditing, not additional parent findings.
  const review = tools.at(-1)?.message.details?.review;
  const agentReview = review && {
    reviewed:review.reviewedCount ?? review.reviewed?.length,
    unreviewed:review.unreviewedCount ?? review.unreviewed?.length,
    observations:review.observations?.length,
    omitted:review.omittedObservations,
  };
  if (variant === 'solo' && delegated) throw new Error('Solo session contains delegation');
  const elapsed = Date.parse(last.timestamp) - Date.parse(users[0].timestamp);
  const parentMs = sumKnown(parents.map(e => e.message.durationMs));
  return {
    fixture, variant,
    agentReview:agentReview && Object.values(agentReview).every(tokens) ? agentReview : null,
    reviewedFiles:answer.reviewedFiles,
    // Do not trust model-supplied labels. Scoring requires manual adjudication.
    findings:answer.findings.map(claim => ({claim})),
    wallSeconds:amount(elapsed) ? elapsed / 1000 : null,
    parent:account(parents.map(e => e.message), parentMs === null ? null : parentMs / 1000),
    child:children.length ? { ...account(children, sumKnown([...stages.values()])), agents:stages.size }
      : variant === 'solo' ? {agents:0, calls:0, tokens:0, seconds:0, billedUsd:0, estimatedUsd:0} : null,
  };
}
