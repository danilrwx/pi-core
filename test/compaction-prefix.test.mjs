import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ai, sdk } from './host.mjs';

test('native compaction isolates summary requests and preserves the main system/tool prefix', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'pi-compact-prefix-'));
  const env = process.env;
  process.env = { HOME: cwd, PI_CODING_AGENT_DIR: cwd, PATH: env.PATH };
  t.after(async () => { process.env = env; await rm(cwd, { recursive: true, force: true }); });
  const modelRuntime = await sdk.ModelRuntime.create({ credentials: new ai.InMemoryCredentialStore(),
    modelsPath: null, modelsStorePath: join(cwd, 'catalog'), refreshOnCreate: false });
  const faux = ai.createFauxCore({});
  modelRuntime.registerProvider(faux.provider, { api: faux.api, apiKey: 'fixture',
    baseUrl: 'https://example.invalid', models: faux.models, streamSimple: faux.streamSimple });
  const settingsManager = sdk.SettingsManager.inMemory({ cacheWarming: 'off', retry: { enabled: false },
    compaction: { enabled: false, keepRecentTokens: 800 } });
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager,
    noExtensions: true, noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true,
    disabledBuiltinExtensions: ['mcp', 'codemode', 'llama'] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const sessionManager = sdk.SessionManager.inMemory(cwd);
  const { session } = await sdk.createAgentSession({ cwd, agentDir: cwd, settingsManager, resourceLoader,
    modelRuntime, model: faux.getModel(), sessionManager, tools: ['read', 'bash'] });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: 'print' });

  // Capture the normalized provider transcript, not the SDK's pre-conversion projection.
  const requests = [];
  const reply = answer => ({ messages }, { sessionId, cacheRetention }) => {
    requests.push({ messages: structuredClone(messages), sessionId, cacheRetention });
    return ai.fauxAssistantMessage(answer);
  };
  const prompt = async (input, answer) => {
    faux.setResponses([reply(answer)]);
    await session.prompt(input);
    assert.equal(session.getLastAssistantText(), answer);
    return session.messages.at(-1).usage.cacheRead;
  };
  for (let i = 1; i <= 8; i++) await prompt(`U${i}`.padEnd(400, 'u'), `A${i}`.padEnd(400, 'a'));
  const before = requests.at(-1);
  const original = structuredClone(sessionManager.buildSessionProjection().messages);
  assert.equal(original.length, 17); // system plus eight user/assistant pairs
  const warm = session.messages.at(-1).usage.cacheRead;
  const summary = 'Synthetic checkpoint.';
  faux.setResponses([reply(summary)]);
  const result = await session.compact();
  assert.equal(result.summary, summary);
  const standalone = requests.at(-1);
  assert.ok(standalone.sessionId && before.sessionId);
  assert.notEqual(standalone.sessionId, before.sessionId);
  assert.equal(standalone.cacheRetention, 'none');
  assert.deepEqual(standalone.messages.map(m => m.role), ['system', 'user']);
  assert.notEqual(ai.getSystemMessageText(standalone.messages[0]), ai.getSystemMessageText(before.messages[0]));
  assert.equal(standalone.messages[0].toolsAdded?.length ?? 0, 0);
  assert.match(standalone.messages[1].content[0].text, /U1uuu/);
  assert.doesNotMatch(standalone.messages[1].content[0].text, /U8uuu/);

  const projection = sessionManager.buildSessionProjection().messages;
  assert.deepEqual(session.agent.state.messages, projection);
  assert.equal(projection[1].role, 'compactionSummary');
  assert.equal(projection[1].summary, summary);
  assert.deepEqual(projection[0], { ...original[0], timestamp: projection[0].timestamp });
  assert.deepEqual(projection.slice(2), original.slice(-8));
  assert.deepEqual(sessionManager.getBranch().filter(e => e.type === 'message').map(e => e.message), original);
  const cut = await prompt('Continue the fixture.', 'Continued.');
  const after = requests.at(-1);
  assert.equal(after.sessionId, before.sessionId);
  assert.equal(after.cacheRetention, before.cacheRetention);
  const [system] = before.messages;
  assert.deepEqual(system.toolsAdded.map(tool => tool.name).sort(), ['bash', 'read']);
  // The checkpoint reissues the system message with a new timestamp, not new instructions.
  assert.deepEqual(after.messages[0], { ...system, timestamp: after.messages[0].timestamp });
  assert.equal(after.messages[1].role, 'user');
  assert.ok(after.messages[1].content[0].text.includes(summary));
  assert.deepEqual(after.messages.slice(2, -1), projection.slice(2));
  const resumed = await prompt('Continue again.', 'Finished.');
  assert.ok(cut > 0 && cut < warm && resumed > cut);
  t.diagnostic(`Faux cache reads: warm=${warm}, first after cut=${cut}, next=${resumed}`);
});
