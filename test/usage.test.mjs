import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { jiti } from "./host.mjs";

const data = await jiti.import("../extensions/usage/data.ts");
const { default: usageExtension, showAgents, renderUsage, renderTabs, renderModelTable, summaryFor, renderClassifiers } = await jiti.import("../extensions/usage/index.ts");
const theme = { fg: (_token, text) => text, bold: (text) => text };

test("usage registers three commands and no model-price status", () => {
  const commands = [], hooks = [];
  usageExtension({ registerCommand: name => commands.push(name), on: name => hooks.push(name) });
  assert.deepEqual(commands.sort(), ["cache", "context", "usage"]);
  assert.ok(hooks.includes("cache_warming_decision"));
  assert.ok(!hooks.includes("model_select"));
});

test("rates come from the selected model and local registry; unpriced usage is not free", () => {
  const current = data.summarize([point({ cost: undefined }), point({ model: "other", cost: 0.1 }), point({ model: "missing", cost: 0 })]);
  const prices = data.modelPrices({
    model: { provider: "deepseek", id: "deepseek-flash", cost: { input: 0.025, output: 1.1, cacheRead: 0.001, cacheWrite: 0 } },
    modelRegistry: { find: (_, name) => name === "other" ? { cost: { input: 2, output: 3 } } : undefined },
  }, current.models);
  assert.equal(prices.length, 3);
  const panel = renderUsage({ current, prices }, 110, theme).join("\n");
  assert.match(panel, /USD per 1M tokens/);
  assert.match(panel, /in \$0\.025 · out \$1\.1 · cache read \$0\.001 · write unknown/);
  assert.match(panel, /in \$2 · out \$3/);
  assert.match(panel, /in unknown · out unknown/);
  assert.match(panel, /\$0\.100 \+ \?/);
  assert.match(panel, /Unknown cost for 2 messages/);
  assert.doesNotMatch(panel, /free|NaN/);
  for (const total of [undefined, null, 0, -1, NaN, Infinity]) assert.equal(data.costOf({ cost: { total } }), undefined);
});

test("classifier panel is process-scoped and distinguishes missing costs", () => {
  assert.match(renderUsage({}, 100, theme, "jev").join("\n"), /this process only/);
  const row = { feature: "wake", model: "multiple", calls: 5, errors: 1, applied: 3, avgMs: 42, savedChars: 20, avoidedWakeups: 2 };
  const text = renderClassifiers([row, { ...row, model: "small", cost: 0.003 }], 100).join("\n");
  assert.match(text, /wake · multiple/);
  assert.match(text, /5 calls · 1 errors · 3 applied · avg 42 ms/);
  assert.match(text, /20 chars saved · 2 wakeups avoided · cost unknown/);
  assert.match(text, /cost \$0\.0030/);
  assert.match(renderClassifiers([], 80).join("\n"), /No classifier calls/);
});

function point(overrides = {}) {
  return {
    id: "p1", sessionId: "s1", timestamp: Date.now(), provider: "deepseek", model: "deepseek-flash",
    cost: 0.01, input: 100, output: 20, cacheRead: 400, cacheWrite: 0, source: "assistant", ...overrides,
  };
}

test("usage summarizes periods, models and cache rate", () => {
  const now = new Date(2026, 6, 15, 12).getTime();
  const points = [
    point({ id: "a", timestamp: now - 60_000, provider: "deepseek", model: "flash", cost: 0.02 }),
    point({ id: "b", timestamp: now - 86400000, provider: "openrouter", model: "haiku", cost: 0.03 }),
    point({ id: "c", timestamp: now - 8 * 86400000, provider: "deepseek", model: "flash", cost: 0.04 }),
  ];
  const all = data.summarize(points);
  assert.equal(all.messages, 3);
  assert.ok(Math.abs(all.cost - 0.09) < 1e-9);
  assert.equal(all.models[0].provider, "deepseek");
  assert.equal(data.summarize(points, data.startOfDay(now)).messages, 1);
  assert.equal(data.startOfWeek(now) <= now, true);
  assert.equal(data.cacheRate(point()), 0.8);
  assert.equal(data.formatMoney(1.234), "$1.23");
  assert.equal(data.formatTokens(1234), "1.2k");
});

test("usage parses assistant, model_change and auxiliary entries", () => {
  const now = Date.now();
  const points = data.parseBranch([
    { type: "model_change", provider: "openai", modelId: "gpt-5" },
    { type: "message", id: "m1", timestamp: new Date(now).toISOString(), message: { role: "assistant", usage: { input: 10, output: 2, cacheRead: 8, cost: { total: 0.001 } } } },
    { type: "compaction", id: "c1", timestamp: new Date(now).toISOString(), usage: { input: 5, output: 1, cost: { total: 0.0005 } } },
  ], "s1");
  assert.equal(points.length, 2);
  assert.equal(points[0].provider, "openai");
  assert.equal(points[0].model, "gpt-5");
  assert.equal(points[1].source, "auxiliary");
});

test("the panel has five periods and shows cost, tokens, cache and hit rate", () => {
  const empty = data.summarize([]);
  const summary = data.summarize([
    point({ id: "a", provider: "deepseek", model: "deepseek-flash", cost: 1.5, input: 12_000, output: 900, cacheRead: 380_000, cacheWrite: 40_000 }),
    point({ id: "b", provider: "tools", model: "summaries", cost: 0.3, input: 900_000, output: 38_000, cacheRead: 0, cacheWrite: 0, source: "auxiliary" }),
  ]);
  const usage = { currentSessionId: "s1", current: summary, today: summary, week: summary, month: empty, all: summary };

  const session = renderUsage(usage, 100, theme, "session").join("\n");
  assert.match(session, /session/);
  assert.match(session, /today/);
  assert.match(session, /week/);
  assert.match(session, /month/);
  assert.match(session, /all time/);
  assert.match(session, /\$1\.80/, "total cost for the period");
  assert.match(session, /in 912\.0k · out 38\.9k/, "totals aggregate every model of the period");
  assert.match(session, /cached 380\.0k/);
  assert.match(session, /hit 29%/, "cache hit rate is the cached share of the prompt");
  assert.match(session, /deepseek\/deepseek-flash/);
  assert.match(session, /tools\/summaries/);
  assert.match(session, /cost/, "the table is labelled");
  assert.match(session, /msgs/);
  assert.doesNotMatch(session, /limit/i, "no invented subscription limits");

  // Another tab is another period, and the context bar belongs to the session only.
  const month = renderUsage(usage, 100, theme, "month").join("\n");
  assert.match(month, /since the 1st/);
  assert.doesNotMatch(month, /context [█░]/);
  assert.match(month, /no recorded model usage in this period/);
  assert.equal(summaryFor(usage, "month"), empty);
  assert.equal(summaryFor(usage, "all"), summary);
});

test("the tab strip marks the active period and the table fits any width", () => {
  const strip = renderTabs("week", 80, theme);
  assert.match(strip, /week/);
  assert.match(renderTabs("all", 80, { ...theme, bg: (_token, text) => `[${text}]` }), /\[ all time \]/);

  const summary = data.summarize([point()]);
  for (const width of [56, 78, 100, 140]) {
    const lines = renderModelTable(summary, width, theme);
    for (const line of lines) {
      const visible = line.replace(/\u001b\[[0-9;]*m/g, "").length;
      assert.ok(visible <= width, `line overflows ${width}: ${line}`);
    }
    const header = lines[0];
    assert.match(header, /model/);
    assert.match(header, /cost/);
    if (width >= 78) assert.match(header, /hit/, "the hit rate column needs room");
    if (width < 78) assert.doesNotMatch(header, /msgs/, "narrow panels drop the least useful column");
  }
});

test("the month period starts on the 1st and is its own summary", () => {
  const now = new Date(2026, 7, 20, 12).getTime(); // Aug 20
  assert.equal(new Date(data.startOfMonth(now)).getDate(), 1);
  const points = [
    point({ id: "aug", timestamp: new Date(2026, 7, 2, 10).getTime() }),
    point({ id: "jul", timestamp: new Date(2026, 6, 28, 10).getTime() }),
  ];
  assert.equal(data.summarize(points, data.startOfMonth(now), now + 1).messages, 1);
  assert.equal(data.summarize(points, data.startOfDay(now), now + 1).messages, 0);
});

test("cache and context shortcuts share lazy usage tabs and session-scoped clear", async () => {
  const commands = {}, hooks = {}, notices = [];
  let reads = 0, panel, session = "a", redraw;
  const events = new EventEmitter();
  usageExtension({
    events,
    registerCommand(name, spec) { commands[name] = spec.handler; },
    on(name, fn) { hooks[name] = fn; },
    getCommands() { reads++; return [{ source: "skill", name: "skill:example" }]; },
    getActiveTools: () => [], getAllTools: () => [],
  });
  const ctx = {
    hasUI: true, cwd: process.cwd(), getSystemPrompt: () => "prompt",
    getContextUsage: () => ({ tokens: 80, contextWindow: 100 }),
    sessionManager: { getSessionId: () => session, getEntries: () => [], getBranch: () => [] },
    ui: {
      notify: text => notices.push(text),
      custom(factory) {
        panel = factory({ requestRender() { redraw?.(); } }, theme, {}, () => {});
      },
    },
  };
  const text = (width = 80) => panel.render(width).join("\n");
  async function jump(key) {
    const ready = Promise.withResolvers();
    redraw = () => { if (!text().includes("Loading…")) ready.resolve(); };
    panel.handleInput(key);
    await ready.promise;
  }
  for (session of ["b", "a"]) hooks.turn_end({ message: { role: "assistant", usage: { input: 10, cacheRead: 90 } } }, ctx);
  await commands.cache("", ctx);
  assert.match(text(), /usage · cache/);
  assert.match(text(), /90% cached/);
  assert.equal(reads, 0);
  await jump("8");
  assert.match(text(), /80\.0% used/);
  assert.match(text(56), /Skills \(1\): example/);
  assert.match(text(56), /1-9 jump/);
  await jump("9");
  assert.match(text(), /usage · agents/);
  assert.match(text(), /No orchestrator calls/);
  await jump("7");
  assert.match(text(), /90% cached/);
  await jump("l");
  assert.match(text(), /usage · context/);
  assert.equal(reads, 1);
  await commands.context("", ctx);
  assert.match(text(), /usage · context/);
  for (const [view, expected] of [["context", /80\.0% used/], ["cache", /90% cached/], ["agents", /No orchestrator calls/], ["jev", /this process only/]]) {
    await commands.usage(view, ctx);
    assert.ok(text().includes("usage · " + view));
    assert.match(text(), expected);
  }
  await showAgents({ events: { emit: events.emit.bind(events) } }, ctx);
  assert.match(text(), /usage · agents/);
  await jump("7");
  assert.match(text(), /90% cached/);
  await commands.cache("clear", ctx);
  assert.match(notices.at(-1), /cleared/);
  ctx.hasUI = false;
  await commands.cache("", ctx);
  assert.match(notices.at(-1), /No turns/);
  session = "b";
  await commands.cache("", ctx);
  assert.match(notices.at(-1), /90% cached/);
});

const { agentRecord, agentCalls, agentTotals } = await jiti.import('../extensions/lib/agent-usage.ts');
const { renderAgents, agentSummary } = await jiti.import('../extensions/usage/agents.ts');
const priced = (id,rate) => ({provider:'test',id,cost:{input:rate,output:rate*2,cacheRead:rate/2,cacheWrite:rate}});
function agentEntry(child,parent,subscription=false,parentSubscription=subscription) {
  const usage={input:100000,output:20000,cacheRead:100000,cacheWrite:10000,totalTokens:230000,cost:{totalFromProvider:true,total:0.17}};
  const record=agentRecord({id:'run',plan:'demo',role:'A:worker',seconds:1.55,failed:false,subscription},child,parent,usage,parentSubscription);
  assert.deepEqual(usage.cost,{totalFromProvider:true,total:0.17});
  return {type:'usage',...record};
}

test('agent calls use the original parent rates per turn, separate billed amounts and include cache writes',()=>{
  const child=priced('small',1),parent=priced('large',4);
  const e=agentEntry(child,parent);
  parent.cost.input=100;
  const calls=agentCalls([e,e,{...e,note:'bad json'}, {...e,kind:'cache_warm'}]);
  const t=agentTotals(calls);
  assert.equal(t.agents,1);
  assert.equal(t.calls,2);
  assert.equal(t.tokens,460000);
  assert.equal(t.billed,0.34);
  assert.ok(Math.abs(t.delta-1.2)<1e-8);
  assert.ok(agentSummary(calls).includes('billed $0.340 · est. $0.400 · $1.20 cheaper (75.0%)'));
  const text=renderAgents(calls,120).join('\n');
  assert.match(text,/A:worker · test\/small/);
  assert.match(text,/cache read 200.0k \/ write 20.0k/);
  assert.equal(data.parseBranch([e],'s')[0].cost,0.17);
  assert.match(agentSummary(agentCalls([agentEntry(parent,child)])),/more expensive/);
  assert.match(agentSummary(agentCalls([agentEntry(child,child)])),/same rates/);
});

test('unknown rates and subscriptions suppress savings, not token counts',()=>{
  const child=priced('small',1),parent=priced('large',4);
  const subscription=agentEntry(child,parent,true);
  for(const other of [subscription,agentEntry(priced('unknown',0),parent),agentEntry(child,priced('unknown',0))]) {
    const calls=agentCalls([agentEntry(child,parent),other]);
    assert.equal(agentTotals(calls).delta,null);
    assert.match(agentSummary(calls),/460.0k tokens .*comparison unavailable/);
    assert.doesNotMatch(agentSummary(calls),/cheaper/);
  }
  assert.equal(data.parseBranch([subscription],'s')[0].cost,undefined);
});


test('mixed presets retain API costs without billing subscription tokens or claiming savings',()=>{
  const child=priced('small',1),parent=priced('large',4);
  const calls=agentCalls([agentEntry(child,parent,false,true),agentEntry(parent,parent,true,true)]);
  assert.equal(calls[0].baseline,null);
  assert.ok(Math.abs(calls[0].price-0.2)<1e-8);
  assert.equal(calls[1].price,null);
  assert.ok(agentSummary(calls).includes('billed $0.170 + subscription'));
  assert.doesNotMatch(agentSummary(calls),/cheaper/);
});


test("usage completes public views and opens the requested period", async t => {
  const old = process.env.PI_CODING_AGENT_DIR;
  const dir = mkdtempSync(join(tmpdir(), "pi-usage-"));
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = old;
    rmSync(dir, { recursive: true, force: true });
  });
  const commands = {};
  usageExtension({ on() {}, registerCommand(name, spec) { commands[name] = spec; } });
  const { handler, getArgumentCompletions } = commands.usage;
  assert.deepEqual(getArgumentCompletions("").map(c => c.value), ["agents", "cache", "context", "jev", "session", "today", "week", "month", "all"]);
  let text;
  const ctx = {
    hasUI: true, getContextUsage: () => undefined,
    sessionManager: { getSessionId: () => "test", getSessionFile: () => undefined, getBranch: () => [] },
    ui: { custom(factory) { text = factory({}, theme, {}, () => {}).render(100).join("\n"); },
      notify(message) { text = message; } },
  };
  for (const [view, expected] of [["session", /no recorded model usage/], ["today", /since midnight/],
    ["week", /since Monday/], ["month", /since the 1st/], ["all", /everything on this machine/]]) {
    await handler(view, ctx);
    assert.ok(text.includes("usage · " + view));
    assert.match(text, expected);
  }
  for (const invalid of ["day", "classifiers", "cache clear", "warming"]) {
    await handler(invalid, ctx);
    assert.match(text, /^Usage:/);
  }
});

test("headless Agents shortcut reads the branch only", async () => {
  let message;
  await showAgents({ sendMessage(m) { message = m; } }, { hasUI: false, sessionManager: { getBranch: () => [] } });
  assert.match(message.content, /Agents · current branch/);
  assert.doesNotMatch(message.content, /since midnight|this process only/);
});


test('agent identity spans dispatches, reuse is counted by run and cached share by prompt tokens', async()=>{
  const {agentSpending} = await jiti.import('../extensions/usage/agents.ts');
  const model = priced('child',1);
  function record(id,reused,input,cacheRead,cacheWrite) {
    const usage = {input,cacheRead,cacheWrite,output:12,cost:{}};
    return {type:'usage',...agentRecord({id,agent:'child-7',reused,role:'reviewer',plan:'delegate',seconds:1,failed:false,subscription:false},model,model,usage)};
  }
  const calls = agentCalls([record('one',false,80,0,20),record('two',true,20,180,0),record('two',true,0,20,0)]);
  const totals = agentTotals(calls);
  assert.equal(totals.agents,2);
  assert.equal(totals.children,1);
  assert.equal(totals.reused,1);
  assert.equal(totals.calls,3);
  assert.equal(totals.cacheRatio,200/320);
  assert.match(agentSpending(calls),/62\.5% cached/);
  const panel = renderAgents(calls,150).join('\n');
  assert.match(panel,/1 agent · 3 calls .*1\/2 runs reused · 62\.5% cached/);
  assert.match(panel,/New children: 1 · 1 run · 0\.0% cached/);
  assert.match(panel,/Reused children: 1 · 1 run · 90\.9% cached/);
  assert.match(panel,/Child: child-7 · new/);
  assert.match(panel,/Child: child-7 · reused/);
  assert.match(panel,/90\.9% cached/);
});

test('legacy, incomplete and unsafe agent metadata never turn into zero usage or fresh children',()=>{
  const model = priced('child',1);
  const e = agentEntry(model,model);
  const child = {...e,note:JSON.stringify({...JSON.parse(e.note),id:'child',agent:'runner',reused:false})};
  const calls = agentCalls([e,child]);
  assert.equal(agentTotals(calls).children,null);
  assert.equal(agentTotals(calls).reused,null);
  assert.match(agentSummary(calls),/reuse unknown/);
  for(const cacheRead of [null,undefined,NaN,-1]) {
    const rows = agentCalls([{...e,usage:{...e.usage,cacheRead}}]);
    const totals = agentTotals(rows);
    assert.equal(totals.tokens,null);
    assert.equal(totals.cacheRatio,null);
    assert.match(renderAgents(rows,160).join('\n'),/unknown tokens · cached share unknown/);
  }
  const noPrompt = agentCalls([{...e,usage:{...e.usage,input:0,cacheRead:0,cacheWrite:0}}]);
  assert.equal(agentTotals(noPrompt).cacheRatio,null);
  const unsafe = {...e,note:JSON.stringify({...JSON.parse(e.note),agent:'unsafe\x1b[2J',reused:'false'})};
  const safe = agentCalls([unsafe]);
  assert.equal(safe.length,1);
  assert.doesNotMatch(renderAgents(safe,120).join('\n'),/unsafe|Child:|runs reused/);
});
