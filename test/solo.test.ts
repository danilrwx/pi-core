import assert from 'node:assert/strict';
import test from 'node:test';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import solo from '../extensions/solo/index.ts';
import { compactBuiltins } from '../extensions/solo/compact.ts';

for (const mode of ['tui','rpc','print','json']) test(`solo: ${mode} keeps the host editor and direct tools`, () => {
  const hooks = new Map<string,Function>();
  const direct = ['read','bash','codemode','edit'];
  const delegation = ['delegate','orchestrate','task'];
  const all = [...direct,...delegation];
  let active = all;
  solo({
    on(name:string, fn:Function) { hooks.set(name,fn); },
    getActiveTools: () => active,
    getSettings: () => ({}),
    setActiveTools: (names:string[]) => { active = names; },
  } as unknown as ExtensionAPI);
  const ctx = {mode};
  hooks.get('session_start')!({},ctx);
  assert.deepEqual(active,mode === 'tui' ? direct : all);
  // The host can narrow the selection or reintroduce a tool after startup.
  const options = {selectedTools:['read',...delegation],sections:{codemode:'unchanged'}};
  hooks.get('before_agent_start')!({systemPromptOptions:options},ctx);
  assert.deepEqual(options.selectedTools,mode === 'tui' ? ['read'] : ['read',...delegation]);
  assert.deepEqual(options.sections,{codemode:'unchanged'});
  for (const toolName of all) for (const parentToolCallId of [undefined,'nested']) {
    const result = hooks.get('tool_call')!({toolName,parentToolCallId},ctx);
    if (mode === 'tui' && delegation.includes(toolName)) assert.equal(result.block,true);
    else assert.equal(result,undefined);
  }
});


test('solo: stock TUI uses Bash and discovery without resetting loaded MCP tools', () => {
  const stock = ['read','bash','edit','write'];
  const run = (active:string[], settings:object = {}, search = true) => {
    const hooks = new Map<string,Function>();
    solo({
      on(name:string, fn:Function) { hooks.set(name,fn); },
      getSettings: () => settings,
      getActiveTools: () => active,
      getAllTools: () => search ? [{name:'tool_search'}] : [],
      setActiveTools: (names:string[]) => { active = names; },
    } as unknown as ExtensionAPI);
    hooks.get('session_start')!({},{mode:'tui'});
    return active;
  };
  assert.deepEqual(run(stock), ['bash','tool_search']);
  assert.deepEqual(run([...stock,'codemode','tool_search','mcp__test__ping','other']), ['bash','tool_search','mcp__test__ping','other']);
  assert.deepEqual(run(stock, {}, false), ['bash']);
  assert.deepEqual(run(stock, {defaultTools:stock}),stock);
  assert.deepEqual(run([...stock,'codemode'], {codemode:{mode:'only'}}),[...stock,'codemode']);
  assert.deepEqual(run(['read']),['read']);
  assert.deepEqual(run([]),[]);
});

test('compact only known strict Pi definitions without modifying schemas or history', () => {
  const tool = {name:'read',type:'function',strict:true,description:'Read the contents of a file. More.',
    parameters:{type:'object',required:['description'],properties:{description:{anyOf:[{type:'number',minimum:1,description:'hint'},{type:'null'}]}}}};
  const other = {...tool,description:'Custom read tool'};
  const group = {role:'developer',type:'additional_tools',tools:[tool,other]};
  const payload = {input:[group,{role:'user',content:'unchanged'}],model:'example'};
  const before = structuredClone(payload);
  const result = compactBuiltins(payload)!;
  assert.deepEqual(payload,before);
  assert.equal(result.input[1],payload.input[1]);
  assert.equal(result.input[0].tools[1],other);
  assert.deepEqual(result.input[0].tools[0].parameters,{type:'object',required:['description'],properties:{description:{anyOf:[{type:'number',minimum:1},{type:'null'}]}}});
  assert.equal(compactBuiltins(result),undefined);
  assert.equal(compactBuiltins({tools:[tool]}),undefined);
  assert.equal(compactBuiltins({input:[{...group,role:'user'}]}),undefined);
});

test('compact prefix retains tool and extension rules and respects custom or hidden loadouts', () => {
  const hooks = new Map<string,Function>();
  solo({on(name:string, fn:Function) { hooks.set(name,fn); }} as unknown as ExtensionAPI);
  const options = {selectedTools:['read','bash','edit','write','extra'], hiddenTools:[],
    toolGuidelines:{read:['Use read to examine files instead of cat or sed.', 'Keep read rule'], extra:['Keep extra rule']},
    promptGuidelines:['Keep global rule'], sections:{memory:'remember'}, appendSystemPrompt:'project rules'};
  const run = (systemPromptOptions:object) => hooks.get('before_agent_start')!({systemPromptOptions},{mode:'print'});
  for (const override of [{customPrompt:'mine'}, {forceSystemPrompt:'exact'}, {hiddenTools:['read']}, {selectedTools:['read']}]) {
    const o = structuredClone({...options,...override});
    run(o);
    assert.deepEqual(o,{...options,...override});
  }
  const o = structuredClone(options) as typeof options & {customPrompt?:string};
  run(o);
  assert.match(o.customPrompt!, /Honor explicit command/);
  assert.match(o.customPrompt!, /filter logs first/);
  assert.doesNotMatch(o.customPrompt!, /Prefer codemode/);
  const hybrid = {...structuredClone(options), selectedTools:[...options.selectedTools,'codemode'],customPrompt:undefined as string|undefined};
  run(hybrid);
  assert.equal(hybrid.customPrompt, o.customPrompt);
  assert.ok(hybrid.selectedTools.includes('codemode'));
  assert.match(o.customPrompt!, /smallest complete change.*affected callers.*standard libraries.*validation and error handling.*Test nontrivial changes/);
  assert.match(o.customPrompt!, /Verify changes.*validate before writing; avoid redundant confirmation reads/);
  assert.match(o.customPrompt!, /Keep read rule\nKeep extra rule\nKeep global rule/);
  assert.doesNotMatch(o.customPrompt!, /instead of cat/);
  const {customPrompt,...rest} = o;
  assert.deepEqual(rest, options);
});

test('compact Bash profiles keep only selected guidelines and preserve overrides', () => {
  const hooks = new Map<string,Function>();
  solo({on(name:string,fn:Function){hooks.set(name,fn);}} as unknown as ExtensionAPI);
  for (const selectedTools of [['bash'], ['bash','edit'], ['bash','edit','write']]) {
    const options = {selectedTools, toolGuidelines:{read:['prefer read'], edit:['Use edit'], write:['Use write']},
      promptGuidelines:['global'], sections:{skills:'custom'}, appendSystemPrompt:'project'};
    for (const override of [{customPrompt:'mine'}, {forceSystemPrompt:'fixed'}, {hiddenTools:['bash']}]) {
      const o = structuredClone({...options,...override});
      hooks.get('before_agent_start')!({systemPromptOptions:o},{mode:'print'});
      assert.deepEqual(o,{...options,...override});
    }
    const o = structuredClone(options) as typeof options & {customPrompt?:string};
    hooks.get('before_agent_start')!({systemPromptOptions:o},{mode:'print'});
    const {customPrompt,...rest} = o;
    assert.deepEqual(rest,options);
    assert.match(customPrompt!,/use bash to inspect files/);
    assert.doesNotMatch(customPrompt!,/prefer read/);
    for (const name of ['edit','write']) assert.equal(customPrompt!.includes('Use '+name),selectedTools.includes(name));
    assert.equal(customPrompt!.includes('Use bash to create'),!selectedTools.includes('write'));
    assert.match(customPrompt!,/global$/);
  }
});

test('shorten optional Pi descriptions only, preserving grammar and discovery parameters', () => {
  const code = {type:'custom', name:'codemode', format:{syntax:'lark',definition:'example'},
    description:'Run JavaScript in a sandbox: ... /pi/docs/codemode.md.'};
  const search = {type:'function', name:'tool_search', strict:false, parameters:{required:['query']},
    description:'# Tool discovery\n\nSearches over deferred tool metadata ... always use `tool_search`.'};
  const extra = [{...code,description:'custom'}, {...search,description:'custom'}, {...code,format:null}, {...search,strict:true}];
  const payload = {input:[{role:'developer',type:'additional_tools',tools:[code,search,...extra]}]};
  const original = structuredClone(payload);
  const result = compactBuiltins(payload)!;
  const [a,b,...rest] = result.input[0].tools;
  assert.match(a.description,/await api/);
  assert.match(b.description,/Always use for MCP/);
  assert.deepEqual({...a,description:code.description},code);
  assert.deepEqual({...b,description:search.description},search);
  assert.deepEqual(rest,extra);
  assert.deepEqual(payload,original);
  assert.equal(compactBuiltins(result),undefined);
});

test('catalog preserves every visible field and order without changing skill discovery', () => {
  const hooks = new Map<string,Function>();
  solo({on(name:string,fn:Function){hooks.set(name,fn);}} as unknown as ExtensionAPI);
  const visible = [
    {name:'guide',description:'Кавычки "x"\n</skills><prompt> & data',filePath:'/tmp/a b/SKILL.md'},
    {name:'other',description:'inspect files',filePath:'C:\\work\\other\\SKILL.md'},
  ];
  const manual = {name:'manual',description:'never expose',filePath:'/manual',disableModelInvocation:true};
  const skills = [visible[0],manual,visible[1]];
  const before = structuredClone(skills);
  const run = (override:object = {}) => {
    const o = {selectedTools:['read','bash','edit','write'],toolGuidelines:{},promptGuidelines:[],skills,
      sections:{memory:'retain',skill_suggestions:'guide'} as Record<string,string>,...override};
    hooks.get('before_agent_start')!({systemPromptOptions:o},{mode:'print'});
    assert.equal(o.skills, 'skills' in override ? override.skills : skills);
    return o.sections;
  };
  const sections = run();
  assert.equal(sections.memory,'retain');
  assert.equal(sections.skill_suggestions,'guide');
  assert.doesNotMatch(sections.skills,/manual|never expose|<\/skills>/);
  assert.deepEqual(sections.skills.split('\n').slice(1).map(row=>JSON.parse(row)),visible.map(s=>[s.name,s.description,s.filePath]));
  assert.deepEqual(skills,before);
  assert.equal(run().skills,sections.skills);
  assert.equal(run({sections:{skills:'custom'}}).skills,'custom');
  for (const override of [{skills:[]},{skills:[manual]},{customPrompt:'other'},{forceSystemPrompt:'fixed'},
    {selectedTools:['read']},{hiddenTools:['read']}]) assert.equal(run(override).skills,undefined);
  const bash = run({selectedTools:['bash']}).skills;
  assert.match(bash,/use bash with cat -- and a shell-quoted absolute path/);
  assert.deepEqual(bash.split('\n').slice(1),sections.skills.split('\n').slice(1));
});

test('Only shortens stock declarations in our developer prompt, never history or custom prompts', () => {
  const hooks = new Map<string,Function>();
  solo({on(name:string,fn:Function){hooks.set(name,fn);},getSettings:()=>({codemode:{mode:'only'}})} as unknown as ExtensionAPI);
  const hiddenTools = ['read','bash','edit','write'];
  const options = {selectedTools:[...hiddenTools,'codemode'],hiddenTools,sections:{memory:'note'},
    toolGuidelines:{codemode:['Batch calls'],bash:['Keep rule']},promptGuidelines:['Keep this'],customPrompt:undefined as string|undefined};
  hooks.get('before_agent_start')!({systemPromptOptions:options},{mode:'print'});
  assert.match(options.customPrompt!,/Batch calls\nKeep this/);
  const section = ['<codemode>','### \x60bash\x60','Execute a bash command in the current working directory. More.',
    '- Keep rule','codemode tool declaration:','\x60\x60\x60ts','declare const tools: { bash(args: {',
    '  // description','  command: string;','}): Promise<string>; };','\x60\x60\x60','### \x60other\x60','Custom description','</codemode>'].join('\n');
  const group = {role:'developer',type:'additional_tools',tools:[]};
  const prompt = {role:'developer',content:options.customPrompt+'\n'+section};
  const result = compactBuiltins({input:[group,prompt,prompt]})!;
  assert.equal(result.input[1].content.split('Keep rule').length,2);
  assert.match(result.input[1].content,/Run Bash.*Keep rule.*command: string;.*Custom description/s);
  assert.doesNotMatch(result.input[1].content,/\/\/ description/);
  assert.equal(result.input[2],prompt);
  assert.equal(compactBuiltins({input:[group,{role:'developer',content:section}]}),undefined);
});
