interface Price { input: number; output: number; cache_read: number }
type Model = { id: string; billing?: 'subscription'; usd_per_million: Price | null };
interface Ladder { preset: string; provider?: string; models: Model[] }
export interface Catalog { provider: string; ladders: Record<string, Model[]> }
type Usage = Partial<Record<'uncached_input' | 'cached_input' | 'output' | 'cache_write', number | null>>;


export function ladderFor(plan: { model_preset?: string | null }, catalog?: Catalog, previous?: Ladder): Ladder {
  const preset = plan.model_preset ?? process.env.FLOW_PRESET ?? previous?.preset ?? 'current';
  if (preset === 'current') return {preset, models:[{id:'', usd_per_million:null}]};
  if (preset === 'gpt') return {preset, models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra']
    .map(id => ({id, billing:'subscription', usd_per_million:null}))};
  if (!catalog && previous?.preset === preset) return previous;
  if (!catalog || typeof preset !== 'string' || !Object.hasOwn(catalog.ladders, preset)) throw new Error('unknown model preset');
  const models = catalog.ladders[preset];
  if (!catalog.provider || !Array.isArray(models) || !models.length || models.some(m => {
    const p = m.usd_per_million;
    return typeof m.id !== 'string' || !m.id || m.billing !== undefined ||
      (p !== null && (!p || ![p.input,p.output,p.cache_read].every(n => Number.isFinite(n) && n >= 0)));
  })) throw new Error('invalid model preset');
  return {preset, provider:catalog.provider, models};
}

export function pickModel(ladder: Ladder, difficulty: number) {
  if (!Number.isFinite(difficulty)) throw new Error('invalid difficulty');
  const strength = Math.min(1, Math.max(0, difficulty / 3));
  const index = Math.round(strength * (ladder.models.length - 1));
  return {preset:ladder.preset, provider:ladder.provider, step:index + 1, steps:ladder.models.length, ...ladder.models[index]};
}

// The catalog has no cache-write price. Do not silently bill missing counts as zero.
export function estimateUsd(price: Price | null | undefined, usage: Usage): number | null {
  const {uncached_input, cached_input, output, cache_write} = usage;
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!price || cache_write !== 0 || !count(uncached_input) || !count(cached_input) || !count(output)) return null;
  return (uncached_input * price.input + cached_input * price.cache_read + output * price.output) / 1e6;
}
