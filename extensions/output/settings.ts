import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getAgentDir } from '@earendil-works/pi-coding-agent';

function read(name: string) {
  try {
    const value = JSON.parse(readFileSync(join(getAgentDir(), name), 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${name}`);
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function outputEnabled(): boolean {
  try {
    const settings = read('pi-core.json');
    if (settings && 'output' in settings) return settings.output === true;
    // Never apply reductions for a legacy opt-out or preview-only profile.
    const legacy = read('classifier.json');
    if (!legacy) return true;
    const entry = legacy.features?.output ?? legacy.outputFilter ?? 'local';
    return ['local', 'auto', 'on'].includes(typeof entry === 'string' ? entry : entry.mode);
  } catch { return false; }
}

export function setOutputEnabled(output: boolean) {
  const dir = getAgentDir(), path = join(dir, 'pi-core.json');
  const settings = { ...read('pi-core.json'), output };
  mkdirSync(dir, { recursive:true, mode:0o700 });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', {mode:0o600, flag:'wx'});
    renameSync(tmp, path);
  } finally { rmSync(tmp, {force:true}); }
}
