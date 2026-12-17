import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { randomBytes } from 'node:crypto';
import { symlinkSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ai, jiti, sdk } from "./host.mjs";

const controller = process.env.PI_TEST_MANAGED_FLOW ?? join(import.meta.dirname, "../flow/controller.ts");
const data = process.env.FLOW_DATA ?? join(import.meta.dirname, "../flow/data");

type RequestBody = { model: string; tools?: unknown[]; messages: { role: string; content: string }[] };
type ControllerCall = { plan: string; token?: string; reply?: string; usage?: { seconds: number } };
type Commands = Record<string, { handler(args: string, ctx: object): Promise<void> }>;
type TestTool = {
  name: string;
  execute(id: string, params: { plan: unknown }, signal: AbortSignal | undefined, update: undefined | ((event: {details: object}) => void), ctx: object):
    Promise<{ details: Record<string, any> }>;
};

const { default: orchestrator, stageEffort } = await jiti.import("../extensions/orchestrator/index.ts");
const model = { provider: "managed-mock", api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1",
  id: "fake", name: "fake", input: ["text"], reasoning: false, contextWindow: 32000, maxTokens: 1000,
  cost: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 0 } };
const provider = { api: model.api, baseUrl: model.baseUrl, apiKey: "offline", models: [model, ...["light", "regular", "expert"].map(id => ({ ...model, id, name: id }))] };

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "managed ; flow-"));
  const path = join(cwd, "controller.ts"), log = join(cwd, "calls");
  const env = { FLOW_PRESET: process.env.FLOW_PRESET, MANAGED_FLOW: process.env.MANAGED_FLOW, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
    FLOW_HOME: process.env.FLOW_HOME, FLOW_PI_WEAK: process.env.FLOW_PI_WEAK,
    FLOW_PI_MEDIUM: process.env.FLOW_PI_MEDIUM, FLOW_PI_STRONG: process.env.FLOW_PI_STRONG };
  Object.assign(process.env, { FLOW_PRESET: "current", FLOW_PI_WEAK: "light", FLOW_PI_MEDIUM: "regular", FLOW_PI_STRONG: "expert" });
  t.after(() => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(cwd, { force: true, recursive: true });
  });
  process.env.MANAGED_FLOW = path;
  process.env.PI_CODING_AGENT_DIR = join(cwd, "agent");
  writeFileSync(join(cwd, "AGENTS.md"), "PRIVATE CONTEXT");
  writeFileSync(path, String.raw`import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
assert.equal(process.argv.length, 2);
assert.equal(import.meta.dirname, process.cwd());
assert.equal(process.execPath, ${JSON.stringify(process.execPath)});
const data = JSON.parse(readFileSync(0, "utf8"));
appendFileSync("calls", JSON.stringify(data) + "\n");
const { plan, token = "secret-0" } = data;
const step = Number(token.split("-")[1]) + 1;
const result: { summary: { count: number }; stage?: object } = { summary: { count: step - 1 } };
if (plan === "bad") throw new Error("private failure");
if (plan === "loop" || step <= (plan === "plan_1-A" ? 2 : 1)) {
  result.stage = { token: "secret-" + step, role: "worker", prompt: "stage " + step, seconds: plan === "timeout" ? 0.3 : 5 };
}
console.log(plan === "invalid" ? "private invalid JSON" : JSON.stringify(result));
`);
  return { cwd, path, calls: (): ControllerCall[] => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [] };
}

function tool(commands: Commands = {}, events?: object, appendUsage?: (entry:any)=>void) {
  const tools: TestTool[] = [];
  orchestrator({ events, appendUsage, registerCommand: (name, command) => commands[name] = command, registerTool: t => tools.push(t) });
  assert.deepEqual(tools.map(t => t.name).sort(), tools.length ? ['delegate','orchestrate'] : []);
  return tools.find(t => t.name === 'orchestrate')!;
}

async function context(cwd: string, current = model, config = provider) {
  const runtime = await sdk.ModelRuntime.create({ credentials: new ai.InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
  runtime.registerProvider(current.provider, config);
  return { cwd, sessionManager: { getSessionId: () => cwd }, model: current, modelRegistry: new sdk.ModelRegistry(runtime), runtime };
}

function response(text: string | null, name?: string | null, args?: object) {
  const delta = name ? { tool_calls: [{ index: 0, id: `call_${name}`, type: "function",
    function: { name, arguments: JSON.stringify(args ?? (name === "task" ? {} : { plan: "plan_1-A" })) } }] } : { content: text };
  const chunk = { id: "chat_1", object: "chat.completion.chunk", created: 1, model: model.id,
    choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: name ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: 11, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens: 3, total_tokens: 14 } };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

test("built in by default; bad plans and controller failures cannot leak controller output", async t => {
  const { cwd, path, calls } = fixture(t);
  delete process.env.MANAGED_FLOW;
  const commands: Commands = {};
  assert.equal(tool(commands).name, "orchestrate");
  assert.ok(commands["agents"]);
  for (const value of ["controller.ts", join(cwd, "AGENTS.md"), join(cwd, "missing/controller.ts")]) {
    process.env.MANAGED_FLOW = value;
    assert.equal(tool(), undefined);
  }
  process.env.MANAGED_FLOW = path;
  const { execute, name } = tool();
  assert.equal(name, "orchestrate");
  for (const plan of ["", "../plan", "x;id", "a b", "a\n", "a".repeat(81), 123]) {
    await assert.rejects(execute("id", { plan }, undefined, undefined, { cwd }), /Invalid orchestrator plan/);
  }
  assert.deepEqual(calls(), []);
  for (const plan of ["bad", "invalid"]) {
    await assert.rejects(execute("id", { plan }, undefined, undefined, { cwd, sessionManager: { getSessionId: () => cwd } }), error => !String(error).includes("private"));
  }
});

test("real Pi entry: ordinary chat and task run normally, stages see no parent state or tools", async t => {
  const { cwd, calls } = fixture(t);
  const { runtime } = await context(cwd);
  const agentDir = sdk.getAgentDir(), settingsManager = sdk.SettingsManager.inMemory({ cacheWarming: "off", retry: { enabled: false } });
  let tasks = 0;
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir, settingsManager, noExtensions: true,
    noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true, systemPrompt: "PARENT SYSTEM",
    additionalExtensionPaths: [join(import.meta.dirname, "../extensions/orchestrator/index.ts")],
    disabledBuiltinExtensions: ["mcp", "llama", "codemode"], extensionFactories: [pi => {
      pi.registerTool({ name: "task", label: "Task", description: "ordinary task", parameters: { type: "object", properties: {} },
        async execute() { tasks++; return { content: [{ type: "text", text: "ordinary result" }], details: {} }; } });
    }] });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const { session } = await sdk.createAgentSession({ cwd, agentDir, settingsManager, resourceLoader, model, modelRuntime: runtime,
    tools: ["task", "orchestrate"], sessionManager: sdk.SessionManager.inMemory(cwd) });
  t.after(() => session.dispose());
  const parent: RequestBody[] = [], stages: RequestBody[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    if (!body.tools?.length) {
      stages.push(body);
      return response(`answer ${stages.length}`);
    }
    parent.push(body);
    return response("ordinary answer", [null, "task", null, "orchestrate"][parent.length - 1]);
  });
  await session.prompt("ordinary chat");
  assert.equal(session.getLastAssistantText(), "ordinary answer");
  await session.prompt("ordinary task");
  assert.equal(tasks, 1);
  assert.deepEqual(calls(), []);
  await session.prompt("managed request");
  assert.equal(stages.length, 2);
  assert.equal(parent.length, 5);
  for (const [i, body] of stages.entries()) {
    assert.deepEqual(body.tools ?? [], []);
    assert.deepEqual(body.messages.map(m => m.role), ["system", "user"]);
    assert.match(body.messages[0].content, /worker/);
    assert.match(JSON.stringify(body.messages[1]), new RegExp(`stage ${i+1}`));
    assert.doesNotMatch(JSON.stringify(body), /ordinary|PARENT|PRIVATE|answer|orchestrate|secret-/);
  }
  const [first, ...posts] = calls();
  assert.deepEqual(first, { plan: "plan_1-A" });
  assert.equal(posts.length, 2);
  for (const [i, post] of posts.entries()) {
    assert.ok(post.usage);
    const { seconds, ...usage } = post.usage;
    assert.ok(seconds > 0);
    assert.deepEqual(usage, { uncached_input: 7, cached_input: 4, cache_write: 0, output: 3, cost: 0.000015, window_growth: 0 });
    assert.deepEqual(post, { plan: first.plan, token: `secret-${i+1}`, reply: `answer ${i+1}`, usage: post.usage });
  }
  const records = session.sessionManager.getBranch().filter(entry => entry.type === 'usage' && entry.kind === 'pi-core:agent:v1');
  assert.equal(records.length,2);
  assert.equal(records[0].usage.cacheRead,4);
  assert.equal(JSON.parse(records[0].note).role,'worker');
  assert.doesNotMatch(JSON.stringify(records),/secret-|answer [12]|stage [12]|PARENT/);
  assert.equal(session.getSessionStats().tokens.input,7*(parent.length+2));
  const result = session.messages.find(m => m.role === "toolResult" && m.toolName === "orchestrate");
  assert.deepEqual(result.details, { count: 2 });
  assert.deepEqual(result.content, [{ type: "text", text: '{"count":2}' }]);
  assert.doesNotMatch(JSON.stringify(parent), /secret-|answer [12]|stage [12]/);
  assert.equal(tasks, 1);
});

test("cap at three stages; provider failures post an empty reply", async t => {
  const { cwd, calls } = fixture(t);
  const ctx = await context(cwd);
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("error", { status: 400 }));
  const result = await tool().execute("id", { plan: "loop" }, undefined, undefined, ctx);
  assert.equal(fetch.mock.callCount(), 3);
  assert.deepEqual(calls(), [{ plan: "loop" }, ...[1, 2, 3].map(i => ({ plan: "loop", token: `secret-${i}`, reply: "" }))]);
  assert.deepEqual(result.details, { count: 3 });
});

test("a child cannot write even if the provider requests the tool", async t => {
  const { cwd } = fixture(t);
  const ctx = await context(cwd);
  const path = join(cwd, "forbidden");
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => ++requests === 1
    ? response(null, "write", { path, content: "unexpected" }) : response("done"));
  await tool().execute("id", { plan: "demo" }, undefined, undefined, ctx);
  assert.ok(requests > 0);
  assert.equal(existsSync(path), false);
});

test("bundled controller: research runs without environment overrides and reports progress", async t => {
  const { cwd, calls } = fixture(t);
  delete process.env.MANAGED_FLOW;
  delete process.env.FLOW_HOME;
  const home = join(sdk.getAgentDir(), "flow");
  mkdirSync(home, {recursive:true, mode:0o700});
  writeFileSync(join(home, "demo.json"), JSON.stringify({ cwd, intent: "research", request: "What?",
    bounds: "wt", stop: "definition", files: { wt: "example" } }));
  const ctx = await context(cwd);
  const requests: RequestBody[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return response(JSON.stringify({ conclusion: "ok", sources: ["wt"], unknown: [] }));
  });
  const progress: object[] = [];
  const { details } = await tool().execute("id", { plan: "demo" }, undefined, event => progress.push(event.details), ctx);
  assert.deepEqual(progress, [{plan:'demo', state:'research', role:'research', tier:'weak'}]);
  assert.deepEqual(calls(), [], 'never use a controller from the working directory');
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].tools ?? [], []);
  assert.match(JSON.stringify(requests[0].messages), /example/);
  assert.equal(details.state, "researched");
  assert.equal(requests[0].model, "light");
  assert.equal(details.last_model.model, "managed-mock/light");
  assert.equal(ctx.model.id, "fake");
  assert.equal(details.result.conclusion, "ok");
  const { metrics } = JSON.parse(readFileSync(join(home, "demo.run.json"), "utf8"));
  assert.equal(metrics.at(-1).window_growth, null);
  assert.equal(metrics.at(-1).uncached_input, 7);
});

test('real controller records profile in shadow and raises the child tier only after review', async t => {
  const {cwd} = fixture(t);
  process.env.MANAGED_FLOW = controller;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd, 'profile-'));
  const ctx = await context(cwd);
  const requests: RequestBody[] = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return response(JSON.stringify({conclusion:'ok',sources:['wt'],unknown:[]}));
  });
  for (const plan of ['shadow','apply']) {
    writeFileSync(join(home, `${plan}.json`), JSON.stringify({cwd, intent:'research',
      request:'Investigate intermittent failures across services', bounds:'wt', stop:'definition', files:{wt:'example'},
      task_profile:{mode:plan,shadow_reviewed:true}}));
    const {details} = await tool().execute('id', {plan}, undefined, undefined, ctx);
    assert.equal(details.state,'researched');
    assert.equal(details.last_model.profile.level,'hard');
    assert.equal(details.last_model.profile.kind,'research');
    assert.equal(details.last_model.profile.proposed,2.25);
  }
  assert.deepEqual(requests.map(r => r.model), ['light','expert']);
  assert.equal(ctx.model.id, 'fake');
});

test('stage effort spans only Pi-supported levels; explicit effort wins even when off', () => {
  const child = { ...model, reasoning:true, thinkingLevelMap:{ minimal:null, medium:null, xhigh:'xhigh', max:'max' } };
  assert.deepEqual([0, 0.75, 1.5, 2.25, 3].map(difficulty => stageEffort(child, {difficulty}, 'medium')),
    ['off', 'low', 'high', 'xhigh', 'max']);
  assert.equal(stageEffort(child, {difficulty:3, effort:'off'}), 'off');
  assert.equal(stageEffort(child, {difficulty:0, effort:'medium'}), 'high');
  assert.equal(stageEffort(model, {difficulty:3, effort:'max'}), 'off');
  assert.equal(stageEffort(child, {}, 'low'), 'low');
});

test('controller selects effort on the actual child, records it, and leaves the parent alone', async t => {
  const {cwd} = fixture(t);
  process.env.MANAGED_FLOW = controller;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd, 'private-'));
  const config = {...provider, models:provider.models.map(m => m.id === 'expert' ? {...m, reasoning:true} : m)};
  const ctx = {...await context(cwd, model, config), thinkingLevel:'off'};
  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)).reasoning_effort);
    return response(JSON.stringify({conclusion:'ok', sources:['wt'], unknown:[]}));
  });
  for (const [plan, effort, expected] of [['auto', undefined, 'high'], ['override', 'low', 'low']] as const) {
    writeFileSync(join(home, `${plan}.json`), JSON.stringify({cwd, intent:'research', request:'migration',
      bounds:'wt', stop:'definition', files:{wt:'example'}, effort}));
    const {details} = await tool().execute('id', {plan}, undefined, undefined, ctx);
    assert.equal(details.state, 'researched');
    assert.equal(details.last_model.effort, expected);
    assert.equal(details.last_model.model, 'managed-mock/expert');
    assert.equal(ctx.model.id, 'fake');
    assert.equal(ctx.thinkingLevel, 'off');
  }
  assert.deepEqual(sent, ['high','low']);
});

test("missing tier model keeps the current provider and records fallback", async t => {
  const { cwd } = fixture(t);
  process.env.MANAGED_FLOW = controller;
  process.env.FLOW_PI_WEAK = "missing-id";
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd, "private-"));
  writeFileSync(join(home, "demo.json"), JSON.stringify({ cwd, intent: "research", request: "What?",
    bounds: "wt", stop: "definition", files: { wt: "example" } }));
  const ctx = await context(cwd);
  const models: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    models.push(JSON.parse(String(init?.body)).model);
    return response(JSON.stringify({ conclusion: "ok", sources: ["wt"], unknown: [] }));
  });
  const { details } = await tool().execute("id", { plan: "demo" }, undefined, undefined, ctx);
  assert.deepEqual(models, ["fake"]);
  assert.equal(details.last_model.fallback, "no_same_provider_model");
  assert.equal(details.last_model.model, "managed-mock/fake");
});

test("portable sequence: review, defect, repair, fresh acceptance", async t => {
  const { cwd } = fixture(t);
  process.env.MANAGED_FLOW = controller;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd, "private-"));
  const seq = JSON.parse(readFileSync(join(data, "sequence.json"), "utf8"));
  writeFileSync(join(home, "wt.json"), readFileSync(join(data, "wt.json")));
  const ctx = await context(cwd);
  const answers = [seq.review, seq.bad, seq.good];
  const models: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    models.push(JSON.parse(String(init?.body)).model);
    return response(JSON.stringify(answers.shift()));
  });
  const advance = async () => (await tool().execute("id", { plan: "wt" }, undefined, undefined, ctx)).details;
  const operator = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [controller, "--operator", "wt", ...args], { cwd, encoding: "utf8" })).summary;
  const planned = await advance();
  const running = operator("approve", planned.approval);
  const bad = await advance();
  assert.equal(bad.requirements.root.root, "fail");
  const repair = operator("repair");
  const good = await advance();
  assert.deepEqual([planned, running, bad, repair, good].map(x => x.state), seq.states);
  assert.notEqual(good.candidate_ref, bad.candidate_ref);
  assert.equal(answers.length, 0);
  assert.deepEqual(models, ["regular", "regular", "expert"]);
  assert.equal(good.last_model.tier, "strong");
  assert.equal(ctx.model.id, "fake");
});

for (const plan of ["timeout", "cancel"]) {
  test(`${plan} aborts the provider; only stage timeout posts an empty reply`, { timeout: 5000 }, async t => {
    const { cwd, calls } = fixture(t);
    const ctx = await context(cwd);
    const ac = new AbortController();
    let aborted = false;
    const keepAlive = setTimeout(() => ac.abort(), 4000);
    t.after(() => clearTimeout(keepAlive));
    t.mock.method(globalThis, "fetch", (_url, init) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      assert.ok(signal);
      signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true });
      if (plan === "cancel") setImmediate(() => ac.abort());
    }));
    const work = tool().execute("id", { plan }, ac.signal, undefined, ctx);
    if (plan === "cancel") {
      await assert.rejects(work, { name: "AbortError" });
      assert.deepEqual(calls(), [{ plan }]);
    } else {
      assert.deepEqual((await work).details, { count: 1 });
      assert.deepEqual(calls(), [{ plan }, { plan, token: "secret-1", reply: "" }]);
    }
    assert.equal(aborted, true);
  });
}

test("Provider chooses the middle of a five-model ladder, with prices from the controller", async t => {
  const { cwd } = fixture(t);
  delete process.env.FLOW_PI_MEDIUM;
  process.env.MANAGED_FLOW = controller;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd, "private-"));
  const plan = JSON.parse(readFileSync(join(data, "wt.json"), "utf8"));
  writeFileSync(join(home, "wt.json"), JSON.stringify({...plan, model_preset: "custom"}));
  const current = {...model, provider: "demo"};
  const ctx = await context(cwd, current, {...provider, models:[current, {...current, id:"middle"}]});
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)).model);
    return response(JSON.stringify(JSON.parse(readFileSync(join(data, "sequence.json"), "utf8")).review));
  });
  const events = { emit(name: string, query: { provider:string; catalog?:unknown }) {
    if(name==='pi-core:flow-progress') return;
    assert.equal(name, "flow:presets");
    assert.equal(query.provider, "demo");
    query.catalog = { provider:"demo", ladders:{ custom:
      ["a","b","middle","d","e"].map(id=>({id,usd_per_million:{input:1,output:2,cache_read:0.5}})) } };
  }};
  const { details } = await tool({},events).execute("id", { plan: "wt" }, undefined, undefined, ctx);
  assert.deepEqual(requests, ["middle"]);
  assert.equal(details.last_model.step, 3);
  assert.equal(details.last_model.usd_per_million.input, 1);
  assert.ok(Math.abs(details.last_model.estimated_usd - 0.000015) < 1e-14);
  assert.equal(ctx.model.id, "fake");
});

test('Pi /agents gpt: subscription only, no API fallback, no global changes',
  async t => {
  const { cwd } = fixture(t);
  process.env.MANAGED_FLOW = controller;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd, 'private-'));
  const commands: Commands = {}, entry = tool(commands), ctx = await context(cwd);
  const before = process.env.FLOW_PRESET;
  await commands['agents'].handler('gpt', { ...ctx, ui:{notify(){}} });
  assert.equal(process.env.FLOW_PRESET, before);
  const run = async (plan: string, session: object, request = 'lookup') => {
    writeFileSync(join(home, `${plan}.json`), JSON.stringify({ cwd, intent:'research', request,
      bounds:'wt', stop:'definition', files:{wt:'example'} }));
    return (await entry.execute('id', {plan}, undefined, undefined, session)).details;
  };
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)).model);
    const text = JSON.stringify({conclusion:'ok',sources:['wt'],unknown:[]});
    const item = {id:'msg_1', type:'message', role:'assistant', status:'completed', content:[{type:'output_text',text,annotations:[]}]};
    const events = [
      {type:'response.created',response:{id:'resp_1'}},
      {type:'response.output_item.added',output_index:0,item:{...item,content:[]}},
      {type:'response.output_text.delta',output_index:0,content_index:0,delta:text},
      {type:'response.output_item.done',output_index:0,item},
      {type:'response.completed',response:{id:'resp_1',status:'completed',output:[item],usage:{input_tokens:20,output_tokens:10,total_tokens:30}}},
    ];
    return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''),
      {headers:{'Content-Type':'text/event-stream'}});
  });
  assert.equal((await run('other',ctx)).state,'blocked');
  const credentials = new ai.InMemoryCredentialStore();
  const create = sdk.ModelRuntime.create.bind(sdk.ModelRuntime);
  t.mock.method(sdk.ModelRuntime, 'create', opts => create({...opts, credentials, modelsPath:null}));
  const session = async () => {
    const runtime = await sdk.ModelRuntime.create({allowModelNetwork:false});
    const modelRegistry = new sdk.ModelRegistry(runtime);
    const current = modelRegistry.find('openai','gpt-6.3-astra') ?? modelRegistry.find('openai','gpt-6-astra');
    assert.ok(current);
    return {...ctx,modelRegistry,model:current};
  };
  await credentials.modify('openai', async () => ({type:'api_key',key:'offline'}));
  assert.equal((await run('api',await session())).state,'blocked');
  assert.deepEqual(requests,[]);
  await credentials.modify('openai',async () => ({type:'oauth',access:'offline',refresh:'offline',expires:Date.now()+3600000}));
  const oauth = await session();
  if (!oauth.modelRegistry.find('openai','gpt-6.1-terra')) {
    // The pinned Pi 1.3 catalog must block, not silently use Terra 5.6.
    assert.equal((await run('old_catalog', oauth, 'compare')).state, 'blocked');
    assert.deepEqual(requests, []);
    return;
  }
  for (const [plan,request,id] of [['lookup','lookup','gpt-6-luna'],['compare','compare','gpt-6.1-terra'],['risk','migration','gpt-6.3-astra']]) {
    const details = await run(plan,oauth,request);
    assert.equal(requests.at(-1),id);
    assert.equal(details.state,'researched');
    assert.equal(details.last_model.preset,'gpt');
    assert.equal(details.last_model.estimated_usd,null);
    assert.equal(JSON.parse(readFileSync(join(home,`${plan}.run.json`), "utf8")).metrics.at(-1).cost,null);
  }
  const plan = JSON.parse(readFileSync(join(data, 'wt.json'), "utf8"));
  writeFileSync(join(home, 'change.json'), JSON.stringify({...plan, cwd}));
  await entry.execute('id', {plan:'change'}, undefined, undefined, oauth);
  assert.equal(requests.at(-1), 'gpt-6.2-sol');
  assert.equal(oauth.model.id,'gpt-6.3-astra');
  assert.equal(requests.length,4);
});

test('Pi defaults to GPT even with provider ladders and never falls through to a paid chat', async t => {
  const {cwd} = fixture(t);
  delete process.env.FLOW_PRESET;
  process.env.MANAGED_FLOW = controller;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd, 'private-'));
  writeFileSync(join(home,'demo.json'), JSON.stringify({cwd,intent:'research',request:'lookup',bounds:'wt',stop:'definition',files:{wt:'example'}}));
  const ctx = await context(cwd);
  const events = {emit(_name:string, query:{catalog?:object}) {
    query.catalog = {provider:model.provider, defaultPreset:'custom', ladders:{custom:[{id:'regular',usd_per_million:null}]}};
  }};
  const fetch = t.mock.method(globalThis,'fetch',async () => { throw new Error('unexpected network'); });
  const {details} = await tool({},events).execute('id',{plan:'demo'},undefined,undefined,ctx);
  assert.equal(details.state,'blocked');
  assert.equal(JSON.parse(readFileSync(join(home,'demo.run.json'),'utf8')).ladder.preset,'gpt');
  assert.equal(fetch.mock.callCount(),0);
});

test('Pi classifier IPC: OpenRouter payment rejection selects the next authorized classifier, not a chat model', async t => {
  const {cwd} = fixture(t);
  const {saveClassifier} = await import('../extensions/lib/classifier-config.ts');
  await saveClassifier({order:['openrouter','flant/group/jev-test']});
  process.env.MANAGED_FLOW = controller;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd, 'private-'));
  const ctx = await context(cwd);
  const registry = ctx.modelRegistry;
  const list = registry.getModelsOfType.bind(registry);
  const run = registry.classify.bind(registry);
  t.mock.method(registry,'getModelsOfType',(type:string,p:string)=>p==='flant'?[{provider:p,id:'group/jev-test'}]:list(type,p));
  t.mock.method(registry,'getProviderAuthStatus',()=>({configured:true}));
  t.mock.method(registry,'classify',async (m:any,body:any,opts:any)=>{
    assert.deepEqual(body.state,{public_hint:'public'});
    assert.equal(opts.maxRetries,0);
    if(m.provider==='openrouter') return run(m,body,{...opts,apiKey:'mock'});
    assert.equal(m.id,'group/jev-test');
    return {stopReason:'stop',answers:{intent:{choice:'research',confidence:0.93},blocker:{choice:'none',confidence:1}}};
  });
  const requests:string[]=[];
  let status = 402;
  t.mock.method(globalThis,'fetch',async (url, init)=>{
    requests.push(String(url));
    assert.ok(!String(init?.body).includes('PRIVATE'));
    return new Response('{}',{status});
  });
  async function check(plan:string,ambiguous=true) {
    writeFileSync(join(home,plan+'.json'),JSON.stringify({cwd,intent:'discussion',request:'PRIVATE',ambiguous,public_hint:'public',jev:{mode:'shadow',allow_public_hint:true}}));
    await tool().execute('id',{plan},undefined,undefined,ctx);
    return JSON.parse(readFileSync(join(home,plan+'.run.json'),'utf8')).routing;
  }
  assert.equal((await check('explicit',false)).fallback,'not_eligible');
  assert.equal(requests.length,0);
  const audit = await check('payment');
  assert.deepEqual(requests,['https://openrouter.ai/api/v1/systemone']);
  assert.equal(audit.classifier,'flant/group/jev-test');
  assert.equal(audit.fallback,'shadow');
  assert.equal(audit.selected,'discussion');
  status = 503;
  assert.equal((await check('uncertain')).fallback,'request_failed');
  assert.equal(requests.length,2);
});

test('orchestrator feature can veto, shadow or restrict plan opt-in but cannot grant consent', async t => {
  const {cwd} = fixture(t);
  process.env.MANAGED_FLOW = controller;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd, 'private-'));
  const {saveClassifier} = await import('../extensions/lib/classifier-config.ts');
  const {classifierStats} = await import('../extensions/lib/classifier-stats.ts');
  const count = () => classifierStats().find(row => row.feature === 'orchestrator')?.applied ?? 0;
  const before = count();
  const ctx = await context(cwd);
  t.mock.method(ctx.modelRegistry, 'getModelsOfType', (_type:string, provider:string) => [{provider, id:'demo/jev'}]);
  t.mock.method(ctx.modelRegistry, 'getProviderAuthStatus', () => ({configured:true}));
  const calls:string[] = [];
  t.mock.method(ctx.modelRegistry, 'classify', async (m:{provider:string}) => {
    calls.push(m.provider);
    return {stopReason:'stop',answers:{intent:{choice:'research',confidence:0.9},blocker:{choice:'none',confidence:1},difficulty:{score:3,confidence:1}}};
  });
  async function check(plan:string, mode:'off'|'shadow'|'on', overrides:object = {}, threshold=0.8) {
    await saveClassifier({order:['other'], features:{orchestrator:{mode, order:['demo'], threshold, timeoutMs:750}}});
    const jev = {mode:'apply', shadow_reviewed:true, allow_public_hint:true, rate_difficulty:true};
    writeFileSync(join(home, `${plan}.json`), JSON.stringify({cwd, intent:'discussion', ambiguous:true,
      public_hint:'public', jev, ...overrides}));
    await tool().execute('id', {plan}, undefined, undefined, ctx);
    return JSON.parse(readFileSync(join(home, `${plan}.run.json`), 'utf8')).routing;
  }
  assert.equal((await check('veto', 'off')).fallback, 'disabled');
  assert.equal((await check('no_plan', 'on', {jev:undefined})).fallback, 'disabled');
  assert.equal((await check('no_consent', 'on', {jev:{mode:'apply'}})).fallback, 'no_consent');
  assert.equal((await check('explicit', 'on', {ambiguous:false})).fallback, 'not_eligible');
  assert.deepEqual(calls, []);
  const shadow = await check('shadow', 'shadow');
  assert.equal(shadow.fallback, 'shadow');
  assert.equal(shadow.selected, 'discussion');
  assert.equal(shadow.proposed_difficulty, 3);
  assert.equal(shadow.difficulty, undefined);
  assert.equal((await check('plan_shadow', 'on', {jev:{allow_public_hint:true,mode:'shadow'}})).fallback, 'shadow');
  assert.equal((await check('low', 'on', {}, 0.95)).fallback, 'low_confidence');
  assert.equal((await check('low_plan', 'on', {jev:{mode:'apply',allow_public_hint:true,shadow_reviewed:true,confidence_floor:0.99}})).fallback, 'low_confidence');
  assert.equal(count(), before);
  assert.equal((await check('active', 'on')).selected, 'research');
  assert.equal(count(), before + 1);
  assert.deepEqual(calls, Array(5).fill('demo'));
});

test('Jev routing never replays uncertainty, failed calls or cancellation to a backup', async t => {
  fixture(t);
  const {classifiers, classify} = await import('../extensions/lib/classifier.ts');
  const {routeQuestions} = await import('../flow/routing.ts');
  const calls:string[] = [];
  let outcome = 'uncertain';
  const ctx = {modelRegistry:{
    getModelsOfType:(_type:string,provider:string) => [{provider,id:'judge'}, {provider,id:'team/jev-test'}],
    getProviderAuthStatus:()=>({configured:true}),
    async classify(model:{provider:string,id:string}) {
      calls.push(model.provider);
      assert.equal(model.id,'team/jev-test');
      if (outcome === 'failed') throw new Error('offline');
      if (outcome === 'cancel') return {stopReason:'aborted',answers:{}};
      if (outcome === 'malformed') return {stopReason:'stop',answers:{}};
      return {stopReason:'stop',answers:{intent:{type:'choice',choice:'research',confidence:0.1},
        blocker:{type:'choice',choice:'none',confidence:1}}};
    },
  }} as unknown as Parameters<typeof classifiers>[0];
  const run = (signal = new AbortController().signal) => classify(ctx,
    {state:{public_hint:'Inspect the build?'},questions:routeQuestions(false)},signal,'orchestrator');
  assert.deepEqual(classifiers(ctx).map(c=>c.key), ['openrouter/team/jev-test','flant/team/jev-test']);
  await assert.rejects(run(AbortSignal.abort()),{name:'AbortError'});
  assert.equal((await run()).key,'openrouter/team/jev-test');
  outcome = 'malformed';
  await run();
  outcome = 'failed';
  await assert.rejects(run());
  outcome = 'cancel';
  await assert.rejects(run());
  assert.deepEqual(calls,Array(4).fill('openrouter'));
});

test('classifier command saves JSON, preserves options and never falls back from invalid settings', async t => {
  fixture(t);
  const {default:register} = await jiti.import('../extensions/classifier/index.ts');
  const {classifiers, classify} = await import('../extensions/lib/classifier.ts');
  const {configPath, saveClassifier} = await import('../extensions/lib/classifier-config.ts');
  const commands:Commands = {};
  register({on() {},registerCommand:(name:string,cmd:Commands[string])=>commands[name]=cmd});
  const messages:string[]=[];
  const ctx = {ui:{notify:(text:string)=>messages.push(text)},modelRegistry:{
    getModelsOfType:(_type:string,p?:string)=>[
      {provider:'flant',id:'demo/judge'}, {provider:'flant',id:'demo/jev'},
    ].filter(model=>!p || model.provider===p),
    getProviderAuthStatus:()=>({configured:true})
  }} as unknown as Parameters<typeof classifiers>[0];
  const run = (args:string)=>commands.jev.handler(args,ctx);
  const previousHome = process.env.HOME;
  process.env.HOME = process.env.PI_CODING_AGENT_DIR;
  t.after(() => { if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome; });
  assert.equal(classifiers(ctx)[0].key,'flant/demo/jev');
  await saveClassifier({order:['openrouter'],memory:true,threshold:0.7});
  await run('flant/demo/jev');
  assert.deepEqual(JSON.parse(readFileSync(configPath(),'utf8')),{order:['flant/demo/jev'],memory:true,threshold:0.7});
  for (const invalid of ['invalid','flant/demo/judge','llama.cpp/jev','local/jev']) {
    await run(invalid);
    assert.match(messages.at(-1)!,/Unknown classifier/);
    assert.equal(classifiers(ctx)[0].key,'flant/demo/jev');
  }
  await run('auto');
  assert.deepEqual(JSON.parse(readFileSync(configPath(),'utf8')),{order:['openrouter','flant'],memory:true,threshold:0.7});
  await run('pin');
  assert.deepEqual(JSON.parse(readFileSync(configPath(),'utf8')),{order:['flant/demo/jev'],memory:true,threshold:0.7});
  await run('openrouter');
  assert.deepEqual(classifiers(ctx),[]);
  await assert.rejects(classify(ctx,{state:{},questions:{}},new AbortController().signal));
  assert.match(messages.at(-1)!,/\/jev.*\/login openrouter/);
  writeFileSync(configPath(),'{broken');
  await run('auto');
  assert.match(messages.at(-1)!,/Invalid classifier.json/);
  assert.deepEqual(classifiers(ctx),[]);
  assert.equal(readFileSync(configPath(),'utf8'),'{broken');
});

test('reviewed Jev quantile raises only the child tier; unavailable Jev and invalid predictions keep the plan floor', async t => {
  const {cwd} = fixture(t);
  process.env.MANAGED_FLOW = controller;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd, 'ordinal-'));
  const {saveClassifier} = await import('../extensions/lib/classifier-config.ts');
  const ctx = await context(cwd);
  let id = '~typesafe/jev-latest', confidence = 0.99, blockerConfidence = 1, invalid = false;
  const bodies:object[] = [];
  t.mock.method(ctx.modelRegistry,'getModelsOfType',(_type:string,provider:string)=>[{provider,id}]);
  t.mock.method(ctx.modelRegistry,'getProviderAuthStatus',()=>({configured:true}));
  t.mock.method(ctx.modelRegistry,'classify',async (_model:unknown, body:{state:object;questions:object})=>{
    bodies.push(body.state);
    assert.deepEqual(Object.keys(body.questions).sort(),['blocker','intent','ordinal']);
    return {stopReason:'stop',answers:{intent:{type:'choice',choice:'research',confidence},
      blocker:{type:'choice',choice:'none',confidence:blockerConfidence},ordinal:{type:'choice',choice:'medium',confidence:0.1,
        probabilities:{trivial:0,easy:0,medium:0.55,hard:0.2,expert:invalid?1:0.25}}}};
  });
  t.mock.method(globalThis,'fetch',async()=>response(JSON.stringify({conclusion:'ok',sources:['wt'],unknown:[]})));
  async function check(plan:string,overrides:object={},risk_review=false) {
    await saveClassifier({order:['openrouter','flant'],features:{orchestrator:'on'}});
    const jev={mode:'apply',shadow_reviewed:true,allow_public_hint:true,difficulty_quantile:0.8,...overrides};
    writeFileSync(join(home,`${plan}.json`),JSON.stringify({cwd,intent:'research',ambiguous:true,public_hint:'inspect',
      request:'private',bounds:'wt',stop:'definition',files:{wt:'example'},jev,risk_review}));
    const {details}=await tool().execute('id',{plan},undefined,undefined,ctx);
    const {routing}=JSON.parse(readFileSync(join(home,`${plan}.run.json`),'utf8'));
    return {routing,model:details.last_model.model};
  }
  const implicit=await check('implicit',{mode:undefined,difficulty_quantile:undefined,shadow_reviewed:undefined});
  assert.equal(implicit.routing.fallback,'shadow');
  assert.deepEqual(implicit.routing.ordinal,{level:4,quantile:0.8,eligible:true});
  assert.equal(implicit.routing.difficulty,undefined);
  assert.equal(implicit.model,'managed-mock/regular');
  const shadow=await check('preview',{mode:'shadow'});
  assert.equal(shadow.model,'managed-mock/regular');
  assert.equal(shadow.routing.proposed_difficulty,3);
  assert.equal((await check('unreviewed',{shadow_reviewed:false})).routing.fallback,'shadow_required');
  const active=await check('reviewed');
  assert.deepEqual(active.routing.ordinal,{level:4,quantile:0.8,eligible:true});
  assert.equal(active.model,'managed-mock/expert');
  assert.equal(ctx.model.id,'fake');
  confidence=0.4;
  assert.equal((await check('uncertain')).model,'managed-mock/regular');
  confidence=1; blockerConfidence=0.4;
  assert.equal((await check('weak_blocker')).model,'managed-mock/regular');
  blockerConfidence=1; invalid=true;
  assert.equal((await check('malformed')).routing.fallback,'invalid_response');
  invalid=false; id='other';
  const other=await check('other');
  assert.equal(other.routing.fallback,'request_failed');
  assert.equal(other.routing.ordinal,undefined);
  assert.equal(other.model,'managed-mock/regular');
  id='~typesafe/jev-latest';
  assert.equal((await check('risk',{},true)).model,'managed-mock/expert');
  assert.equal((await check('conflict',{rate_difficulty:true})).routing.fallback,'invalid_quantile_policy');
  assert.deepEqual(bodies,Array(8).fill({public_hint:'inspect'}));
});

function task(id:string, role:string, dependsOn:string[] = [], write:string[] = []) {
  return {id,role,dependsOn,write,goal:'inspect '+id};
}

test('automatic research split runs three real SDK sessions, then joins their findings', async t => {
  const {cwd} = fixture(t);
  delete process.env.MANAGED_FLOW;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd,'team-'));
  writeFileSync(join(home,'demo.json'), JSON.stringify({cwd,intent:'research',request:'Inspect the repository',
    bounds:'snapshot',stop:'sources found',files:{a:'sample',b:'other',c:'third',d:'fourth'}}));
  const ctx = await context(cwd);
  const ids = ['A','B','C'];
  const tasks = [...ids.map(id => task(id,'explorer')),task('D','reviewer',ids)];
  const seen:string[] = [];
  let release!: () => void;
  const barrier = new Promise<void>(resolve => release = resolve);
  const timer = setTimeout(release,3000);
  t.after(()=>clearTimeout(timer));
  let parallel = false;
  t.mock.method(globalThis,'fetch',async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const messages = JSON.stringify(body.messages);
    if (messages.includes('role is planner')) return response(JSON.stringify(tasks));
    if (messages.includes('role is research')) {
      assert.match(messages,/finding D/);
      return response(JSON.stringify({conclusion:'ok',sources:['a'],unknown:[]}));
    }
    assert.deepEqual(body.tools.map((v:any)=>v.function.name).sort(),['snapshot_read','snapshot_search']);
    const id = messages.match(/inspect ([ABCD])/)![1];
    if (id !== 'D') {
      seen.push(id);
      if (seen.length === 3) { parallel = true; release(); }
      await barrier;
    } else for (const dep of ids) assert.ok(messages.includes('finding '+dep));
    return response(JSON.stringify({status:'done',summary:'finding '+id}));
  });
  const {details} = await tool().execute('id',{plan:'demo'},undefined,undefined,ctx);
  assert.equal(details.state,'researched');
  assert.equal(parallel,true);
  assert.equal(JSON.parse(readFileSync(join(home,'demo.run.json'),'utf8')).metrics.length,6);
});

test('parallel change: no write tools before approval, worker stages snapshot and tester reads it before real checks',async t=>{
  const {cwd} = fixture(t);
  delete process.env.MANAGED_FLOW;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd,'team-'));
  const seq = JSON.parse(readFileSync(join(data,'sequence.json'),'utf8'));
  writeFileSync(join(home,'wt.json'),JSON.stringify({...JSON.parse(readFileSync(join(data,'wt.json'),'utf8')),parallel:true}));
  const ctx = await context(cwd);
  let approved=false, sawCandidate=false;
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const body=JSON.parse(String(init?.body));
    const messages=JSON.stringify(body.messages);
    if(messages.includes('role is planner')) return response(JSON.stringify(approved ?
      [task('W','worker',[],['wt']),task('T','tester',['W'])] : [task('R','reviewer')]));
    if(messages.includes('role is review.')) return response(JSON.stringify(seq.review));
    const names=body.tools.map((v:any)=>v.function.name);
    const worker=messages.includes('role is worker');
    assert.equal(names.includes('snapshot_write'),approved && worker);
    if(worker && body.messages.length===2) return response(null,'snapshot_write',seq.good.changes[0]);
    if(messages.includes('role is tester')) {
      if(body.messages.length===2) return response(null,'snapshot_read',{path:'wt'});
      sawCandidate=messages.includes('git rev-parse --show-toplevel');
    }
    return response(JSON.stringify({status:'done',summary:'checked'}));
  });
  const records:any[]=[];
  const notes:string[]=[];
  const frames:any[]=[];
  const entry=tool({},{emit(name:string,data:unknown){if(name==='pi-core:flow-progress') frames.push(data);}},e=>records.push(e));
  const advance=async()=> (await entry.execute('id',{plan:'wt'},undefined,undefined,{...ctx,hasUI:true,ui:{notify:(s:string)=>notes.push(s)}})).details;
  const planned=await advance();
  assert.equal(planned.state,'planned');
  execFileSync(process.execPath,[controller,'--operator','wt','approve',planned.approval],{cwd});
  approved=true;
  const result=await advance();
  assert.equal(result.state,'accepted');
  assert.equal(sawCandidate,true);
  assert.ok(frames.some(f=>f.rows.some((r:any)=>r.goal==='inspect T' && r.status==='pending' && r.dependsOn[0]==='W')));
  assert.equal(frames.at(-1).phase,'accepted');
  assert.ok(frames.at(-1).rows.every((r:any)=>r.status==='completed'));
  assert.match(frames.at(-1).spending,/est\./);
  assert.doesNotMatch(JSON.stringify(frames),/git rev-parse|secret-|Your role is/);
  assert.match(notes.at(-1)!, /3 agents · 5 calls .*usage agents/);
  assert.deepEqual(records.map(e=>JSON.parse(e.note).role),['planner','R:reviewer','review','planner','W:worker','W:worker','T:tester','T:tester']);
  assert.equal(new Set(records.map(e=>JSON.parse(e.note).id)).size,6);
  assert.equal(existsSync(join(cwd,'wt')),false);
});

test('a blocked dependency stops the team without starting follow-up work or replaying requests',async t=>{
  const {cwd}=fixture(t);
  delete process.env.MANAGED_FLOW;
  const home=process.env.FLOW_HOME=mkdtempSync(join(cwd,'team-'));
  writeFileSync(join(home,'demo.json'),JSON.stringify({cwd,intent:'research',request:'inspect',parallel:true,
    bounds:'snapshot',stop:'sources found',files:{a:'sample'}}));
  const ctx=await context(cwd);
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>response(JSON.stringify(++calls===1 ?
    [task('A','explorer'),task('B','reviewer',['A'])] : {status:'needs_decision',summary:'Which target?'})));
  for(let i=0;i<2;i++) {
    const {details}=await tool().execute('id',{plan:'demo'},undefined,undefined,ctx);
    assert.equal(details.state,'needs_decision');
    assert.deepEqual(details.questions,['Which target?']);
  }
  assert.equal(calls,2);
});


test('chat review: real Pi delegates a completed diff without a plan, shell replay or inherited history', async t => {
  const {cwd, calls} = fixture(t);
  const {runtime} = await context(cwd);
  const agentDir = sdk.getAgentDir(), settingsManager = sdk.SettingsManager.inMemory({cacheWarming:'off', retry:{enabled:false}});
  const frames:any[] = [];
  let runs = 0;
  const resourceLoader = new sdk.DefaultResourceLoader({cwd, agentDir, settingsManager, noExtensions:true,
    noSkills:true, noThemes:true, noPromptTemplates:true, noContextFiles:true,
    additionalExtensionPaths:[join(import.meta.dirname,'../extensions/orchestrator/index.ts')],
    disabledBuiltinExtensions:['mcp','llama','codemode'], extensionFactories:[pi => {
      pi.events.on('pi-core:flow-progress', frame => frames.push(frame));
      pi.registerTool({name:'bash',label:'Fixture',description:'Fixture only',parameters:{type:'object',properties:{command:{type:'string'}}},
        async execute() { runs++; return {content:[{type:'text',text:'diff --git a/parser b/parser\n+fixture-change'}],details:{private:'hidden-details'}}; }});
    }]});
  await resourceLoader.reload();
  const {session} = await sdk.createAgentSession({cwd, agentDir, settingsManager, resourceLoader, model, modelRuntime:runtime,
    tools:['bash','delegate'], sessionManager:sdk.SessionManager.inMemory(cwd)});
  t.after(()=>session.dispose());
  const command = 'glab mr diff 969';
  const parent:string[] = [], children:string[] = [];
  t.mock.method(globalThis,'fetch',async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const messages = JSON.stringify(body.messages);
    if (body.model === 'fake') {
      parent.push(messages);
      if (parent.length === 1) return response(null,'bash',{command});
      if (parent.length === 2) return response(null,'delegate',{context:'Review parser',commands:[command],tasks:[
        {id:'A',role:'reviewer',goal:'Check logic'}, {id:'B',role:'tester',goal:'Check coverage'},
        {id:'C',role:'explorer',goal:'Compare evidence',dependsOn:['A','B']},
      ]});
      return response('review finished');
    }
    children.push(messages);
    assert.deepEqual(body.tools.map((v:any)=>v.function.name).sort(),['snapshot_read','snapshot_search']);
    if (!messages.includes('fixture-change')) return response(null,'snapshot_read',{path:'result-1.txt'});
    return response(JSON.stringify({status:'done',summary:messages.includes('Check logic')?'logic report':'coverage report'}));
  });
  await session.prompt('Review MR 969. Private parent note.');
  assert.match(parent[0],/Delegate independent review checks/);
  assert.match(parent[0],/ask the same agent to clarify only\. Do not repeat work/);
  const result = session.messages.find(m => m.role === 'toolResult' && m.toolName === 'delegate');
  assert.equal(result?.details?.state,'completed',JSON.stringify(result));
  assert.equal(result.details.findings.length,3);
  assert.equal(runs,1);
  assert.equal(children.length,6);
  assert.doesNotMatch(JSON.stringify(children),/Private parent|hidden-details|PRIVATE CONTEXT/);
  assert.ok(children.some(m => m.includes('Compare evidence') && m.includes('logic report') && m.includes('coverage report')));
  assert.ok(parent.at(-1)?.includes('logic report'));
  assert.equal(frames.at(-1).phase,'completed');
  assert.ok(frames.at(-1).spending);
  assert.equal(session.sessionManager.getBranch().filter(e=>e.type==='usage' && e.kind==='pi-core:agent:v1').length,6);
  assert.deepEqual(calls(),[]);
});


test('delegate refuses stale, failed and oversized attachments and unsafe graphs before dispatch', async t => {
  const {cwd} = fixture(t);
  const ctx = await context(cwd);
  const command = 'glab mr diff 969';
  const call = {role:'assistant',content:[{type:'toolCall',name:'bash',id:'cmd',arguments:{command}}]};
  const result = {role:'toolResult',toolName:'bash',toolCallId:'cmd',content:[{type:'text',text:'old'}]};
  const params = {context:'Review',commands:[command],tasks:[{id:'A',role:'reviewer',goal:'Check logic'}]};
  let delegate:any;
  const commands:Commands = {};
  orchestrator({registerCommand:(name,command)=>commands[name]=command,registerTool:tool=>{if(tool.name==='delegate') delegate=tool;}});
  const run = (messages:object[], args:object=params) => delegate.execute('id',args,undefined,undefined,{
    ...ctx,sessionManager:{...ctx.sessionManager,getBranch:()=>messages.map(message=>({type:'message',message}))},
  });
  const fetch = t.mock.method(globalThis,'fetch',async()=>{throw new Error('unexpected dispatch')});
  await assert.rejects(run([call,result,{role:'user'}]),/bash result 1 since the latest user message.*No agents started.*source:.*base,head.*source:.*mr:IID/);
  for (const messages of [[call,result,call,{...result,isError:true}],
    [call,{...result,content:[{type:'text',text:'a'.repeat(65537)}]}], [call,{...result,toolCallId:'other'}]]) {
    await assert.rejects(run(messages),/bash result/);
  }
  await assert.rejects(run([],{...params,tasks:[task('W','worker',[],['parser'])]}),/worktree HEAD only/);
  await assert.rejects(run([],{context:'edit',tasks:[task('W','worker')]}),/write assignment/);
  await assert.rejects(run([],{...params,tasks:[task('A','reviewer',['A'])]}),/cycle/);
  await commands['agents'].handler('gpt',{...ctx,ui:{notify(){}}});
  await assert.rejects(run([call,result]),/subscription/);
  assert.equal(fetch.mock.callCount(),0);
});


test('preset builder saves on confirmation, edits, cancels and removes only user ladders', async t => {
  const {cwd} = fixture(t);
  const ctx = await context(cwd);
  const path = join(sdk.getAgentDir(),'flow-presets.json');
  const commands:Commands = {};
  tool(commands);
  const registry = {getAvailable:()=>[model,{...model,provider:'other',id:'path/large'}]};
  const run = async (args:string, answers:string[], confirm:boolean) => {
    const notices:string[] = [];
    await commands['agents'].handler(args,{...ctx,modelRegistry:registry,ui:{
      notify:(m:string)=>notices.push(m), input:async()=>answers.shift(), confirm:async()=>confirm,
      select:async (_title:string, options:string[])=>{const answer=answers.shift()!;assert.ok(options.includes(answer),answer);return answer;},
    }});
    assert.deepEqual(answers,[],notices.join(' '));
    return notices.join(' ');
  };
  const create = ['pair','2',model.provider,'fake','other','path/large','Custom thresholds','2,5'];
  await run('new',[...create],false);
  assert.equal(existsSync(path),false);
  assert.match(await run('new',create,true),/new plans: pair/);
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')).pair,[{model:'managed-mock/fake',from:0},{model:'other/path/large',from:2.5}]);
  await run('edit',['pair','2','Keep managed-mock/fake','Keep other/path/large','Automatic'],true);
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')).pair,['managed-mock/fake','other/path/large']);
  await run('delete',['pair'],true);
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),{});
});

test('custom ladder routes SDK children across providers for chat and named plans without fallback or parent changes',async t=>{
  const {cwd} = fixture(t);
  delete process.env.MANAGED_FLOW;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd,'mix-'));
  const ctx = await context(cwd);
  ctx.runtime.registerProvider('other',{...provider,models:[{...model,provider:'other',id:'path/cheap'}]});
  mkdirSync(sdk.getAgentDir(),{recursive:true});
  const path = join(sdk.getAgentDir(),'flow-presets.json');
  writeFileSync(path,JSON.stringify({pair:['other/path/cheap','managed-mock/expert']}));
  const commands:Commands = {}, tools:any = {};
  orchestrator({registerCommand:(name,c)=>commands[name]=c,registerTool:tool=>tools[tool.name]=tool});
  await commands['agents'].handler('pair',{...ctx,ui:{notify(){}}});
  const requests:string[] = [];
  t.mock.method(globalThis,'fetch',async (_url, init)=>{
    const body = JSON.parse(String(init?.body));
    requests.push(body.model);
    return response(JSON.stringify(body.tools?.length ? {status:'done',summary:'ok'} : {conclusion:'ok',sources:['a'],unknown:[]}));
  });
  const args = {context:'Review',tasks:[{id:'A',role:'explorer',goal:'lookup'},{id:'B',role:'reviewer',goal:'security'}]};
  const run = () => tools.delegate.execute('id',args,undefined,undefined,ctx);
  assert.equal((await run()).details.state,'completed');
  assert.deepEqual(requests.sort(),['expert','path/cheap']);
  writeFileSync(join(home,'demo.json'),JSON.stringify({cwd,intent:'research',request:'lookup',bounds:'snapshot',stop:'sources found',files:{a:'text'}}));
  const {details} = await tools.orchestrate.execute('id',{plan:'demo'},undefined,undefined,ctx);
  assert.equal(details.state,'researched');
  assert.equal(details.last_model.model,'other/path/cheap');
  assert.equal(ctx.model.id,'fake');
  writeFileSync(path,JSON.stringify({pair:['other/missing','managed-mock/expert']}));
  args.tasks.pop();
  assert.equal((await run()).details.state,'blocked');
  assert.equal(requests.length,3);
});


test('agents menu, presets and concurrency settings stay local to each session', async t=>{
  const {cwd} = fixture(t);
  const commands:Commands = {};
  tool(commands);
  assert.deepEqual(Object.keys(commands),['agents']);
  const replies=['Presets','gpt','Settings','1'];
  const notices:string[] = [];
  const ctx = {cwd,hasUI:true,model,sessionManager:{getSessionId:()=>cwd},ui:{
    select:async (_title:string, options:string[])=>{const value=replies.shift()!;assert.ok(options.includes(value));return value;},
    notify:(message:string)=>notices.push(message),
  }};
  await commands.agents.handler('',ctx);
  await commands.agents.handler('',ctx);
  assert.deepEqual(replies,[]);
  await commands.agents.handler('status',ctx);
  assert.match(notices.at(-1)!,/Preset: gpt .*Concurrency: 1/);
  await commands.agents.handler('status',{...ctx,sessionManager:{getSessionId:()=>cwd+'-other'}});
  assert.match(notices.at(-1)!,/Preset: current .*Concurrency: 3/);
});


test('agents usage opens the existing report without an extra model call', async t=>{
  const {cwd,calls} = fixture(t);
  const commands:Commands = {}, messages:any[] = [];
  orchestrator({registerCommand:(name,c)=>commands[name]=c,registerTool(){},sendMessage:(message,options)=>messages.push({message,options})});
  await commands.agents.handler('usage',{cwd,hasUI:false,sessionManager:{getSessionId:()=>cwd,getBranch:()=>[]},
    ui:{notify:(text:string)=>assert.fail(text)}});
  assert.match(messages[0].message.content,/Agents · current branch/);
  assert.equal(messages[0].options.triggerTurn,false);
  assert.deepEqual(calls(),[]);
});

test('delegate reserves a tool-free final turn after six snapshot reads without replay', async t => {
  const {cwd} = fixture(t);
  const ctx = await context(cwd);
  const frames:any[] = [], tools:any = {};
  orchestrator({registerCommand(){},registerTool:tool=>tools[tool.name]=tool, events:{emit:(name,frame)=>{if(name==='pi-core:flow-progress') frames.push(frame);}}});
  const counts:number[] = [];
  t.mock.method(globalThis,'fetch',async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    counts.push(body.tools?.length ?? 0);
    if (counts.length <= 6) return response(null,'snapshot_search',{query:'fixture'});
    return response(JSON.stringify({status:'done',summary:'checked'}));
  });
  const result = await tools.delegate.execute('id',{context:'fixture',tasks:[{id:'review',role:'reviewer',goal:'Check logic'}]},undefined,undefined,ctx);
  assert.deepEqual(counts,[2,2,2,2,2,2,0]);
  assert.equal(result.details.state,'completed');
  assert.ok(frames.at(-1).rows[0].model);
});


test('one-model presets save and edit without asking for thresholds', async t => {
  const {cwd} = fixture(t);
  const commands: Commands = {};
  tool(commands);
  const answers = ['solo','1',model.provider,'fake','solo','1',model.provider,'light'];
  const ctx = {cwd, sessionManager:{getSessionId:()=>cwd}, modelRegistry:{getAvailable:()=>provider.models}, ui:{
    input:async()=>answers.shift(), confirm:async()=>true, notify(){},
    select:async (_title:string, options:string[])=>{const answer=answers.shift()!; assert.ok(options.includes(answer)); return answer;},
  }};
  const saved = () => JSON.parse(readFileSync(join(sdk.getAgentDir(),'flow-presets.json'),'utf8'));
  await commands.agents.handler('new',ctx);
  assert.deepEqual(saved(),{solo:['managed-mock/fake']});
  await commands.agents.handler('edit',ctx);
  assert.deepEqual(saved(),{solo:['managed-mock/light']});
  assert.deepEqual(answers,[]);
});

test('agents model pins one exact model for delegation and new plans in this session only', async t => {
  const {cwd} = fixture(t);
  process.env.MANAGED_FLOW = controller;
  const home = process.env.FLOW_HOME = mkdtempSync(join(cwd,'direct-'));
  const ctx = await context(cwd);
  const child = {...model,provider:'other',id:'path/only'};
  ctx.runtime.registerProvider('other',{...provider,models:[child]});
  const commands:any = {}, tools:any = {}, notices:string[] = [];
  orchestrator({registerCommand:(name,c)=>commands[name]=c,registerTool:tool=>tools[tool.name]=tool});
  assert.ok(commands.agents.getArgumentCompletions('mo').some(c=>c.value==='model'));
  const answers = ['other','path/only'];
  let confirm = true;
  const interactive = {...ctx,hasUI:true,ui:{
    notify:(message:string)=>notices.push(message), confirm:async()=>confirm,
    select:async (_title:string, options:string[])=>{const answer=answers.shift()!; assert.ok(options.includes(answer),answer); return answer;},
  }};
  const command = (args:string) => commands.agents.handler(args,interactive);
  await command('model');
  assert.match(notices.at(-1)!,/other\/path\/only/);
  assert.deepEqual(answers,[]);
  confirm = false;
  await command('model managed-mock/fake');
  await command('model other/missing');
  assert.match(notices.at(-1)!,/Unavailable model/);
  await command('status');
  assert.match(notices.at(-1)!,/other\/path\/only/);
  await commands.agents.handler('status',{...interactive,sessionManager:{getSessionId:()=>cwd+'-other'}});
  assert.match(notices.at(-1)!,/Preset: current/);
  const requests:string[] = [];
  t.mock.method(globalThis,'fetch',async (_url, init)=>{
    const body = JSON.parse(String(init?.body));
    requests.push(body.model);
    return response(JSON.stringify(body.tools?.length ? {status:'done',summary:'ok'} : {conclusion:'ok',sources:['a'],unknown:[]}));
  });
  const args = {context:'Review',tasks:[{id:'A',role:'explorer',goal:'lookup'},{id:'B',role:'reviewer',goal:'security'}]};
  const delegate = () => tools.delegate.execute('id',args,undefined,undefined,ctx);
  assert.equal((await delegate()).details.state,'completed');
  const run = async (plan:string, model_preset?:string) => {
    writeFileSync(join(home,plan+'.json'),JSON.stringify({cwd,model_preset,intent:'research',request:'lookup',bounds:'snapshot',stop:'sources found',files:{a:'text'}}));
    return (await tools.orchestrate.execute('id',{plan},undefined,undefined,ctx)).details;
  };
  assert.equal((await run('direct')).last_model.model,'other/path/only');
  assert.deepEqual(requests,['path/only','path/only','path/only']);
  assert.equal((await run('override','current')).state,'researched');
  assert.notEqual(requests.at(-1),'path/only');
  confirm = true;
  await command('model managed-mock/fake');
  await delegate();
  assert.deepEqual(requests.slice(4),['fake','fake']);
  assert.equal(ctx.model.id,'fake');
  assert.equal(process.env.FLOW_PRESET,'current');
  assert.equal(existsSync(join(sdk.getAgentDir(),'flow-presets.json')),false);
});

test('a persisted session route cannot authorize a different provider, ID or billing mode', async t => {
  const {cwd} = fixture(t);
  const {runStage} = await jiti.import('../extensions/orchestrator/index.ts');
  const stage = {customPreset:'@session',difficulty:1,provider:'other',provider_model:'path/only',role:'worker',prompt:'inspect',seconds:5};
  const ctx = {cwd,model,modelRegistry:{find:()=>model}};
  const selection = {name:'@session',model:'other/path/only'};
  await assert.rejects(runStage(ctx,stage),/no longer available/);
  for (const change of [{provider:'managed-mock'},{provider_model:'fake'},{subscription_model:'path/only'}]) {
    await assert.rejects(runStage(ctx,{...stage,...change},undefined,[],undefined,selection),/preset changed/);
  }
  await assert.rejects(runStage(ctx,stage,undefined,[],undefined,selection),/Missing preset model/);
});


test('delegate uses the private Pi log, not its preview or an arbitrary path',async t=>{
  const {prepareDelegation} = await jiti.import('../extensions/orchestrator/delegate.ts');
  const name = () => join(tmpdir(),'pi-bash-'+randomBytes(8).toString('hex')+'.log');
  const path = name(), link = name();
  t.after(()=>{rmSync(link,{force:true});rmSync(path,{force:true});});
  const full = 'head\n'+'abcd\n'.repeat(50000)+'middle-evidence\n'+'last\n'.repeat(9000);
  writeFileSync(path,full,{mode:0o600,flag:'wx'});
  symlinkSync(path,link);
  const command = 'glab mr diff 685';
  const args = {context:'Review',commands:[command],tasks:[{id:'A',role:'reviewer',goal:'Check logic'}]};
  const call = {role:'assistant',content:[{type:'toolCall',name:'bash',id:'cmd',arguments:{command}}]};
  const truncation={truncated:true,content:'last',totalBytes:Buffer.byteLength(full)};
  const run = (log=path,extra={})=>{
    const result={role:'toolResult',toolName:'bash',toolCallId:'cmd',timestamp:Date.now(),content:[{type:'text',text:'last\nFull output: '+log}],details:{truncation,fullOutputPath:log,...extra}};
    return prepareDelegation({sessionManager:{getBranch:()=>[call,result].map(message=>({type:'message',message}))}},args);
  };
  const {files,brief}=run();
  assert.equal(files['result-1.txt'],full);
  assert.doesNotMatch(brief,/middle-evidence|pi-bash/);
  for(const log of [link,name(),'/etc/passwd']) assert.throws(()=>run(log),/incomplete/);
  for(const extra of [{partial:true},{truncation:{...truncation,totalBytes:8}},{truncation:{...truncation,content:'last!'}}]) assert.throws(()=>run(path,extra),/incomplete/);
});

test('delegate keeps independent findings, allows one scoped continuation and does not replay completed work',async t=>{
  const {cwd}=fixture(t);
  const tools:any={},frames:any[]=[];
  orchestrator({registerCommand(){},registerTool:tool=>tools[tool.name]=tool,events:{emit:(name,frame)=>{if(name==='pi-core:flow-progress')frames.push(frame)}}});
  const messages:any[]=[];
  const ctx=await context(cwd);
  Object.assign(ctx.sessionManager,{getBranch:()=>messages.map(message=>({type:'message',message}))});
  const args={context:'Review',tasks:[{id:'logic',role:'reviewer',goal:'Check logic'},{id:'tests',role:'tester',goal:'Check coverage'},{id:'join',role:'explorer',goal:'Summarize',dependsOn:['logic','tests']}]};
  const counts:string[]=[];
  t.mock.method(globalThis,'fetch',async (_url, init)=>{
    const body=JSON.parse(String(init?.body));
    const text=JSON.stringify(body.messages);
    if(text.includes('Check logic')) {counts.push('logic');return response(JSON.stringify({status:'done',summary:'logic ok'}));}
    if(text.includes('\\"goal\\":\\"Summarize\\"')) {counts.push('join');assert.match(text,/logic ok/);assert.match(text,/coverage ok/);return response(JSON.stringify({status:'done',summary:'combined'}));}
    counts.push('tests');
    if(!text.includes('result-1.txt')) return response(JSON.stringify({status:'blocked',summary:'missing tests',required:'test list'}));
    if(!text.includes('fixture-evidence')) return response(null,'snapshot_read',{path:'result-1.txt'});
    return response(JSON.stringify({status:'done',summary:'coverage ok'}));
  });
  const run=(id:string,input:any)=>tools.delegate.execute(id,input,undefined,undefined,ctx);
  const {details:first}=await run('first',args);
  assert.equal(first.state,'partial');
  assert.equal(first.findings[0].id,'logic');
  assert.equal(first.issues[0].required,'test list');
  assert.equal(first.issues[1].status,'skipped');
  assert.ok(first.resume);
  messages.push({role:'toolResult',toolName:'delegate',toolCallId:'first',details:first});
  const input={resume:first.resume,context:'Added tests',tasks:[],commands:['list tests']};
  await assert.rejects(run('bad',{...input,commands:[]}),/New evidence/);
  messages.push({role:'user'});
  await assert.rejects(run('bad',input),/outside original/);
  messages.pop();
  messages.push({role:'assistant',content:[{type:'toolCall',name:'bash',id:'b',arguments:{command:'list tests'}}]},
    {role:'toolResult',toolName:'bash',toolCallId:'b',content:[{type:'text',text:'fixture-evidence'}]});
  const {details:last}=await run('second',input);
  assert.equal(last.state,'completed');
  assert.equal(last.findings.length,3);
  assert.equal(last.resume,undefined);
  assert.equal(counts.filter(v=>v==='logic').length,1);
  assert.equal(counts.filter(v=>v==='join').length,1);
  assert.equal(frames.at(-1).rows.filter(r=>r.status==='completed').length,3);
  await assert.rejects(run('third',input),/Invalid or expired/);
});

test('delegate exposes committed scoped sources to Pi and rejects a redundant continuation',async t=>{
  const {cwd}=fixture(t);
  const git=(...args:string[])=>execFileSync('git',args,{cwd,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
  git('init','-q');
  mkdirSync(join(cwd,'src'));
  writeFileSync(join(cwd,'src/a.ts'),'const committed = 42;');
  git('add','src');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','base');
  writeFileSync(join(cwd,'src/a.ts'),'dirty edit');
  const tools:any={},messages:any[]=[];
  orchestrator({registerCommand(){},registerTool:tool=>tools[tool.name]=tool});
  const ctx=await context(cwd);
  Object.assign(ctx.sessionManager,{getBranch:()=>messages.map(message=>({type:'message',message}))});
  let calls=0;
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const body=JSON.parse(String(init?.body));
    const text=JSON.stringify(body.messages);
    assert.doesNotMatch(text,/dirty edit/);
    if(++calls===1) {
      assert.match(JSON.stringify(body.tools),/repo_read/);
      assert.doesNotMatch(text,/const committed/);
      return response(null,'repo_read',{path:'src/a.ts'});
    }
    assert.match(text,/const committed = 42/);
    return response(JSON.stringify({status:'blocked',summary:'need tests',required:'test files'}));
  });
  const run=(input:any)=>tools.delegate.execute('first',input,undefined,undefined,ctx);
  const {details}=await run({context:'Review',paths:['src'],tasks:[{id:'review',role:'reviewer',goal:'Read src/a.ts'}]});
  assert.ok(details.resume);
  messages.push({role:'toolResult',toolName:'delegate',toolCallId:'first',details});
  await assert.rejects(run({resume:details.resume,context:'Same source',tasks:[],paths:['src/a.ts']}),/No new evidence/);
  assert.equal(calls,2);
});

test('Pi delegates a local patch without inserting its body in the prompt; validates quotes and tracks work',async t=>{
  const {cwd}=fixture(t);
  const git=(...args:string[])=>execFileSync('git',args,{cwd,encoding:'utf8',env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}}).trim();
  git('init','-q');
  function revision(value:string) {
    writeFileSync(join(cwd,'app.ts'),value+'\n');
    git('add','app.ts');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
    return git('rev-parse','HEAD');
  }
  const base=revision('before()'),head=revision('uniqueAfter()');
  const tools:any={},frames:any[]=[];
  orchestrator({registerCommand(){},registerTool:tool=>tools[tool.name]=tool,events:{emit:(_,frame)=>frames.push(frame)}});
  const ctx=await context(cwd);
  const tasks=[{id:'one',role:'reviewer',goal:'Check logic'}];
  const run=(source:object)=>tools.delegate.execute('id',{context:'Review',source,tasks},undefined,undefined,ctx);
  await assert.rejects(run({mr:42}),/not approved/);
  let calls=0;
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const text=JSON.stringify(JSON.parse(String(init?.body)).messages);
    if (++calls===1) {
      assert.match(text,/app.ts/);
      assert.doesNotMatch(text,/uniqueAfter/);
      return response(null,'snapshot_read',{path:'diff.patch'});
    }
    assert.match(text,/uniqueAfter/);
    return response(JSON.stringify({status:'done',summary:'checked',reviewed:['app.ts'],observations:[{
      file:'app.ts',line:1,severity:'low',problem:'Return value',evidence:'uniqueAfter()',recommendation:'Handle it'}]}));
  });
  const {details}=await run({base,head});
  assert.equal(details.state,'completed',JSON.stringify(details));
  assert.equal(details.revision,head);
  assert.equal(details.review.observations.length,1);
  assert.deepEqual(details.review.unreviewed,[]);
  assert.equal(details.budget.used,28);
  assert.deepEqual(frames.at(-1).rows[0].filesRead,['diff.patch']);
  assert.equal(frames.at(-1).rows[0].tokens,28);
});

test('interactive cancel signal affects only the matching delegate run and agent',async t=>{
  const {cwd}=fixture(t);
  const tools:any={},frames:any[]=[];
  let cancel:any;
  orchestrator({registerCommand(){},registerTool:tool=>tools[tool.name]=tool,events:{on:(name,fn)=>{if(name==='pi-core:flow-cancel')cancel=fn;},emit:(_,frame)=>frames.push(frame)}});
  const ctx=await context(cwd);
  const tasks=['stop','keep'].map(id=>({id,role:'reviewer',goal:'Check '+id}));
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const text=JSON.stringify(JSON.parse(String(init?.body)).messages);
    const {session,started}=frames.at(-1);
    cancel({session,started:started-1,id:'keep'});
    if(text.includes('Check stop')) cancel({session,started,id:'stop'});
    return response(JSON.stringify({status:'done',summary:'result'}));
  });
  const {details}=await tools.delegate.execute('id',{context:'Review',tasks},undefined,undefined,ctx);
  assert.equal(details.state,'partial');
  assert.equal(details.findings[0].id,'keep');
  assert.equal(details.issues[0].status,'cancelled');
});

test('SDK escalates one step on explicit skill gap with shared token accounting, not on model failure',async t=>{
  const {cwd}=fixture(t),ctx=await context(cwd);
  mkdirSync(sdk.getAgentDir(),{recursive:true});
  writeFileSync(join(sdk.getAgentDir(),'flow-presets.json'),JSON.stringify({pair:['managed-mock/light','managed-mock/expert']}));
  const commands:Commands={},tools:any={};
  orchestrator({registerCommand:(name,c)=>commands[name]=c,registerTool:tool=>tools[tool.name]=tool});
  await commands.agents.handler('pair',{...ctx,ui:{notify(){}}});
  const requests:string[]=[];
  t.mock.method(globalThis,'fetch',async (_url, init)=>{
    const body=JSON.parse(String(init?.body));
    requests.push(body.model);
    if(requests.length>2) throw new Error('offline');
    if(body.model==='light') return response(JSON.stringify({status:'insufficient_skill',summary:'partial progress'}));
    assert.match(JSON.stringify(body.messages),/partial progress/);
    return response(JSON.stringify({status:'done',summary:'finished'}));
  });
  const run=()=>tools.delegate.execute('id',{context:'Read',tasks:[{id:'one',role:'explorer',goal:'lookup'}]},undefined,undefined,ctx);
  const {details}=await run();
  assert.equal(details.state,'completed');
  assert.equal(details.budget.used,28);
  assert.equal((await run()).details.state,'blocked');
  assert.deepEqual(requests,['light','expert','light']);
});

test('subscription cache reads count in the panel, not the work limit; new calls get a fresh budget', async t=>{
  const {cwd}=fixture(t),ctx=await context(cwd);
  const tools:any={},frames:any[]=[];
  orchestrator({registerCommand(){},registerTool:tool=>tools[tool.name]=tool,events:{emit:(_,frame)=>frames.push(frame)}});
  let subscribed=false;
  t.mock.method(ctx.modelRegistry,'isUsingOAuth',()=>subscribed);
  t.mock.method(globalThis,'fetch',async ()=>{
    const res=response(JSON.stringify({status:'done',summary:'checked'}));
    const stream=(await res.text()).replace('"prompt_tokens":11','"prompt_tokens":33000')
      .replace('"cached_tokens":4','"cached_tokens":32000').replace('"total_tokens":14','"total_tokens":33003');
    return new Response(stream,{headers:res.headers});
  });
  const run=()=>tools.delegate.execute('id',{context:'Read',tasks:[{id:'one',role:'explorer',goal:'lookup'}]},undefined,undefined,ctx);
  assert.equal((await run()).details.budget.exhausted,true);
  subscribed=true;
  const {details}=await run();
  assert.equal(details.state,'completed',JSON.stringify(details));
  assert.equal(details.budget.used,1003);
  assert.equal(details.budget.excludedCacheRead,32000);
  assert.equal(frames.at(-1).rows[0].tokens,33003);
});

test('reported token budget stops the next SDK turn even with tool turns left',async t=>{
  const {cwd}=fixture(t),ctx=await context(cwd);
  const tools:any={};
  orchestrator({registerCommand(){},registerTool:tool=>tools[tool.name]=tool});
  const fetch=t.mock.method(globalThis,'fetch',async ()=>{
    const res=response(null,'snapshot_search',{query:'fixture'});
    return new Response((await res.text()).replace('"prompt_tokens":11','"prompt_tokens":33000').replace('"total_tokens":14','"total_tokens":33003'),{headers:res.headers});
  });
  const {details}=await tools.delegate.execute('id',{context:'Read',tasks:[{id:'one',role:'explorer',goal:'lookup'}]},undefined,undefined,ctx);
  assert.equal(details.state,'blocked');
  assert.equal(details.reason,'Team token budget reached');
  assert.equal(details.budget.exhausted,true);
  assert.match(details.nextStep,/fresh budget/);
  assert.equal(fetch.mock.callCount(),1);
});


test('chat workers stage scoped edits for a dependent reviewer, then apply and run separately approved tests',async t=>{
  const {cwd}=fixture(t);
  const git=(...args:string[])=>execFileSync('git',args,{cwd,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
  git('init','-q');
  const app=join(cwd,'app.mjs'), check=join(cwd,'test/app.test.mjs');
  writeFileSync(app,'export const answer = 0;\n');
  git('add','app.mjs');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','base');
  const tools:any={},frames:any[]=[];
  orchestrator({registerCommand(){},registerTool:tool=>tools[tool.name]=tool,events:{emit:(_,frame)=>frames.push(frame)}});
  const ctx=await context(cwd);
  const input={context:'Fix the answer',tasks:[{id:'W',role:'worker',goal:'Fix answer and add coverage',write:['app.mjs','test/app.test.mjs']},
    {id:'R',role:'reviewer',goal:'Inspect staged files',dependsOn:['W']}],checks:['node --test test/app.test.mjs']};
  const run=()=>tools.delegate.execute('first',input,undefined,undefined,ctx);
  let calls=0, blocked=true, approved=false;
  const approvals:string[]=[];
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const body=JSON.parse(String(init?.body)), names=body.tools.map(v=>v.function.name);
    assert.equal(readFileSync(app,'utf8'),'export const answer = 0;\n');
    assert.ok(!existsSync(check));
    assert.ok(!names.includes('bash') && !names.includes('write') && !names.includes('codemode'));
    if (names.includes('snapshot_write')) {
      switch (calls++) {
        case 0: return response(null,'snapshot_read',{path:'app.mjs'});
        case 1: return response(null,'snapshot_edit',{path:'app.mjs',oldText:'= 0;',newText:'= 42;'});
        case 2: return response(null,'snapshot_write',{path:'test/app.test.mjs',content:"import {answer} from '../app.mjs'; if(answer!==42) throw Error('incorrect');"});
        default:return response(JSON.stringify({status:'done',summary:'answer changed'}));
      }
    }
    assert.ok(!names.includes('snapshot_edit'));
    if (calls++===4) return response(null,'snapshot_read',{path:'app.mjs'});
    assert.match(JSON.stringify(body.messages),/export const answer = 42/);
    return response(JSON.stringify({status:blocked?'needs_decision':'done',summary:'reviewed candidate'}));
  });
  await assert.rejects(run(),/interactive approval/);
  Object.assign(ctx,{hasUI:true,ui:{notify(){},confirm:async(title:string,message:string)=>{
    approvals.push(title);assert.match(message,/app.mjs/);return approved;
  }}});
  await assert.rejects(run(),/not approved/);
  assert.equal(calls,0);
  approved=true;
  const blockedRun=await run();
  assert.equal(blockedRun.details.state,'needs_decision',JSON.stringify(blockedRun.details));
  assert.deepEqual(blockedRun.details.implementation.applied,[]);
  assert.equal(blockedRun.details.resume,undefined);
  assert.equal(readFileSync(app,'utf8'),'export const answer = 0;\n');
  assert.ok(!existsSync(check));
  blocked=false;calls=0;
  const {details}=await run();
  assert.equal(details.state,'completed',JSON.stringify(details));
  assert.equal(calls,6);
  assert.deepEqual(details.implementation.applied,input.tasks[0].write);
  assert.equal(details.implementation.checks[0].ok,true);
  assert.equal(readFileSync(app,'utf8'),'export const answer = 42;\n');
  assert.equal(frames.at(-1).phase,'completed');
  assert.equal(approvals.length,4);
  assert.match(approvals.at(-1)!,/Run tests/);
  await assert.rejects(run(),/Dirty|untracked/);
});

test('native delegation: no batch prompt for real edits, tester shell and read-only review; decisions return to parent',async t=>{
  const {cwd}=fixture(t);
  const git=(...args:string[])=>execFileSync('git',args,{cwd,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
  git('init','-q');
  git('add','AGENTS.md');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','base');
  const tools:any={};
  orchestrator({registerCommand(){},registerTool:tool=>tools[tool.name]=tool,events:{emit(){}}});
  const ctx=await context(cwd);
  const input={context:'Check a local change',access:{},tasks:[
    {id:'W',role:'worker',goal:'Write a script'},
    {id:'T',role:'tester',goal:'Execute the script',dependsOn:['W']},
    {id:'R',role:'reviewer',goal:'Inspect the live script',dependsOn:['T']},
    {id:'E',role:'explorer',goal:'Check for missing information',brief:{acceptance:'Identify the missing environment'},dependsOn:['R']},
    {id:'B',role:'tester',goal:'Do not run before a decision',dependsOn:['E']},
    {id:'I',role:'explorer',goal:'Continue independently'},
  ]};
  const run=(args=input)=>tools.delegate.execute('live',args,undefined,undefined,ctx);
  const seen:string[][]=[], messages:string[]=[];
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const body=JSON.parse(String(init?.body));
    seen.push(body.tools?.map(v=>v.function.name)??[]);
    messages.push(JSON.stringify(body.messages));
    switch(seen.length){
      case 1:return response(null,'write',{path:'live.mjs',content:"console.log('ran local script')"});
      case 3:return response(null,'bash',{command:'node live.mjs'});
      case 5:return response(null,'read',{path:'live.mjs'});
      case 7:return response(JSON.stringify({status:'needs_decision',summary:'No scope',required:'Confirm the target environment'}));
      default:return response(JSON.stringify({status:'done',summary:'verified step '+seen.length}));
    }
  });
  await assert.rejects(run(),/interactive session/);
  let approvals=0;
  Object.assign(ctx,{isProjectTrusted:()=>true,hasUI:true,mode:'tui',ui:{notify(){},confirm:async()=>{approvals++;return false;}}});
  await assert.rejects(run({...input,checks:['go test ./a']}),/Native delegation/);
  Object.assign(ctx.sessionManager,{getBranch:()=>[]});
  await assert.rejects(run({...input,access:{infrastructure:'staging'}}),/No matching user instruction/);
  assert.equal(seen.length,0);
  const {details}=await run();
  assert.equal(approvals,0);
  assert.equal(details.state,'needs_decision',JSON.stringify({details,seen}));
  assert.deepEqual(details.native.requests,[{id:'E',request:'Confirm the target environment'}]);
  assert.equal(typeof details.resume,'string');
  assert.equal(details.issues.find(i=>i.id==='B').status,'skipped');
  assert.deepEqual(details.findings.map(f=>f.id),['W','T','R','I']);
  assert.equal(seen.length,8);
  assert.equal(readFileSync(join(cwd,'live.mjs'),'utf8'),"console.log('ran local script')");
  assert.match(messages[3],/ran local script/);
  assert.match(messages[5],/console.log/);
  assert.match(messages[0],/PRIVATE CONTEXT/);
  for(const tools of seen.slice(0,4)) for(const name of ['bash','write','edit','background_job','codemode']) assert.ok(tools.includes(name),name);
  for(const tools of seen.slice(4)) assert.deepEqual([...tools].sort(),['find','grep','ls','read']);
  for(const tools of seen) assert.ok(!tools.some(name=>['delegate','orchestrate','task'].includes(name)));
  Object.assign(ctx.sessionManager,{getBranch:()=>[{type:'message',message:{role:'toolResult',toolName:'delegate',toolCallId:'live'}}]});
  const decision={tasks:[],resume:details.resume,context:'Use the local fixture only'};
  await assert.rejects(run({...decision,access:{publish:'push'}}),/Cannot add workers/);
  await assert.rejects(run({...decision,paths:['app']}),/parent decision/);
  const resumed=await run(decision);
  assert.equal(resumed.details.state,'completed',JSON.stringify(resumed.details));
  assert.equal(resumed.details.resume,undefined);
  assert.equal(seen.length,10);
  assert.equal(approvals,0);
  assert.match(messages[8],/Use the local fixture only/);
  assert.match(messages[8],/Identify the missing environment/);
  assert.doesNotMatch(messages[9],/Identify the missing environment/);
  assert.match(messages[8],/Confirm the target environment/);
  assert.deepEqual(seen[8].sort(),['find','grep','ls','read']);
  assert.ok(seen[9].includes('bash'));
  await assert.rejects(run(decision),/expired delegation/);

  const authorization='Publish the candidate and check it on the test stand';
  Object.assign(ctx.sessionManager,{getBranch:()=>[{type:'message',message:{role:'user',content:authorization}}]});
  const access={authorization,publish:'publish-scope-only',infrastructure:'stand-scope-only'};
  const publisher={id:'P',role:'worker',goal:'Publish candidate',brief:{acceptance:'Return candidate SHA'}};
  const tester={id:'T',role:'tester',goal:'Check migration',brief:{acceptance:'verify-stand-result',evidence:'report.txt'}};
  const batch={context:'Independent acceptance',access,tasks:[publisher,tester]};
  await assert.rejects(run({...batch,tasks:[publisher]}),/one tester/);
  await assert.rejects(run(batch),/depend directly/);
  assert.equal(messages.length,10);
  const checked=await run({...batch,tasks:[publisher,{...tester,dependsOn:['P']}]});
  assert.equal(checked.details.state,'completed');
  assert.match(messages[10],/publish-scope-only/);
  assert.match(messages[10],/Return candidate SHA/);
  assert.doesNotMatch(messages[10],/stand-scope-only|verify-stand-result/);
  assert.match(messages[11],/stand-scope-only/);
  assert.match(messages[11],/verify-stand-result/);
  assert.match(messages[11],/verified step 11/);
  assert.match(messages[11],/Check the candidate revision independently/);
  assert.doesNotMatch(messages[11],/publish-scope-only|Return candidate SHA/);
});

test('native reuse keeps Pi history and model, isolates jobs and charges only new turns',async t=>{
  const {cwd}=fixture(t);
  const git=(...args:string[])=>execFileSync('git',args,{cwd,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
  git('init','-q');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','base');
  git('worktree','add','--detach','-q','other');
  const tools:any={}, commands:any={}, usage:any[]=[], shutdown:Function[]=[], notes:string[]=[];
  orchestrator({registerCommand:(name,c)=>commands[name]=c,registerTool:tool=>tools[tool.name]=tool,
    on:(e,fn)=>{if(e==='session_shutdown')shutdown.push(fn);},events:{emit(){}},appendUsage:e=>usage.push(e)});
  const ctx=await context(cwd);
  const branch:any[]=[];
  Object.assign(ctx.sessionManager,{getBranch:()=>branch});
  Object.assign(ctx,{isProjectTrusted:()=>true,hasUI:true,mode:'tui',ui:{notify:(text:string)=>notes.push(text)}});
  const messages:any[]=[];
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const body=JSON.parse(String(init?.body));
    messages.push(body);
    if(messages.length===1)return response(null,'background_job',{action:'start',name:'previous',command:'true'});
    if(messages.length===3)return response(null,'background_job',{action:'status'});
    return response(JSON.stringify({status:'done',summary:'answer-'+messages.length,evidence:{checks:['check passed']}}));
  });
  const run=async (id:string,args:any)=>{
    const result=await tools.delegate.execute(id,args,undefined,undefined,ctx);
    branch.push({type:'message',message:{role:'toolResult',toolName:'delegate',toolCallId:id,isError:false}});
    return result.details;
  };
  const worker={id:'a',role:'worker',goal:'Create local fixture alpha-171'};
  const initial=await run('first',{context:'local',access:{},tasks:[worker]});
  assert.equal(initial.state,'completed',JSON.stringify(initial));
  const agent=initial.native.agents[0].agent;
  assert.equal(initial.native.agents[0].reused,false);
  assert.equal(initial.native.agents[0].state,'idle');
  assert.deepEqual(initial.findings[0].evidence.checks,['check passed']);
  const next={id:'b',agent,role:'worker',goal:'Review migration risks'};
  const args={context:'delta only',access:{},tasks:[next]};
  const anchor=branch.pop();
  await assert.rejects(run('bad',args),/unavailable/);
  branch.push(anchor);
  for(const patch of [{role:'reviewer'},{worktree:'other'}]) await assert.rejects(run('bad',{...args,tasks:[{...next,...patch}]}),/scope changed/);
  const authorization='Publish the feature branch';
  branch.push({type:'message',message:{role:'user',content:authorization}});
  await assert.rejects(run('bad',{...args,access:{publish:'push branch',authorization}}),/scope changed/);
  assert.equal(messages.length,2);
  const follow=await run('second',args);
  assert.equal(follow.state,'completed',JSON.stringify(follow));
  assert.equal(follow.native.agents[0].agent,agent);
  assert.equal(follow.native.agents[0].reused,true);
  assert.equal(follow.native.agents[0].tasks,2);
  assert.equal(messages[2].model,messages[0].model);
  assert.match(JSON.stringify(messages[2].messages),/alpha-171/);
  assert.match(JSON.stringify(messages[2].messages),/answer-2/);
  assert.match(JSON.stringify(messages[3].messages.at(-1)),/No jobs/);
  assert.equal(usage.length,4);
  assert.deepEqual(usage.map(e=>JSON.parse(e.note).reused),[false,false,true,true]);
  assert.equal(new Set(usage.map(e=>JSON.parse(e.note).id)).size,2);
  assert.equal(follow.budget.used,28);
  await commands.agents.handler('sessions',ctx);
  assert.ok(notes.at(-1)!.includes(agent));
  assert.deepEqual((await run('close',{context:'done',tasks:[],close:[agent]})).closed,[agent]);
  await assert.rejects(run('again',args),/unavailable/);
  const fresh=await run('new',{context:'independent',access:{},tasks:[worker]});
  assert.doesNotMatch(JSON.stringify(messages.at(-1).messages),/answer-2/);
  for(const fn of shutdown)await fn({},ctx);
  await assert.rejects(run('gone',{...args,tasks:[{...next,agent:fresh.native.agents[0].agent}]}),/unavailable/);
});

test('native delegation runs concurrent SDK writers in distinct registered worktrees and closes failed agents',async t=>{
  const {cwd}=fixture(t);
  const git=(...args:string[])=>execFileSync('git',args,{cwd,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
  git('init','-q');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','base');
  git('worktree','add','--detach','-q','second');
  const tools:any={};
  orchestrator({registerCommand(){},registerTool:tool=>tools[tool.name]=tool,events:{emit(){}}});
  const ctx=await context(cwd);
  Object.assign(ctx.sessionManager,{getBranch:()=>[{type:'message',message:{role:'toolResult',toolName:'delegate',toolCallId:'pair'}}]});
  Object.assign(ctx,{isProjectTrusted:()=>true,hasUI:true,mode:'tui',ui:{notify(){}}});
  const run=(args:any)=>tools.delegate.execute('pair',args,undefined,undefined,ctx);
  const arrived=new Set<string>();
  const clarification:string[]=[];
  const ready=Promise.withResolvers<void>();
  const timer=setTimeout(()=>ready.resolve(),5000);
  t.after(()=>clearTimeout(timer));
  t.mock.method(globalThis,'fetch',async (_url,init)=>{
    const body=JSON.parse(String(init?.body));
    const messages=JSON.stringify(body.messages);
    const latest=JSON.stringify(body.messages.at(-1));
    if(latest.includes('report-prose')) return response('Already saved marker-473.');
    if(latest.includes('clarify-report')) {
      clarification.push(messages);
      return response('```json\n{"status":"done","summary":"confirmed"}\n```');
    }
    if(latest.includes('fail-closed')) return Response.json({error:{message:'bad request'}},{status:400});
    const content=messages.includes('write-one')?'one':'two';
    if(body.messages.at(-1).role==='user'){
      arrived.add(content);
      if(arrived.size===2)ready.resolve();
      await ready.promise;
      if(arrived.size!==2)return response('serial');
      return response(null,'write',{path:'shared.txt',content});
    }
    return response(JSON.stringify({status:'done',summary:'saved'}));
  });
  const {details}=await run({access:{},context:'write files',tasks:[{id:'one',role:'worker',goal:'write-one'},
    {id:'two',role:'worker',goal:'write-two',worktree:'second'}]});
  assert.equal(details.state,'completed',JSON.stringify(details));
  assert.equal(readFileSync(join(cwd,'shared.txt'),'utf8'),'one');
  assert.equal(readFileSync(join(cwd,'second/shared.txt'),'utf8'),'two');
  const agent=details.native.agents.find(a=>a.task==='one').agent;
  const follow=(goal:string)=>({context:'existing work',access:{},tasks:[{id:'follow',role:'worker',agent,goal}]});
  const waiting=(await run(follow('report-prose'))).details;
  assert.equal(waiting.issues[0].status,'blocked');
  assert.match(waiting.issues[0].reason,/Unverified report.*marker-473/);
  assert.equal(waiting.native.agents[0].agent,agent);
  assert.equal(waiting.native.agents[0].format,'unverified');
  assert.equal(waiting.native.agents[0].state,'waiting');
  const clarified=(await run(follow('clarify-report without repeating work'))).details;
  assert.equal(clarified.state,'completed',JSON.stringify(clarified));
  assert.equal(clarified.native.agents[0].agent,agent);
  assert.equal(clarified.native.agents[0].reused,true);
  assert.equal(clarified.native.agents[0].state,'idle');
  assert.equal(clarified.native.agents[0].format,'fenced');
  assert.equal(clarification.length,1);
  assert.match(clarification[0],/Already saved marker-473/);
  assert.equal(readFileSync(join(cwd,'shared.txt'),'utf8'),'one');
  const fail=follow('fail-closed');
  const invalid=await run(fail);
  assert.equal(invalid.details.issues[0].status,'failed');
  assert.equal(invalid.details.native.agents[0].state,'closed');
  await assert.rejects(run(fail),/unavailable/);
});
