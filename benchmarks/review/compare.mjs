import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { exportSession, sumKnown } from './session.mjs';

const activity = ['agents','distinctAgents','reused','repeatedReads','repeatedCommands','repeatedErrors','stalled'];
const fields = ['calls', 'tokens', 'input', 'output', 'cacheRead', 'cacheWrite', 'seconds', 'billedUsd', 'estimatedUsd'];
const key = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(s);
const unique = xs => Array.isArray(xs) && new Set(xs).size === xs.length;
const ratio = (a,b) => b && a != null ? a / b : null;

function metric(value, field) {
  if (value == null) return null;
  if (!Number.isFinite(value) || value < 0 || (!['seconds','wallSeconds','billedUsd','estimatedUsd'].includes(field) && !Number.isSafeInteger(value))) {
    throw new Error(`Invalid ${field}`);
  }
  return value;
}

function usage(group, child = false) {
  if (group != null && (typeof group !== 'object' || Array.isArray(group))) throw new Error('Invalid usage group');
  const names = child ? [...activity, ...fields] : fields;
  return Object.fromEntries(names.map(name => [name, metric(group?.[name], name)]));
}

function score(truth, run) {
  if (!unique(run.reviewedFiles) || !run.reviewedFiles.every(f => truth.files.includes(f))) {
    throw new Error(`Invalid reviewedFiles for ${truth.id}`);
  }
  if (!Array.isArray(run.findings)) throw new Error('Missing findings');
  const hits = new Set();
  let fp = 0, duplicates = 0;
  for (const {claim, match} of run.findings) {
    if (typeof claim !== 'string' || !claim.trim()) throw new Error('Expected non-empty finding');
    if (match === null) fp++;
    else if (!truth.issues.some(i => i.id === match)) throw new Error(`Missing or unknown finding match for ${truth.id}`);
    else if (hits.has(match)) duplicates++;
    else hits.add(match);
  }
  return {
    fixture:truth.id, tp:hits.size, fp, duplicates,
    success:hits.size === truth.issues.length && fp === 0 && run.reviewedFiles.length === truth.files.length,
    missed:truth.issues.filter(i => !hits.has(i.id)).map(i => i.id),
    recall:ratio(hits.size, truth.issues.length),
    agentReview:run.agentReview == null ? null : Object.fromEntries(
      ['reviewed','unreviewed','observations','omitted'].map(k => [k,metric(run.agentReview[k], k)])),
    reviewed:run.reviewedFiles.length, files:truth.files.length,
    fileCoverage:ratio(run.reviewedFiles.length, truth.files.length),
    wallSeconds:metric(run.wallSeconds, 'wallSeconds'),
    parent:usage(run.parent), child:usage(run.child, true),
  };
}

function summarize(rows) {
  if (!rows.length) return null;
  const sum = fn => sumKnown(rows.map(fn));
  const totals = side => Object.fromEntries(Object.keys(rows[0][side]).map(field =>
    [field, sum(r => r[side][field])]));
  const tp = sum(r => r.tp), fp = sum(r => r.fp), missed = sum(r => r.missed.length);
  const parent = totals('parent'), child = totals('child');
  const combined = field => sumKnown([parent[field], child[field]]);
  const successes = sum(r => Number(r.success));
  const cacheRatio = side => ratio(side.cacheRead, sumKnown([side.input, side.cacheRead, side.cacheWrite]));
  parent.cacheRatio = cacheRatio(parent);
  child.cacheRatio = cacheRatio(child);
  return {
    runs:rows.length, tp, fp, missed, duplicates:sum(r => r.duplicates),
    successes, successRate:successes / rows.length,
    billedUsdPerSuccess:ratio(combined('billedUsd'), successes),
    estimatedUsdPerSuccess:ratio(combined('estimatedUsd'), successes),
    cacheRead:combined('cacheRead'), cacheWrite:combined('cacheWrite'),
    cacheRatio:cacheRatio({input:combined('input'),cacheRead:combined('cacheRead'),cacheWrite:combined('cacheWrite')}),
    recall:ratio(tp, tp + missed), precision:ratio(tp, tp + fp),
    fileCoverage:ratio(sum(r => r.reviewed), sum(r => r.files)),
    wallSeconds:sum(r => r.wallSeconds), parent, child,
    tokens:combined('tokens'), billedUsd:combined('billedUsd'), estimatedUsd:combined('estimatedUsd'),
  };
}

// Other variants may be incomplete. Compare E and F on their own intersection.
function reuseComparison(ids, variants) {
  const fresh = variants.get('E'), reuse = variants.get('F');
  const common = ids.filter(id => fresh?.has(id) && reuse?.has(id));
  if (!common.length) return null;
  const e = summarize(common.map(id => fresh.get(id)));
  const f = summarize(common.map(id => reuse.get(id)));
  const delta = (a,b,fields) => Object.fromEntries(fields.map(k => [k,
    a[k] == null || b[k] == null ? null : b[k] - a[k]]));
  return {common, fresh:e, reuse:f, reuseMinusFresh:{
    ...delta(e,f,['successes','recall','fp','fileCoverage','tokens','wallSeconds','cacheRead','cacheWrite',
      'cacheRatio','billedUsd','estimatedUsd','billedUsdPerSuccess','estimatedUsdPerSuccess']),
    child:delta(e.child,f.child,activity),
  }};
}

export function compare(fixtures, runs) {
  if (!Array.isArray(fixtures) || !fixtures.length || !unique(fixtures.map(f => f.id))) throw new Error('Expected distinct fixtures');
  for (const f of fixtures) {
    if (!key(f.id) || !unique(f.files) || !f.files.length || !f.files.every(x => typeof x === 'string' && x.trim()) ||
        !Array.isArray(f.issues) || !unique(f.issues.map(i => i.id)) || !f.issues.every(i => key(i.id))) {
      throw new Error('Invalid fixture files or issue IDs');
    }
  }
  if (!runs.length) throw new Error('Supply at least one saved run');
  const byVariant = new Map();
  for (const run of runs) {
    const truth = fixtures.find(f => f.id === run.fixture);
    if (!truth || !key(run.variant)) throw new Error('Unknown fixture or invalid variant');
    const rows = byVariant.get(run.variant) ?? new Map();
    if (rows.has(run.fixture)) throw new Error('Duplicate fixture and variant');
    rows.set(run.fixture, score(truth, run));
    byVariant.set(run.variant, rows);
  }
  const ids = fixtures.map(f => f.id);
  const common = ids.filter(id => [...byVariant.values()].every(rows => rows.has(id)));
  return {fixtures:ids, common, reuseVsFresh:reuseComparison(ids, byVariant), variants:Object.fromEntries([...byVariant].map(([name, rows]) => {
    const perFixture = ids.filter(id => rows.has(id)).map(id => rows.get(id));
    return [name, {
      missing:ids.filter(id => !rows.has(id)), runCoverage:rows.size / ids.length,
      perFixture, available:summarize(perFixture), paired:summarize(common.map(id => rows.get(id))),
    }];
  }))};
}

function main([command, ...args]) {
  if (command === 'export' && args.length === 3 && key(args[0]) && key(args[1])) {
    return exportSession(readFileSync(args[2], 'utf8'), args[0], args[1]);
  }
  if (command === 'compare' && args.length >= 2) {
    const [fixtures, ...runs] = args.map(path => JSON.parse(readFileSync(path, 'utf8')));
    return compare(fixtures, runs);
  }
  throw new Error('Use export FIXTURE VARIANT SESSION.jsonl or compare TRUTH.json RUN.json [RUN.json ...]');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(main(process.argv.slice(2)), null, 2)); }
  catch (error) {
    console.error(error instanceof SyntaxError ? 'Malformed JSON report' : error.message);
    process.exitCode = 1;
  }
}
