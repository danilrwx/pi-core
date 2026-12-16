import { hasSample } from './classifier-stats.ts';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { isJevModel, isJevProvider } from '../../flow/jev.ts';
import { join } from 'node:path';
import { getAgentDir } from '@earendil-works/pi-coding-agent';

export const features = ['output','memory','background','sessions','skills','orchestrator'] as const;
export type Feature = typeof features[number];
export type Mode = 'auto' | 'off' | 'shadow' | 'on';
interface FeatureOptions { mode: Mode; order?: string[]; threshold?: number; timeoutMs?: number }
export interface ClassifierConfig {
  features?: Partial<Record<Feature, Mode | FeatureOptions>>;
  order: string[];
  privateFallback?: string[];
  memory?: boolean;
  outputFilter?: 'off' | 'shadow' | 'on';
  threshold?: number;
  timeoutMs?: number;
}
export const defaultOrder = ['openrouter', 'flant'];
export const configPath = () => join(getAgentDir(), 'classifier.json');

export function validTarget(value: string) {
  const [provider, ...path] = value.split('/');
  return isJevProvider(provider) && (!path.length || isJevModel(path.join('/')));
}

function validate(value: unknown): ClassifierConfig {
  const c = value as ClassifierConfig;
  if (!c || !Array.isArray(c.order) || !c.order.length || c.order.length > 16 ||
      c.order.some(item => typeof item !== 'string' || item.length > 512 || !/^[\w.-]+(?:\/[^\s,\/]+)*$/u.test(item)) ||
      Object.keys(c).some(k => !['order','privateFallback','memory','outputFilter','threshold','timeoutMs','features'].includes(k)) ||
      (c.privateFallback !== undefined && (!Array.isArray(c.privateFallback) || c.privateFallback.length > 16 ||
        c.privateFallback.some(p => typeof p !== 'string' || !/^[\w.-]+$/.test(p)))) ||
      (c.outputFilter !== undefined && !['off','shadow','on'].includes(c.outputFilter)) ||
      (c.memory !== undefined && typeof c.memory !== 'boolean') ||
      (c.threshold !== undefined && (!Number.isFinite(c.threshold) || c.threshold < 0 || c.threshold > 1)) ||
      (c.timeoutMs !== undefined && (!Number.isSafeInteger(c.timeoutMs) || c.timeoutMs < 250 || c.timeoutMs > 60000))) {
    throw new Error('Invalid classifier configuration');
  }
  // Only ignore the retired trailing fallback. Never upgrade a local-first profile to paid calls.
  if (c.order.length > 1 && c.order.at(-1) === 'local') c.order = c.order.slice(0,-1);
  if (!c.order.every(validTarget)) throw new Error('Expected Jev provider or model');
  if (c.features !== undefined) {
    if (!c.features || typeof c.features !== 'object' || Array.isArray(c.features)) throw new Error('Invalid classifier features');
    for (const [name, value] of Object.entries(c.features)) {
      const opts = typeof value === 'string' ? {mode:value} : value;
      if (!features.includes(name as Feature) || !opts || !['auto','off','shadow','on'].includes(opts.mode) ||
          Object.keys(opts).some(k => !['mode','order','threshold','timeoutMs'].includes(k))) throw new Error('Invalid classifier feature');
      const {mode, ...overrides} = opts;
      const checked = validate({order:c.order, ...overrides});
      if (typeof value === 'object' && value.order) value.order = checked.order;
    }
  }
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
  const sensitive = name === 'sessions' || name === 'skills' || name === 'memory';
  const pinned = pinnedModel(config);
  const allowed = options?.order ?? config?.privateFallback ?? [];
  const consent = (id: string) => allowed.includes(id) || allowed.includes(id.split('/')[0]);
  let order = config?.order ?? [];
  if (pinned) {
    // Feature settings may restrict disclosure, never switch a pinned model.
    if (sensitive && !consent(pinned)) order = [];
  } else if (options?.order) order = options.order;
  else if (sensitive && !(name === 'memory' && entry === undefined && config?.memory === true)) {
    order = order.filter(consent);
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
  return JSON.stringify([configPath(),featureConfig(name,config)]);
}

// Snapshot before dispatch: the successful warm-up must not affect its own event.
export function preview(name: Feature, mode: Mode) {
  return mode === 'shadow' || (mode === 'auto' && !hasSample(name, policyKey(name)));
}
