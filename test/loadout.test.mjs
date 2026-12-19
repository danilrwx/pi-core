import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ai, sdk } from './host.mjs';

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const paths = manifest.pi.extensions.map(p => fileURLToPath(new URL('../' + p, import.meta.url)));
const expected = ['bash', 'edit', 'read', 'write'];
const unix = process.platform !== 'win32';

for (const [label, options, defaultTools, restricted, initial = expected, search, mode = 'print'] of [
  ['interactive Bash and discovery', {}, undefined, false, ['bash','tool_search'], unix ? 'background_job' : undefined, 'tui'],
  ['interactive explicit defaults', {}, [...expected], true, expected, undefined, 'tui'],
  ['four initial tools and lazy recovery', {}, undefined, false],
  ['CodeMode without background jobs', {}, ['+codemode'], false, [...expected, 'codemode']],
  ...(unix ? [
    ['settings enable background jobs', {}, ['+background_job'], false, [...expected, 'background_job']],
    ['CLI enables background jobs', {tools:['+background_job']}, undefined, false, [...expected, 'background_job']],
    ['search loads background jobs', {}, ['+codemode', '+tool_search'], false, [...expected, 'codemode', 'tool_search'], 'background_job'],
    ['search respects CLI exclusions', {excludeTools:['background_job']}, ['+tool_search'], false, [...expected, 'tool_search'], 'background_job'],
    ['CLI exclusion wins over settings', {excludeTools:['background_job']}, ['+background_job'], false],
    ['explicit job allowlist', {tools:['bash','background_job']}, undefined, true, ['bash','background_job']],
  ] : []),
  ['remove edit and write', {}, ['-edit', '-write'], false, ['bash','read']],
  ['allowlist excludes recovery', {tools:['bash']}, undefined, true, ['bash']],
  ['explicit exclusion blocks recovery', {excludeTools:['output_read']}, undefined, true],
  ['profile opts out of recovery', {}, ['-output_read'], true],
  ['unrelated modifiers permit recovery', {}, ['-grep'], false],
]) test('package: ' + label, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'pi-loadout-'));
  const env = process.env;
  process.env = {...env, PI_CODING_AGENT_DIR:cwd, PI_MEMORY_DIR:join(cwd, 'notes'), CLAUDE_CONFIG_DIR:join(cwd, 'claude'), PI_NOTIFY:'0'};
  t.after(async () => { process.env = env; await rm(cwd, {recursive:true, force:true}); });
  const modelRuntime = await sdk.ModelRuntime.create({credentials:new ai.InMemoryCredentialStore(), modelsPath:null, modelsStorePath:join(cwd,'catalog'), refreshOnCreate:false});
  const faux = ai.createFauxCore({});
  modelRuntime.registerProvider(faux.provider, {api:faux.api, apiKey:'fixture', baseUrl:'https://example.invalid', models:faux.models, streamSimple:faux.streamSimple});
  const settingsManager = sdk.SettingsManager.inMemory({defaultTools, cacheWarming:'off',retry:{enabled:false}});
  const resourceLoader = new sdk.DefaultResourceLoader({cwd, agentDir:cwd, settingsManager, noExtensions:true,
    noSkills:true, noThemes:true, noContextFiles:true, noPromptTemplates:true, additionalExtensionPaths:paths, extensionFactories:[sdk.createCodemodeExtension(), sdk.createToolSearchExtension()]});
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const exa = resourceLoader.getExtensions().runtime.mcpServers.get('exa');
  assert.equal(exa?.config.url, 'https://mcp.exa.ai/mcp?tools=web_search_exa');
  assert.equal(exa.config.exposure, 'deferred');
  const {session} = await sdk.createAgentSession({cwd, agentDir:cwd, settingsManager, resourceLoader, modelRuntime,
    model:faux.getModel(), sessionManager:sdk.SessionManager.inMemory(cwd), ...options});
  t.after(() => session.dispose());
  await session.bindExtensions({mode});
  assert.deepEqual(session.getActiveToolNames().sort(), [...initial].sort());
  const registered = session.getAllTools().map(tool => tool.name);
  for (const name of ['question', 'todo_write']) assert.ok(!registered.includes(name));
  for (const name of ['todos', 'tasks', 'checkpoints', 'rewind', 'jev', 'guards']) assert.ok(!session.extensionRunner.getCommand(name));
  if (unix) assert.ok(session.extensionRunner.getCommand('jobs'));
  if (!defaultTools && !options.tools && !options.excludeTools) {
    assert.equal(registered.includes('background_job'), unix);
    await session.reload();
    assert.deepEqual(session.getActiveToolNames().sort(), [...initial].sort());
  }
  if (search) {
    faux.setResponses([
      ai.fauxAssistantMessage(ai.fauxToolCall('tool_search', {query:search, limit:1})),
      ai.fauxAssistantMessage('Done'),
    ]);
    await session.prompt('Find the optional tool.');
    const loaded = options.excludeTools?.includes(search) ? [] : [search];
    const active = [...initial, ...loaded].sort();
    assert.deepEqual(session.getActiveToolNames().sort(), active);
    const result = session.agent.state.messages.find(m => m.role === 'toolResult');
    assert.deepEqual(result.details.loaded, loaded);
    await session.reload();
    assert.deepEqual(session.getActiveToolNames().sort(), active);
    return;
  }
  if (!unix) return;
  const registry = session.extensionRunner.createContext().modelRegistry;
  const classify = t.mock.method(registry, 'classify', async () => { throw Error('Unexpected classification request'); });
  faux.setResponses([
    ai.fauxAssistantMessage(ai.fauxToolCall('bash', {command:"printf 'repeated build line\\n%.0s' {1..100}"})),
    () => {
      const text = session.agent.state.messages.findLast(m => m.role === 'toolResult')?.content[0]?.text ?? '';
      const id = text.match(/output_read: ([\w-]+)/)?.[1];
      return !restricted && id ? ai.fauxAssistantMessage(ai.fauxToolCall('output_read', {id,start:45,limit:1})) : ai.fauxAssistantMessage('Done');
    },
    ai.fauxAssistantMessage('Done'),
  ]);
  await session.prompt('Check the build output.');
  assert.equal(classify.mock.callCount(), 0);
  const results = session.agent.state.messages.filter(m => m.role === 'toolResult');
  assert.match(results[0].content[0].text, /98 identical lines omitted/);
  assert.equal(session.getActiveToolNames().includes('output_read'), !restricted);
  if (restricted) assert.doesNotMatch(results[0].content[0].text, /output_read/);
  else assert.match(results[1]?.content[0]?.text ?? '', /45: repeated build line/);
  if (!defaultTools && !restricted) {
    await session.prompt('/usage');
    const usage = session.sessionManager.getBranch().findLast(e => e.customType === 'usage');
    assert.match(usage?.content ?? '', /Repeats\/progress ×1: \d+ B/);
  }
});
