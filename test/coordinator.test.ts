import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import {
  createAgentSession, createCodemodeExtension, createToolSearchExtension, DefaultResourceLoader,
  ModelRuntime, SessionManager, SettingsManager, type ExtensionAPI, type ExtensionContext, type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { installCoordinator } from '../extensions/orchestrator/coordinator.ts';

const readers = ['read','grep','find','ls','index'];
const planning = [...readers, 'question','todo_write'];
const coordination = [...planning,'task','delegate','orchestrate','memory'];
const forbidden = ['write','edit','bash','powershell','background_job','monitor','codemode','tool_search','mcp__test__run','other'];
const sameNames = (actual: string[], expected: string[]) => assert.deepEqual([...actual].sort(), [...expected].sort());

async function fixture(t: TestContext, mode: ExtensionContext['mode'], tools?: string[], extra: Partial<ToolDefinition> = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'pi-coordinator-'));
  t.after(() => rmSync(cwd, {force:true, recursive:true}));
  const settingsManager = SettingsManager.inMemory({cacheWarming:'off', codemode:{mode:'only'},
    defaultTools: ['read','grep','find','ls','write','edit','bash','powershell','codemode','tool_search']});
  let control!: ReturnType<typeof installCoordinator>, original!: string[];
  const loader = new DefaultResourceLoader({cwd, agentDir:cwd, settingsManager, noExtensions:true,
    noSkills:true, noContextFiles:true, noThemes:true, noPromptTemplates:true,
    extensionFactories:[createCodemodeExtension({mode:'only'}), createToolSearchExtension(), pi => {
      for (const name of ['index','question','todo_write','task','delegate','orchestrate','memory','background_job','monitor','mcp__test__run','other']) {
        pi.registerTool({name, label:name, description:name, parameters:{type:'object',properties:{}},
          ...(name === 'index' ? extra : {}),
          async execute() { throw new Error('Tests never execute the tool'); }});
      }
      pi.on('session_start', () => { original = [...pi.getActiveTools()]; });
      control = installCoordinator(pi);
    }]});
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({credentials:new InMemoryCredentialStore(), modelsPath:null,
    modelsStorePath:join(cwd, 'catalog'), refreshOnCreate:false});
  const {session} = await createAgentSession({cwd, agentDir:cwd, settingsManager, modelRuntime,
    resourceLoader:loader, sessionManager:SessionManager.inMemory(cwd), tools});
  t.after(() => session.dispose());
  const runner = session.extensionRunner;
  assert.equal(control(runner.createContext()), 'agent');
  await session.bindExtensions({mode});
  const ctx = runner.createContext();
  const active = () => session.getActiveToolNames();
  const call = (toolName: string, parentToolCallId?: string) => runner.emitToolCall({type:'tool_call',toolName,
    toolCallId:'test', parentToolCallId, input:{}});
  const prompt = async () => (await runner.emitBeforeAgentStart({messageType:'user',prompt:'test'},
    {cwd, selectedTools:active()})).systemPromptOptions;
  return {session, original, active, call, prompt, control, ctx};
}

test('real Pi codemode only: orchestrate unhides reads and keeps coordination, plan narrows, agent works solo', async t => {
  const {original, active, call, prompt, control, ctx, session} = await fixture(t,'tui');
  // Exercise Pi's actual request projection, not just the active registry: codemode
  // in 'only' mode hides otherwise active direct tool declarations from the model.
  const projected = async () => {
    const toolsAdded = session.agent.state.tools.map(({name,description,parameters}) => ({name,description,parameters}));
    const [message] = await session.agent.transformContext!([{role:'system',content:'',timestamp:0,toolsAdded}]);
    assert.equal(message.role,'system');
    return message.toolsAdded?.map(tool => tool.name) ?? [];
  };
  assert.ok(original.includes('codemode') && original.includes('tool_search'));
  sameNames(await projected(), coordination);
  assert.equal(control(ctx), 'orchestrator');
  sameNames(active(), coordination);
  const options = await prompt();
  assert.match(options.sections.coordinator, /Answer simple questions locally.*Delegate edits/);
  assert.match(options.sections.coordinator, /cluster access.*\/agents mode agent.*same chat/);
  assert.equal(options.sections.codemode, undefined);
  for (const name of coordination) assert.equal(await call(name), undefined);
  for (const name of forbidden) assert.equal((await call(name))?.block, true);
  assert.equal((await call('read','nested'))?.block, true);
  assert.equal(control(ctx,'planner'), 'planner');
  sameNames(active(), planning);
  assert.match((await prompt()).sections.coordinator, /Never execute/);
  for (const name of ['memory','delegate','orchestrate','task',...forbidden]) assert.equal((await call(name))?.block, true);
  for (const name of planning) assert.equal(await call(name), undefined);
  // Late activation bypasses a declaration-only filter. Check the hook and prompt independently.
  session.setActiveToolsByName([...active(), 'bash','task','mcp__test__run']);
  assert.equal((await call('task'))?.block, true);
  sameNames((await prompt()).selectedTools, planning);
  control(ctx,'orchestrator');
  sameNames(active(), coordination);
  assert.equal(control(ctx,'agent'), 'agent');
  const solo=original.filter(name=>!['task','delegate','orchestrate'].includes(name));
  sameNames(active(), solo);
  session.setActiveToolsByName(original);
  for(const name of ['task','delegate','orchestrate']) {
    assert.equal((await call(name))?.block,true);
    assert.equal((await call(name,'nested'))?.block,true);
    assert.ok(!(await prompt()).selectedTools.includes(name));
  }
  assert.equal(await call('bash'), undefined);
  assert.equal(await call('write','nested'), undefined);
  assert.match((await prompt()).sections.coordinator, /Never delegate/);
  const writeOptions = await prompt();
  assert.ok(writeOptions.sections.codemode);
  // Pi reapplies prepareLoadout after before_agent_start records the listed tools.
  session.setActiveToolsByName(writeOptions.selectedTools);
  const restored = await projected();
  assert.ok(restored.includes('codemode'));
  assert.ok(!restored.includes('read') && !restored.includes('delegate'));
});

test('explicit SDK tool restrictions survive every mode transition; agent snapshots refresh on re-entry', async t => {
  const {session, active, call, control, ctx} = await fixture(t, 'tui', ['codemode','read','bash','delegate']);
  sameNames(active(), ['read','delegate']);
  assert.equal((await call('grep'))?.block, true);
  control(ctx,'planner');
  sameNames(active(), ['read']);
  control(ctx,'agent');
  sameNames(active(), ['codemode','read','bash']);
  session.setActiveToolsByName(['read']);
  for (const mode of ['orchestrator','planner','agent'] as const) {
    control(ctx,mode);
    sameNames(active(), mode==='orchestrator' ? ['read','delegate'] : ['read']);
  }
});

test('only callable script-only reads can be promoted, never namespaced or tool-dispatching aliases', async t => {
  const script = await fixture(t,'tui',undefined,{exposure:'codemode'});
  assert.ok(!script.original.includes('index'));
  assert.ok(script.active().includes('index'));
  script.control(script.ctx,'agent');
  sameNames(script.active(),script.original.filter(name=>!['task','delegate','orchestrate'].includes(name)));
  for (const extra of [{namespace:{name:'mcp__test'}}, {reachesTools: () => 'all' as const}]) {
    const other = await fixture(t,'tui',undefined,extra);
    assert.ok(!other.active().includes('index'));
    assert.equal((await other.call('index'))?.block,true);
  }
});

test('noninteractive sessions and registration-only hosts retain their own execution policy', async t => {
  const noHooks = installCoordinator({} as ExtensionAPI);
  assert.equal(noHooks({} as ExtensionContext), 'agent');
  for (const mode of ['print','json','rpc'] as const) {
    const {ctx, original, active, control, call} = await fixture(t,mode);
    assert.equal(control(ctx), 'agent');
    sameNames(active(),original);
    assert.equal(await call('bash'), undefined);
  }
});
