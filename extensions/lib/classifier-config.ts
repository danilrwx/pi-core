import { hasSample } from './classifier-stats.ts';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { isJevModel, isJevProvider } from './jev.ts';
import { join } from 'node:path';
import { getAgentDir } from '@earendil-works/pi-coding-agent';

export const features = ['output','memory'] as const;
export type LiveFeature = typeof features[number];
// Historical benchmark fixtures import Feature; only LiveFeature is configurable.
export type Feature = LiveFeature | 'background' | 'skills';
export const modes = ['local','auto','off','shadow','on'] as const;
export type Mode = typeof modes[number];
interface FeatureOptions { mode: Mode; order?: string[]; threshold?: number; timeoutMs?: number }
export interface ClassifierConfig {
  features?: Partial<Record<LiveFeature, Mode | FeatureOptions>>;
  order: string[];
  memory?: boolean;
  sift?: 'off' | 'shadow' | 'on';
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
  const c = value as ClassifierConfig & {privateFallback?: string[]};
  if (!c || !Array.isArray(c.order) || !c.order.length || c.order.length > 16 ||
      c.order.some(item => typeof item !== 'string' || item.length > 512 || !/^[\w.-]+(?:\/[^\s,\/]+)*$/u.test(item)) ||
      Object.keys(c).some(k => !['order','sift','privateFallback','memory','outputFilter','threshold','timeoutMs','features'].includes(k)) ||
      (c.privateFallback !== undefined && (!Array.isArray(c.privateFallback) || c.privateFallback.length > 16 ||
        c.privateFallback.some(p => typeof p !== 'string' || !/^[\w.-]+$/.test(p)))) ||
      (c.outputFilter !== undefined && !['off','shadow','on'].includes(c.outputFilter)) ||
      (c.sift !== undefined && !['off','shadow','on'].includes(c.sift)) ||
      (c.memory !== undefined && typeof c.memory !== 'boolean') ||
      (c.threshold !== undefined && (!Number.isFinite(c.threshold) || c.threshold < 0 || c.threshold > 1)) ||
      (c.timeoutMs !== undefined && (!Number.isSafeInteger(c.timeoutMs) || c.timeoutMs < 250 || c.timeoutMs > 60000))) {
    throw new Error('Invalid classifier configuration');
  }
  // Accept older profiles but omit their obsolete allowlist on the next save.
  delete c.privateFallback;
  // Only ignore the retired trailing fallback. Never upgrade a local-first profile to paid calls.
  if (c.order.length > 1 && c.order.at(-1) === 'local') c.order = c.order.slice(0,-1);
  if (!c.order.every(validTarget)) throw new Error('Expected Jev provider or model');
  if (c.features !== undefined) {
    if (!c.features || typeof c.features !== 'object' || Array.isArray(c.features)) throw new Error('Invalid classifier features');
    // Ignore retired features when reading older profiles.
    for (const retired of ['orchestrator','sessions','background','skills']) Reflect.deleteProperty(c.features, retired);
    for (const [name, value] of Object.entries(c.features)) {
      const opts = typeof value === 'string' ? {mode:value} : value;
      if (!features.includes(name as LiveFeature) || !opts || !modes.includes(opts.mode) ||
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

export function featureConfig(name: LiveFeature, config = classifierConfig()): Required<FeatureOptions> {
  if (!features.includes(name)) return {mode:'off', order:[], threshold:0.8, timeoutMs:2500};
  const entry = config?.features?.[name];
  const options = typeof entry === 'string' ? {mode:entry} : entry;
  const legacy = name === 'output' ? config?.outputFilter : name === 'memory' && config?.memory !== undefined ? (config.memory ? 'on' : 'off') : undefined;
  const order = config && pinnedModel(config) ? config.order : options?.order ?? config?.order ?? [];
  return {
    mode: config && order.length ? options?.mode ?? legacy ?? 'local' : 'off',
    order,
    threshold: options?.threshold ?? config?.threshold ?? 0.8,
    timeoutMs: options?.timeoutMs ?? config?.timeoutMs ?? 2500,
  };
}

export async function setFeatureMode(name: LiveFeature, mode: Mode, order?: string[]) {
  const config = classifierConfig();
  if (!config) throw new Error('Invalid classifier.json');
  const old = config.features?.[name];
  const value = order ? {...(typeof old === 'object' ? old : {}), mode, order} :
    typeof old === 'object' ? {...old, mode} : mode;
  if (name === 'output') delete config.outputFilter;
  if (name === 'memory') delete config.memory;
  await saveClassifier({...config, features:{...config.features,[name]:value}});
}

export function policyKey(name: LiveFeature) {
  const config = classifierConfig();
  return JSON.stringify([configPath(),featureConfig(name,config)]);
}

// Snapshot before dispatch: the successful warm-up must not affect its own event.
export function preview(name: LiveFeature, mode: Mode) {
  return mode === 'shadow' || (mode === 'auto' && !hasSample(name, policyKey(name)));
}
