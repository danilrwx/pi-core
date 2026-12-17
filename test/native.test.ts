import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { createAgentSession, ModelRuntime, SessionManager, SettingsManager, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { nativeResources } from '../extensions/orchestrator/native.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'pi-native-'));
  const cwd = join(root,'project'), agentDir = join(root,'agent');
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(root,{recursive:true,force:true});
  });
  const write = (file:string, content:string) => {
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,content);
  };
  const skill = (name:string) => `---\nname: ${name}\ndescription: Fixture ${name}\n---\nPrivate skill body`;
  write(join(cwd,'AGENTS.md'),'PROJECT INSTRUCTIONS');
  write(join(cwd,'.pi/skills/example/SKILL.md'),skill('example'));
  write(join(cwd,'.pi/SYSTEM.md'),'UNWANTED OVERRIDE');
  write(join(agentDir,'APPEND_SYSTEM.md'),'UNWANTED ADDENDUM');
  write(join(agentDir,'settings.json'),JSON.stringify({packages:['./pkg']}));
  write(join(agentDir,'pkg/package.json'),JSON.stringify({name:'fixture',pi:{skills:['./skills'],extensions:['./unsafe.js']}}));
  write(join(agentDir,'pkg/skills/installed/SKILL.md'),skill('installed'));
  for (const file of [join(agentDir,'pkg/unsafe.js'), join(cwd,'.pi/extensions/foo.js'),join(agentDir,'extensions/bar.js')]) {
    write(file,`throw new Error('must not load child extensions')`);
  }
  const parent = {cwd,isProjectTrusted:()=>true,getSystemPrompt:()=> 'PRIVATE PARENT'} as ExtensionContext;
  const settingsManager = SettingsManager.inMemory({cacheWarming:'off',defaultTools:['powershell','tool_search']});
  return {cwd,agentDir,parent,settingsManager};
}

for (const role of ['worker','tester','explorer','reviewer']) test(`native ${role}: exact SDK tool grants and project context`,async t => {
  const {cwd,agentDir,parent,settingsManager} = fixture(t);
  const {resourceLoader, tools} = await nativeResources(cwd,role,settingsManager,parent);
  assert.deepEqual(resourceLoader.getExtensions().extensions,[]);
  assert.deepEqual(resourceLoader.getAgentsFiles().agentsFiles,[]);
  await resourceLoader.reload();
  const writable = role === 'worker' || role === 'tester';
  const expected = ['read','grep','find','ls',...(writable ? ['write','edit','bash','codemode'] : [])].sort();
  assert.deepEqual([...tools].sort(),expected);
  assert.deepEqual(resourceLoader.getExtensions().errors,[]);
  assert.equal(resourceLoader.getExtensions().extensions.length,writable ? 1 : 0);
  const modelRuntime = await ModelRuntime.create({credentials:new InMemoryCredentialStore(),modelsPath:null,
    modelsStorePath:join(agentDir,'catalog'),refreshOnCreate:false});
  const {session} = await createAgentSession({cwd,agentDir,tools,resourceLoader,settingsManager,modelRuntime,
    sessionManager:SessionManager.inMemory(cwd)});
  t.after(()=>session.dispose());
  await session.bindExtensions({mode:'print'});
  assert.deepEqual(session.getActiveToolNames().sort(),expected);
  assert.deepEqual(session.getAllTools().map(tool=>tool.name).sort(),expected);
  assert.deepEqual(session.getCallableToolNames().sort(),expected.filter(name=>name!=='codemode'));
  const prompt = session.systemPrompt;
  assert.match(prompt,new RegExp('role is '+role));
  assert.match(prompt,/PROJECT INSTRUCTIONS/);
  assert.match(prompt,/Fixture example/);
  assert.match(prompt,/Fixture installed/);
  assert.doesNotMatch(prompt,/PRIVATE PARENT|Private skill body|UNWANTED/);
  if (writable) {
    assert.match(prompt,/No publication or infrastructure access unless explicitly authorized by the parent grant\./);
    assert.doesNotMatch(session.getToolDefinition('codemode')!.description,/classifiers and image generation/);
    const request = await session.extensionRunner.emitBeforeAgentStart({messageType:'user',prompt:'inspect'}, {cwd,selectedTools:tools});
    // With mode 'on' every authorized tool is declared directly. No indirect tools or namespaces.
    assert.deepEqual([...request.systemPromptOptions.selectedTools].sort(),expected);
    assert.equal(request.systemPromptOptions.sections.codemode,undefined);
    assert.match(session.agent.state.tools.find(tool=>tool.name==='read')!.description, /tools\.read/);
  }
  const reader = session.agent.state.tools.find(tool=>tool.name==='read')!;
  const result = await reader.execute('read-test',{path:'AGENTS.md'});
  assert.equal(result.content[0].type==='text' && result.content[0].text,'PROJECT INSTRUCTIONS');
});

test('native writes fail closed without explicit trust, unsupported roles cannot acquire tools', async t => {
  const {cwd,parent,settingsManager} = fixture(t);
  const untrusted = {...parent,isProjectTrusted:()=>false};
  for (const role of ['worker','tester']) {
    await assert.rejects(nativeResources(cwd,role,settingsManager,untrusted),/trusted project/);
  }
  await assert.rejects(nativeResources(cwd,'planner',settingsManager,parent),/Unsupported/);
  await assert.rejects(nativeResources(cwd,'worker',SettingsManager.inMemory({}, {projectTrusted:false}),parent),/trusted project/);
  const {resourceLoader,tools} = await nativeResources(cwd,'explorer',settingsManager,untrusted);
  await resourceLoader.reload();
  assert.deepEqual(tools,['read','grep','find','ls']);
  assert.deepEqual(resourceLoader.getSkills().skills,[]);
  assert.deepEqual(resourceLoader.getAgentsFiles().agentsFiles,[]);
});
