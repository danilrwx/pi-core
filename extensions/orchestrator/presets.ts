import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getAgentDir, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { parsePresets, type CustomPresets } from '../../flow/ladder.ts';

const path = () => join(getAgentDir(), 'flow-presets.json');
function read() {
  try { return readFileSync(path(), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '{}';
    throw error;
  }
}
function decode(text: string) {
  try { return parsePresets(JSON.parse(text)); }
  catch { throw new Error(`Invalid ${path()}. Use 1–5 provider/model strings or {model, from} steps starting at 0 and increasing up to 3.`); }
}
// This key is outside the saved preset namespace. Only the live session can
// authorize its destination; a persisted run is not a source of permission.
export type Selection = { name: string; model?: string };
export function customPresets(selection?: Selection) {
  const presets = decode(read());
  if (selection?.model) presets[selection.name] = parsePresets({single:[selection.model]}).single;
  return presets;
}

function save(original: string, value: object) {
  const text = JSON.stringify(value, null, 2) + '\n';
  decode(text);
  mkdirSync(getAgentDir(), {recursive:true, mode:0o700});
  const tmp = `${path()}.${randomUUID()}`;
  writeFileSync(tmp, text, {flag:'wx', mode:0o600});
  try {
    if (read() !== original) throw new Error('Presets changed during editing. Reopen /agents.');
    renameSync(tmp, path());
  } catch (error) { unlinkSync(tmp); throw error; }
}

const create = '+ Create preset';
const edit = 'Edit preset…';
const remove = 'Delete preset…';
const target = (m: {provider:string; id:string}) => `${m.provider}/${m.id}`;
function preview(steps: CustomPresets[string]) {
  return steps.map(m => `${steps.length > 1 ? m.from+'+  ' : ''}${target(m)}${m.billing ? ' (subscription)' : ''}`).join('\n');
}

function availableModels({modelRegistry}: ExtensionContext) {
  return modelRegistry.getAvailable().filter(m => !['openai','openai-codex'].includes(m.provider) || modelRegistry.isUsingOAuth(m));
}

function modelPicker(ctx: ExtensionContext) {
  const {ui} = ctx;
  const available = availableModels(ctx);
  const providers = [...new Set(available.map(m=>m.provider))].sort();
  if (!providers.length) throw new Error('No available models. Sign in to a provider first.');
  return async (label: string, previous?: string) => {
    const keep = previous && available.some(m => target(m) === previous) ? 'Keep '+previous : undefined;
    const provider = await ui.select(label+' · provider', keep ? [keep,...providers] : providers);
    if (!provider) return;
    if (provider === keep) return previous;
    const ids = available.filter(m=>m.provider===provider).map(m=>m.id).sort();
    const filter = ids.length > 40 ? await ui.input(provider+' · filter by model ID (empty for all)') : '';
    if (filter === undefined) return;
    const matches = ids.filter(id=>id.toLowerCase().includes(filter.toLowerCase().trim()));
    if (!matches.length) throw new Error('No matching model. Nothing saved.');
    const id = await ui.select(`${label} · ${provider}`, matches);
    if (id && matches.includes(id)) return provider+'/'+id;
  };
}

export async function chooseModel(ctx: ExtensionContext, requested = ''): Promise<Selection | undefined> {
  if (!ctx.hasUI) throw new Error('Select a model in interactive mode.');
  if (requested && !availableModels(ctx).some(m => target(m) === requested)) throw new Error('Unavailable model. Use /agents model to choose one.');
  const model = requested || await modelPicker(ctx)('Agent model');
  if (!model) return;
  const [step] = parsePresets({single:[model]}).single;
  const billing = step.billing ? 'Uses your subscription.' : 'Calls may incur charges.';
  if (await ctx.ui.confirm('Use '+model+' for this session?', 'This provider will receive delegated task data. '+billing)) {
    return {name:'@session', model};
  }
}

export async function choosePreset(ctx: ExtensionContext, args: string, builtins: string[], active: string) {
  const {ui} = ctx;
  const original = read(), custom = decode(original), names = Object.keys(custom);
  const options = [...builtins, ...names];
  const actions = new Map([['new',create],['edit',edit],['delete',remove]]);
  const action = actions.get(args.trim()) || args.trim() || await ui.select(`Presets · ${active}`, options);
  if (!action) return;
  if (builtins.includes(action) || names.includes(action)) {
    if (builtins.includes(action) && names.includes(action)) throw new Error('Rename conflicting preset: '+action);
    if (names.includes(action)) ui.notify(preview(custom[action]), 'info');
    return action;
  }
  if (![create,edit,remove].includes(action)) throw new Error('Unknown preset');
  if (action !== create && !names.length) throw new Error('No custom presets. Use /agents new first.');
  const name = action === create ? (await ui.input('New preset name (lowercase, digits, _ or -)'))?.trim() : await ui.select(action, names);
  if (!name) return;
  if (action === create && (!/^[a-z][a-z0-9_-]{0,47}$/.test(name) || ['mode','usage','settings','status','model'].includes(name) || actions.has(name) || options.includes(name))) throw new Error('Invalid or already used preset name');
  const raw = JSON.parse(original);
  if (action === remove) {
    if (!await ui.confirm(`Delete ${name}?`, preview(custom[name]))) return;
    delete raw[name];
    save(original, raw);
    ui.notify(`Deleted ${name}`, 'info');
    return name === active ? 'gpt' : undefined;
  }
  const old = custom[name] ?? [];
  const pick = modelPicker(ctx);
  const size = await ui.select('Models · simplest to strongest', ['1','2','3','4','5']);
  if (!size) return;
  const models: string[] = [];
  for (let i=0; i<Number(size); i++) {
    const model = await pick(`Step ${i+1}/${size}`, old[i] && target(old[i]));
    if (!model) return;
    models.push(model);
  }
  const mode = models.length === 1 ? 'Automatic' : await ui.select('Difficulty · 0 lookup, 1 analysis, 1.5 review, 3 high risk', ['Automatic','Custom thresholds']);
  if (!mode) return;
  const steps = parsePresets({[name]:models})[name];
  if (mode === 'Custom thresholds') {
    for (let i=1; i<steps.length; i++) {
      const min = steps[i-1].from;
      const value = await ui.input(`${models[i]} · start above ${min}, up to 3 (inclusive)`, String(old[i]?.from ?? steps[i].from));
      if (value === undefined) return;
      const from = Number(value.trim().replace(',','.'));
      if (!Number.isFinite(from) || from <= min || from > 3 || (from === 3 && i < steps.length-1)) throw new Error('Thresholds must increase, up to 3. Nothing saved.');
      steps[i].from = from;
    }
  }
  if (!await ui.confirm(`Save and use ${name}?`, preview(steps)+'\nSelected providers receive task data and may charge for calls.')) return;
  raw[name] = mode === 'Automatic' ? models : steps.map(m=>({model:target(m), from:m.from}));
  save(original, raw);
  return name;
}
