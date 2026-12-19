import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ai, sdk } from './host.mjs';

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const paths = manifest.pi.extensions.map(p => fileURLToPath(new URL('../' + p, import.meta.url)));
const expected = ['bash', 'edit', 'question', 'read', 'todo_write', 'write'];
if (process.platform !== 'win32') expected.push('background_job');

for (const [label, options, defaultTools, restricted] of [
  ['seven initial Unix tools and lazy recovery', {}, undefined, false],
  ['allowlist excludes recovery', {tools:['bash']}, undefined, true],
  ['explicit exclusion blocks recovery', {excludeTools:['output_read']}, undefined, true],
  ['profile opts out of recovery', {}, ['-output_read'], true],
  ['unrelated modifiers permit recovery', {}, ['-grep'], false],
]) test('package: ' + label, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'pi-loadout-'));
  const env = process.env;
  process.env = {...env, PI_CODING_AGENT_DIR:cwd, PI_MEMORY_DIR:join(cwd, 'notes'), CLAUDE_CONFIG_DIR:join(cwd, 'claude'), PI_NOTIFY:'0'};
  t.after(async () => { process.env = env; await rm(cwd, {recursive:true, force:true}); });
  if (defaultTools || restricted) await writeFile(join(cwd, 'classifier.json'), JSON.stringify({order:['demo'],features:{output:'on', memory:'off', skills:'off'}}));
  const modelRuntime = await sdk.ModelRuntime.create({credentials:new ai.InMemoryCredentialStore(), modelsPath:null, modelsStorePath:join(cwd,'catalog'), refreshOnCreate:false});
  const faux = ai.createFauxCore({});
  modelRuntime.registerProvider(faux.provider, {api:faux.api, apiKey:'fixture', baseUrl:'https://example.invalid', models:faux.models, streamSimple:faux.streamSimple});
  const settingsManager = sdk.SettingsManager.inMemory({defaultTools, cacheWarming:'off',retry:{enabled:false}});
  const resourceLoader = new sdk.DefaultResourceLoader({cwd, agentDir:cwd, settingsManager, noExtensions:true,
    noSkills:true, noThemes:true, noContextFiles:true, noPromptTemplates:true, additionalExtensionPaths:paths});
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const exa = resourceLoader.getExtensions().runtime.mcpServers.get('exa');
  assert.equal(exa?.config.url, 'https://mcp.exa.ai/mcp?tools=web_search_exa');
  assert.equal(exa.config.exposure, 'deferred');
  const {session} = await sdk.createAgentSession({cwd, agentDir:cwd, settingsManager, resourceLoader, modelRuntime,
    model:faux.getModel(), sessionManager:sdk.SessionManager.inMemory(cwd), ...options});
  t.after(() => session.dispose());
  await session.bindExtensions({mode:'print'});
  assert.deepEqual(session.getActiveToolNames().sort(), options.tools ?? [...expected].sort());
  if (process.platform === 'win32') return;
  const registry = session.extensionRunner.createContext().modelRegistry;
  t.mock.method(registry, 'getModelsOfType', () => [{provider:'demo',id:'jev-test'}]);
  t.mock.method(registry, 'getProviderAuthStatus', () => ({configured:true}));
  const classify = t.mock.method(registry, 'classify', async () => { throw Error('Unexpected Jev request'); });
  faux.setResponses([
    ai.fauxAssistantMessage(ai.fauxToolCall('bash', {command:"printf 'repeated build line\\n%.0s' {1..100}"})),
    () => {
      const text = session.agent.state.messages.findLast(m => m.role === 'toolResult')?.content[0]?.text ?? '';
      const id = text.match(/\/output show ([\w-]+)/)?.[1];
      return !restricted && id ? ai.fauxAssistantMessage(ai.fauxToolCall('output_read', {id,start:45,limit:1})) : ai.fauxAssistantMessage('Done');
    },
    ai.fauxAssistantMessage('Done'),
  ]);
  await session.prompt('Check the build output.');
  assert.equal(classify.mock.callCount(), 0);
  const results = session.agent.state.messages.filter(m => m.role === 'toolResult');
  assert.match(results[0].content[0].text, /\/output show/);
  assert.equal(session.getActiveToolNames().includes('output_read'), !restricted);
  if (restricted) assert.doesNotMatch(results[0].content[0].text, /output_read/);
  else assert.match(results[1]?.content[0]?.text ?? '', /45: repeated build line/);
  if (!defaultTools && !restricted) {
    await session.prompt('/usage');
    const usage = session.sessionManager.getBranch().findLast(e => e.customType === 'usage');
    assert.match(usage?.content ?? '', /Repeats\/progress ×1: \d+ B/);
  }
});
