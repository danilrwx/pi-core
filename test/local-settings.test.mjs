import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { jiti } from './host.mjs';

const { outputEnabled, setOutputEnabled } = await jiti.import('../extensions/output/settings.ts');

test('filtering honors legacy opt-outs until an explicit change and never rewrites the old profile', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-local-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  t.mock.property(process, 'env', {...process.env, PI_CODING_AGENT_DIR:dir});
  const legacy = join(dir, 'classifier.json'), current = join(dir, 'pi-core.json');
  assert.equal(outputEnabled(), true);
  for (const profile of [{outputFilter:'off'}, {features:{output:'shadow'}}, {features:{output:{mode:'off'}}}]) {
    await writeFile(legacy, JSON.stringify(profile));
    assert.equal(outputEnabled(), false);
  }
  const before = await readFile(legacy, 'utf8');
  await writeFile(current, '{"other":42}');
  assert.equal(outputEnabled(), false);
  setOutputEnabled(true);
  assert.equal(outputEnabled(), true);
  setOutputEnabled(false);
  assert.equal(outputEnabled(), false);
  assert.deepEqual(JSON.parse(await readFile(current, 'utf8')), {other:42, output:false});
  assert.equal(await readFile(legacy, 'utf8'), before);
  if (process.platform !== 'win32') assert.equal((await stat(current)).mode & 0o777, 0o600);
  await writeFile(current, '{');
  assert.equal(outputEnabled(), false);
  assert.throws(() => setOutputEnabled(true));
  assert.equal(await readFile(current, 'utf8'), '{');
});
