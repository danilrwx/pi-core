interface Price { input: number; output: number; cache_read: number }
type Model = { id: string; billing?: 'subscription'; usd_per_million: Price | null };
interface Ladder { preset: string; provider?: string; models: (Model & {provider?:string; from?:number})[]; custom?: boolean }
type Step = Model & { provider: string; from: number };
export type CustomPresets = Record<string, Step[]>;

// Only the user profile can declare a cross-provider route. Provider catalogs
// cannot add per-step providers or override subscription billing.
export function parsePresets(value: unknown): CustomPresets {
  const invalid = () => new Error('Invalid flow-presets.json: expected named ladders of 1–5 provider/model entries or {model, from} steps increasing from 0 to at most 3');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const result: CustomPresets = Object.create(null);
  for (const [name, entries] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_-]{0,47}$/.test(name) || ['gpt','current','model','new','edit','delete'].includes(name) || !Array.isArray(entries) || entries.length < 1 || entries.length > 5) throw invalid();
    const automatic = typeof entries[0] === 'string';
    let last = -1;
    result[name] = entries.map((entry,i) => {
      if (automatic ? typeof entry !== 'string' : !entry || typeof entry !== 'object' || Object.keys(entry).length !== 2) throw invalid();
      const target = automatic ? entry : entry.model;
      const from = automatic ? (i === 0 ? 0 : (i - 0.5) * 3 / (entries.length - 1)) : entry.from;
      if (typeof target !== 'string' || target.length > 512 || !/^[\w.-]+(?:\/[^\s/\p{Cc}]+)+$/u.test(target) ||
          !Number.isFinite(from) || from <= last || from > 3 || (!i && from !== 0)) throw invalid();
      last = from;
      const [provider, ...path] = target.split('/');
      const subscription = provider === 'openai' || provider === 'openai-codex';
      return {id:path.join('/'), provider, from, ...(subscription ? {billing:'subscription' as const} : {}), usd_per_million:null};
    });
  }
  return result;
}
export interface Catalog { provider: string; ladders: Record<string, Model[]> }
type Usage = Partial<Record<'uncached_input' | 'cached_input' | 'output' | 'cache_write', number | null>>;


export function ladderFor(plan: { model_preset?: string | null }, catalog?: Catalog, previous?: Ladder, custom?: CustomPresets): Ladder {
  const preset = plan.model_preset ?? process.env.FLOW_PRESET ?? previous?.preset ?? 'current';
  if (preset === 'current') return {preset, models:[{id:'', usd_per_million:null}]};
  if (preset === 'gpt') return {preset, models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra']
    .map(id => ({id, billing:'subscription', usd_per_million:null}))};
  if (custom && Object.hasOwn(custom, preset)) {
    if (catalog && Object.hasOwn(catalog.ladders, preset)) throw new Error('Custom preset conflicts with provider preset: '+preset);
    return {preset, custom:true, models:custom[preset]};
  }
  if (!catalog && previous?.preset === preset) return previous;
  if (!catalog || typeof preset !== 'string' || !Object.hasOwn(catalog.ladders, preset)) throw new Error('unknown model preset');
  const models = catalog.ladders[preset];
  if (!catalog.provider || !Array.isArray(models) || !models.length || models.some(m => {
    const p = m.usd_per_million;
    return typeof m.id !== 'string' || !m.id || m.billing !== undefined ||
      (p !== null && (!p || ![p.input,p.output,p.cache_read].every(n => Number.isFinite(n) && n >= 0)));
  })) throw new Error('invalid model preset');
  return {preset, provider:catalog.provider, models:models.map(({id,usd_per_million})=>({id,usd_per_million}))};
}

export function pickModel(ladder: Ladder, difficulty: number) {
  if (!Number.isFinite(difficulty)) throw new Error('invalid difficulty');
  const strength = Math.min(1, Math.max(0, difficulty / 3));
  const index = ladder.custom ? ladder.models.findLastIndex(m => m.from! <= Math.max(0,difficulty)) : Math.round(strength * (ladder.models.length - 1));
  if (index < 0) throw new Error('Invalid model thresholds');
  return {preset:ladder.preset, provider:ladder.provider, step:index + 1, steps:ladder.models.length, ...ladder.models[index]};
}

// The catalog has no cache-write price. Do not silently bill missing counts as zero.
export function estimateUsd(price: Price | null | undefined, usage: Usage): number | null {
  const {uncached_input, cached_input, output, cache_write} = usage;
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!price || cache_write !== 0 || !count(uncached_input) || !count(cached_input) || !count(output)) return null;
  return (uncached_input * price.input + cached_input * price.cache_read + output * price.output) / 1e6;
}
