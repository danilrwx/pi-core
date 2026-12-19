import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jiti } from "./host.mjs";

const data = await jiti.import("../extensions/usage/data.ts");
const { default: usageExtension } = await jiti.import("../extensions/usage/index.ts");
const { renderUsage, renderTabs, renderModelTable, summaryFor } = await jiti.import("../extensions/usage/view.ts");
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

test("the panel has four tabs and shows cost, tokens, cache and hit rate", () => {
  const empty = data.summarize([]);
  const summary = data.summarize([
    point({ id: "a", provider: "deepseek", model: "deepseek-flash", cost: 1.5, input: 12_000, output: 900, cacheRead: 380_000, cacheWrite: 40_000 }),
    point({ id: "b", provider: "tools", model: "summaries", cost: 0.3, input: 900_000, output: 38_000, cacheRead: 0, cacheWrite: 0, source: "auxiliary" }),
  ]);
  const usage = { currentSessionId: "s1", current: summary, today: summary, week: summary, month: empty, all: summary };

  const session = renderUsage(usage, 100, theme, "session").join("\n");
  assert.match(session, /Session +History +Cache +Context/);
  assert.doesNotMatch(session, /Today|Week|Month|All|Jev|classifier/);
  assert.match(session, /\$1\.80/, "total cost for the period");
  assert.match(session, /in 912\.0k · out 38\.9k/, "totals aggregate every model of the period");
  assert.match(session, /cached 380\.0k/);
  assert.match(session, /hit 29%/, "cache hit rate is the cached share of the prompt");
  assert.match(session, /deepseek\/deepseek-flash/);
  assert.match(session, /tools\/summaries/);
  assert.match(session, /cost/, "the table is labelled");
  assert.match(session, /msgs/);
  assert.doesNotMatch(session, /limit/i, "no invented subscription limits");

  // History has its own period selector, and the context bar belongs to the session only.
  const month = renderUsage(usage, 100, theme, "month").join("\n");
  assert.match(month, /Today +Week +Month +All/);
  assert.match(month, /since the 1st/);
  assert.match(month, /hit unknown/);
  assert.doesNotMatch(month, /context [█░]/);
  assert.match(month, /no recorded model usage in this period/);
  assert.equal(summaryFor(usage, "month"), empty);
  assert.equal(summaryFor(usage, "all"), summary);
});

test("the tab strip marks the active view and the table fits any width", () => {
  const strip = renderTabs("history", 80, theme);
  assert.match(strip, /History/);
  assert.doesNotMatch(strip, /agents/i);
  assert.match(renderTabs("history", 80, { ...theme, bg: (_token, text) => `[${text}]` }), /\[ History \]/);

  const summary = data.summarize([point(), point({ model: 'output-only', input: 0, cacheRead: 0 })]);
  assert.match(renderModelTable(summary, 100, theme).join('\n'), /output-only.*\?/);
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
  usageExtension({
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
  for (session of ["b", "a"]) hooks.turn_end({ message: { role: "assistant", usage: { input: 10, cacheRead: 90, cacheWrite: 0 } } }, ctx);
  await commands.cache("", ctx);
  assert.match(text(), /usage · Cache/);
  assert.match(text(), /90% cached/);
  assert.equal(reads, 0);
  await jump("4");
  assert.match(text(), /80\.0% used/);
  assert.match(text(56), /Skills \(1\): example/);
  assert.match(text(56), /1-4 jump/);
  panel.handleInput("9");
  assert.match(text(), /usage · Context/);
  await jump("3");
  assert.match(text(), /90% cached/);
  await jump("l");
  assert.match(text(), /usage · Context/);
  assert.equal(reads, 1);
  await commands.context("", ctx);
  assert.match(text(), /usage · Context/);
  for (const [view, expected] of [["context", /80\.0% used/], ["cache", /90% cached/]]) {
    await commands.usage(view, ctx);
    assert.ok(text().toLowerCase().includes("usage · " + view));
    assert.match(text(), expected);
  }
  await commands.cache("clear", ctx);
  assert.match(notices.at(-1), /cleared/);
  ctx.hasUI = false;
  await commands.cache("", ctx);
  assert.match(notices.at(-1), /No turns/);
  session = "b";
  await commands.cache("", ctx);
  assert.match(notices.at(-1), /90% cached/);
});

test("legacy journal entries retain billed costs, stored prices and subscription tokens", async t => {
  const dir = mkdtempSync(join(tmpdir(), "pi-legacy-usage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "history.jsonl");
  const note = { id: "run", plan: "demo", role: "worker", parent: "test/large", seconds: 1.55,
    failed: false, subscription: false, price: 0.2, baseline: 0.8 };
  const entry = { type: "usage", kind: "pi-core:agent:v1", provider: "test", model: "small",
    timestamp: new Date().toISOString(), note: JSON.stringify(note),
    usage: { input: 100, output: 20, cacheRead: 80, cacheWrite: 10, cost: { total: 0.17 } } };
  const entries = [
    { ...entry, id: "billed", usage: { ...entry.usage, cost: { totalFromProvider: true, total: 0.15 } } },
    { ...entry, id: "estimated" },
    { ...entry, id: "subscription", note: JSON.stringify({ ...note, subscription: true, price: null }) },
    { ...entry, id: "unknown", note: JSON.stringify({ ...note, price: null }) },
    { ...entry, id: "malformed", note: "bad json" },
  ];
  writeFileSync(file, entries.map(row => JSON.stringify(row)).join("\n"));
  const points = data.parseBranch(entries, "history");
  assert.deepEqual((await data.parseSessionFile(file)).points, points);
  assert.deepEqual(points.map(p => p.cost), [0.15, 0.2, undefined, undefined, 0.17]);
  const summary = data.summarize(points);
  assert.equal(summary.unknownCosts, 2);
  assert.deepEqual([summary.input, summary.output, summary.cacheRead, summary.cacheWrite], [500, 100, 400, 50]);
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
  usageExtension({ on() {}, registerCommand(name, spec) { commands[name] = spec; }, sendMessage(message) { text = message.content; } });
  const { handler, getArgumentCompletions } = commands.usage;
  assert.deepEqual(getArgumentCompletions("").map(c => c.value), ["session", "history", "cache", "context"]);
  assert.deepEqual(getArgumentCompletions('history ').map(c => c.value), ['history today','history week','history month','history all']);
  let text, panel;
  const ctx = {
    hasUI: true, getContextUsage: () => undefined,
    sessionManager: { getSessionId: () => "test", getSessionFile: () => undefined, getBranch: () => [] },
    ui: { custom(factory) { panel = factory({requestRender(){}}, theme, {}, () => {}); text = panel.render(100).join("\n"); },
      notify(message) { text = message; } },
  };
  for (const [view, expected] of [["today", /since midnight/],
    ["week", /since Monday/], ["month", /since the 1st/], ["all", /everything on this machine/]]) {
    for (const command of [view,'history '+view]) {
      await handler(command,ctx);
      assert.match(text,/usage · History/);
      assert.match(text,expected);
    }
  }
  await handler('',ctx);
  assert.match(text,/usage · Session/);
  await handler('history',ctx);
  const frame = () => panel.render(56).join('\n');
  assert.match(frame(), /since midnight/);
  for(const [key,expected] of [[']',/since Monday/],[']',/since the 1st/],[']',/everything on this machine/],[']',/since midnight/],['[',/everything on this machine/]]) {
    panel.handleInput(key);
    assert.match(frame(),expected);
  }
  for (const key of ['1','2']) {
    panel.handleInput(key);
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.match(frame(),/everything on this machine/);
  ctx.hasUI=false;
  await handler('session',ctx);
  assert.match(text,/Session:.*Today:.*Week:.*Month:.*All:/s);
  assert.doesNotMatch(text,/classifier|Jev|NaN|undefined/i);
  await handler('history month',ctx);
  assert.match(text,/since the 1st/);
  assert.doesNotMatch(text,/since midnight/);
  for (const invalid of ["agents", "day", "jev", "classifiers", "history day", "history today week", "cache clear", "warming"]) {
    await handler(invalid, ctx);
    assert.match(text, /^Usage:/);
  }
});

test('session shows only aggregate local savings and fixed families for unfiltered Bash',async () => {
  const {recordSavings,recordUnfiltered} = await jiti.import('../extensions/lib/local-savings.ts');
  const currentSessionId = 'local-sample';
  const current = data.summarize([point({})]);
  recordSavings(currentSessionId,'Repeated reads',5120);
  recordUnfiltered(currentSessionId,'kubectl get pods -n private',4096);
  recordUnfiltered(currentSessionId,'kubectl get secret',8192);
  recordUnfiltered(currentSessionId,'cat private',4095);
  recordUnfiltered(currentSessionId,'unknown-private',5000);
  const view = id => renderUsage({current,currentSessionId:id},110,theme).join('\n');
  const text = view(currentSessionId);
  assert.match(text,/Repeated reads ×1: 5120 B/);
  assert.match(text,/kubectl get ×2: 12288 B/);
  assert.match(text,/other ×1: 5000 B/);
  assert.doesNotMatch(text,/private|secret|cat ×/);
  assert.doesNotMatch(view('unrelated'),/Unfiltered Bash|Repeated reads/);
});
