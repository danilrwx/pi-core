import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ai, sdk, jiti } from './host.mjs';

const { enableOutputTools } = await jiti.import('../extensions/output/release.ts');
const { default: output } = await jiti.import('../extensions/output/index.ts');

test('automatic release respects profile restrictions and activates both tools together', () => {
  const names = ['output_read','output_release'];
  const activate = (defaultTools, available = names, active = ['bash']) => {
    enableOutputTools({
      getSettings: () => ({defaultTools}),
      getAllTools: () => available.map(name => ({name,exposure:'model-only'})),
      getActiveTools: () => active,
      setActiveTools: tools => { active = tools; },
    }, names);
    return active;
  };
  for (const profile of [[],['bash'],['-output_read'],['-output_release']]) {
    assert.deepEqual(activate(profile),['bash']);
  }
  for (const name of names) assert.deepEqual(activate(undefined,[name]),['bash']);
  assert.deepEqual(activate(undefined,names,['read']),['read']);
  assert.deepEqual(activate(['-edit'],names,['bash','tool_search','output_read']),['bash','tool_search',...names]);
});

test('Pi: release only tagged Bash results, preserve the tool pair and recover on the same branch', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'pi-release-'));
  const env = process.env;
  process.env = {...env, PI_CODING_AGENT_DIR:cwd};
  delete process.env.PI_OUTPUT_RELEASE;
  t.after(async () => { process.env = env; await rm(cwd, {recursive:true, force:true}); });
  const text = Array.from({length:400}, (_,i) => `row-${i} ${'x'.repeat(48)}`).join('\n');
  await writeFile(join(cwd, 'rows.dat'), text);
  const modelRuntime = await sdk.ModelRuntime.create({credentials:new ai.InMemoryCredentialStore(), modelsPath:null, modelsStorePath:join(cwd,'catalog'), refreshOnCreate:false});
  const faux = ai.createFauxCore({});
  modelRuntime.registerProvider(faux.provider, {api:faux.api, apiKey:'fixture', baseUrl:'https://example.invalid', models:faux.models, streamSimple:faux.streamSimple});
  const settingsManager = sdk.SettingsManager.inMemory({cacheWarming:'off', retry:{enabled:false}});
  const resourceLoader = new sdk.DefaultResourceLoader({cwd, agentDir:cwd, settingsManager, noExtensions:true,
    noSkills:true, noThemes:true, noContextFiles:true, noPromptTemplates:true, extensionFactories:[output]});
  await resourceLoader.reload();
  const sessionManager = sdk.SessionManager.inMemory(cwd);
  const {session} = await sdk.createAgentSession({cwd, agentDir:cwd, settingsManager, resourceLoader, modelRuntime,
    model:faux.getModel(), sessionManager});
  t.after(() => session.dispose());
  await session.bindExtensions({mode:'print'});
  const prompt = async (name, args) => {
    faux.setResponses([ai.fauxAssistantMessage(ai.fauxToolCall(name, args)), ai.fauxAssistantMessage('Done')]);
    await session.prompt('test');
    return sessionManager.buildSessionProjection().messages.findLast(m=>m.role==='toolResult');
  };
  let tokens = null;
  t.mock.method(session, 'getContextUsage', () => ({
    tokens, contextWindow: 272000, percent: tokens === null ? null : tokens / 2720,
  }));
  session.setActiveToolsByName(['bash','output_read']);
  assert.equal((await prompt('bash',{command:'cat rows.dat'})).content[0].text,text);
  session.setActiveToolsByName(['bash','output_release']);
  assert.equal((await prompt('bash',{command:'cat rows.dat'})).content[0].text,text);
  session.setActiveToolsByName(['bash']);
  tokens = 54399;
  assert.equal((await prompt('bash',{command:'cat rows.dat'})).content[0].text,text);
  tokens = 54400;
  process.env.PI_OUTPUT_RELEASE = '0';
  assert.equal((await prompt('bash',{command:'cat rows.dat'})).content[0].text,text);
  delete process.env.PI_OUTPUT_RELEASE;
  assert.equal((await prompt('bash',{command:'echo small'})).content[0].text.trim(),'small');
  const raw = await prompt('bash',{command:'cat rows.dat # raw'});
  assert.equal(raw.content[0].text,text);
  assert.deepEqual(session.getActiveToolNames(),['bash']);
  const full = await prompt('bash',{command:'cat rows.dat'});
  assert.match(full.content[0].text,/\[output_release: [0-9a-f-]{36}\]$/);
  assert.deepEqual(session.getActiveToolNames().sort(),['bash','output_read','output_release']);
  const id = full.details.releaseId;
  const entry = sessionManager.getBranch().findLast(e=>e.message?.role==='toolResult');
  const read = () => prompt('output_read',{id,start:2,limit:1});
  assert.ok((await read()).isError);
  assert.ok((await prompt('output_release',{ids:[id,'0'.repeat(36)]})).isError);
  assert.equal(sessionManager.getBranch().filter(e=>e.type==='context_edit').length,0);
  tokens = 1000; // Activation persists when context usage falls.
  const second = await prompt('bash',{command:'cat rows.dat'});
  const other = sessionManager.getBranch().findLast(e=>e.message?.role==='toolResult');
  assert.notEqual(second.details.releaseId,id);
  const result = await prompt('output_release',{ids:[id, second.details.releaseId]});
  assert.equal(result.isError,false,result.content[0].text);
  const edits = sessionManager.getBranch().filter(e=>e.type==='context_edit');
  assert.deepEqual(edits.map(e=>e.targetId),[entry.id,other.id]);
  const visible = sessionManager.buildSessionProjection().messages.find(m=>m.role==='toolResult' && m.toolCallId===full.toolCallId);
  assert.match(visible.content[0].text,/Released Bash output/);
  assert.ok(visible.content[0].text.endsWith(text.slice(-256)));
  assert.ok(!visible.content[0].text.includes('row-1 '));
  assert.equal(sessionManager.getEntry(entry.id).message.content[0].text,full.content[0].text);
  assert.equal((await read()).content[0].text,`2: row-1 ${'x'.repeat(48)}\n[Continue: start=3]`);
  assert.ok((await prompt('output_release',{ids:[id]})).isError);
  const reader = session.agent.state.tools.find(tool=>tool.name==='output_read');
  sessionManager.appendContextEdit(entry.id, {content:'redacted'});
  await assert.rejects(reader.execute('read',{id}),/unavailable/);
  sessionManager.branch(entry.id);
  await assert.rejects(reader.execute('read',{id}),/unavailable/);
  sessionManager.branch(edits[0].id);
  sessionManager.appendCompaction('summary',null,100);
  await assert.rejects(reader.execute('read',{id}),/unavailable/);
});
