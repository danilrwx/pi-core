import { hasSample } from './classifier-stats.ts';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { getAgentDir } from '@earendil-works/pi-coding-agent';

export interface LocalOptions {
  model: string;
  threads: number;
  context: number;
  idleTimeout: number;
}

export function localOptions(overrides?: Partial<LocalOptions>): LocalOptions {
  const defaults = {
    model: 'Julia-1-Q8_0', threads: Math.max(1, Math.min(4, availableParallelism() - 1)),
    context: 1024, idleTimeout: 60,
  };
  const result = {...defaults, ...overrides};
  const valid = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
  if (overrides === null || Array.isArray(overrides) || (overrides !== undefined && typeof overrides !== 'object') ||
      Object.keys(result).some(k => !Object.hasOwn(defaults, k)) ||
      typeof result.model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(result.model) ||
      !valid(result.threads, 1, 128) || !valid(result.context, 256, 32768) || !valid(result.idleTimeout, 1, 86400)) {
    throw new Error('Invalid local classifier options');
  }
  return result;
}

export const features = ['output','memory','background','sessions','skills','orchestrator'] as const;
export type Feature = typeof features[number];
export type Mode = 'auto' | 'off' | 'shadow' | 'on';
interface FeatureOptions { mode: Mode; order?: string[]; threshold?: number; timeoutMs?: number }
export interface ClassifierConfig {
  features?: Partial<Record<Feature, Mode | FeatureOptions>>;
  local?: Partial<LocalOptions>;
  order: string[];
  privateFallback?: string[];
  memory?: boolean;
  outputFilter?: 'off' | 'shadow' | 'on';
  threshold?: number;
  timeoutMs?: number;
}
export const defaultOrder = ['openrouter', 'flant', 'local'];
export const configPath = () => join(getAgentDir(), 'classifier.json');

function validate(value: unknown): ClassifierConfig {
  const c = value as ClassifierConfig;
  if (!c || !Array.isArray(c.order) || !c.order.length || c.order.length > 16 ||
      c.order.some(item => typeof item !== 'string' || item.length > 512 || !/^[\w.-]+(?:\/[^\s,\/]+)*$/u.test(item)) ||
      Object.keys(c).some(k => !['order','privateFallback','memory','outputFilter','threshold','timeoutMs','local','features'].includes(k)) ||
      (c.privateFallback !== undefined && (!Array.isArray(c.privateFallback) || c.privateFallback.length > 16 ||
        c.privateFallback.some(p => typeof p !== 'string' || !/^[\w.-]+$/.test(p)))) ||
      (c.outputFilter !== undefined && !['off','shadow','on'].includes(c.outputFilter)) ||
      (c.memory !== undefined && typeof c.memory !== 'boolean') ||
      (c.threshold !== undefined && (!Number.isFinite(c.threshold) || c.threshold < 0 || c.threshold > 1)) ||
      (c.timeoutMs !== undefined && (!Number.isSafeInteger(c.timeoutMs) || c.timeoutMs < 250 || c.timeoutMs > 60000))) {
    throw new Error('Invalid classifier configuration');
  }
  if (c.features !== undefined) {
    if (!c.features || typeof c.features !== 'object' || Array.isArray(c.features)) throw new Error('Invalid classifier features');
    for (const [name, value] of Object.entries(c.features)) {
      const opts = typeof value === 'string' ? {mode:value} : value;
      if (!features.includes(name as Feature) || !opts || !['auto','off','shadow','on'].includes(opts.mode) ||
          Object.keys(opts).some(k => !['mode','order','threshold','timeoutMs'].includes(k))) throw new Error('Invalid classifier feature');
      const {mode, ...overrides} = opts;
      validate({order:c.order, ...overrides});
    }
  }
  localOptions(c.local);
  return c;
}

// Invalid explicit configuration must never silently enable a cloud route.
export function classifierConfig(): ClassifierConfig | undefined {
  try { return validate(JSON.parse(readFileSync(configPath(), 'utf8'))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {order: [...defaultOrder]};
    return undefined;
  }
}

export async function saveClassifier(config: ClassifierConfig) {
  validate(config);
  const path = configPath(), temp = `${path}.${randomUUID()}.tmp`;
  await mkdir(getAgentDir(), {recursive:true, mode:0o700});
  try {
    await writeFile(temp, JSON.stringify(config, null, 2) + '\n', {mode:0o600, flag:'wx'});
    await rename(temp, path);
  } finally { await unlink(temp).catch(() => {}); }
}

// A single exact ID pins the same registered model for all live features.
// Bare provider names and ordered lists retain legacy routing semantics.
export function pinnedModel(config: ClassifierConfig | undefined) {
  const id = config?.order[0];
  return config?.order.length === 1 && id?.includes('/') ? id : undefined;
}

export function featureConfig(name: Feature, config = classifierConfig()): Required<FeatureOptions> {
  const entry = config?.features?.[name];
  const options = typeof entry === 'string' ? {mode:entry} : entry;
  const legacy = name === 'output' ? config?.outputFilter : name === 'memory' && config?.memory !== undefined ? (config.memory ? 'on' : 'off') : undefined;
  // A global provider change alone must not export memory or session excerpts.
  const privateOrder = ['local', ...(config?.order ?? []).filter(item => item !== 'local' && config?.privateFallback?.includes(item))];
  const localOnly = name === 'sessions' || name === 'skills' || (name === 'memory' && (entry !== undefined || config?.memory !== true));
  let order = !config ? [] : options?.order ?? (localOnly ? privateOrder : config.order);
  const pinned = pinnedModel(config);
  if (pinned) {
    const [provider, ...parts] = pinned.split('/');
    const allowed = options?.order ?? config?.privateFallback ?? [];
    const sensitive = name === 'sessions' || name === 'skills' || name === 'memory';
    // Bare provider consent only covers its Jev route, not every model in a registry.
    const jev = provider !== 'local' && provider !== 'llama.cpp' && /(?:^|\/)~?jev(?:-|$)/i.test(parts.join('/'));
    order = !sensitive || allowed.includes(pinned) || (jev && allowed.includes(provider)) ? [pinned] : [];
  }
  return {
    mode: config && order.length ? options?.mode ?? legacy ?? 'auto' : 'off',
    order,
    threshold: options?.threshold ?? config?.threshold ?? 0.8,
    timeoutMs: options?.timeoutMs ?? config?.timeoutMs ?? 2500,
  };
}

export async function setFeatureMode(name: Feature, mode: Mode, order?: string[]) {
  const config = classifierConfig();
  if (!config) throw new Error('Invalid classifier.json');
  const old = config.features?.[name];
  const value = order ? {...(typeof old === 'object' ? old : {}), mode, order} :
    typeof old === 'object' ? {...old, mode} : mode;
  if (name === 'output') delete config.outputFilter;
  if (name === 'memory') delete config.memory;
  await saveClassifier({...config, features:{...config.features,[name]:value}});
}

export function policyKey(name: Feature) {
  const config = classifierConfig();
  return JSON.stringify([configPath(),featureConfig(name,config),config?.local]);
}

// Snapshot before dispatch: the successful warm-up must not affect its own event.
export function preview(name: Feature, mode: Mode) {
  return mode === 'shadow' || (mode === 'auto' && !hasSample(name, policyKey(name)));
}
