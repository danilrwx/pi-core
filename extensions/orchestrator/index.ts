import { FLOW_PROGRESS, trackFlow } from '../lib/flow-progress.ts';
import { randomUUID } from 'node:crypto';
import { agentRecord, agentCalls } from '../lib/agent-usage.ts';
import { agentSummary, agentSpending } from '../usage/agents.ts';
import { runTeam, type Team } from './team.ts';
import type { Catalog } from "../../flow/ladder.ts";
import { efforts, type Effort } from '../../flow/types.ts';
import { isRouteRequest } from '../../flow/routing.ts';
import { classify } from '../lib/classifier.ts';
import { preview, classifierConfig, featureConfig } from '../lib/classifier-config.ts';
import { applied } from '../lib/classifier-stats.ts';
import { clampThinkingLevel, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { fork } from "node:child_process";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, isAbsolute, join } from "node:path";
import {
  createAgentSession, DefaultResourceLoader, getAgentDir, ModelRuntime, SessionManager, SettingsManager,
  type ExtensionAPI, type ExtensionContext, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const PLAN = /^[A-Za-z0-9_-]{1,80}$/;
const bundledController = fileURLToPath(new URL('../../flow/controller.ts', import.meta.url));
type Tier = "weak" | "medium" | "strong";
const tiers = new Set(["weak", "medium", "strong"]);
export type Stage = { taskId?: string; team?: Team; tier?: Tier; effort?: Effort; difficulty?: number; provider?: string; provider_model?: string; subscription_model?: string; prompt: string; token: string; role: string; seconds: number };
type Response = { stage?: Stage; summary: Record<string, unknown> };

async function controller(path: string, ctx: ExtensionContext, input: object, preset?: string, signal?: AbortSignal, catalog?: Catalog): Promise<Response> {
  signal?.throwIfAborted();
  const config = classifierConfig();
  const feature = featureConfig('orchestrator', config);
  const legacy = config && config.features?.orchestrator === undefined;
  const limits = legacy ? undefined : { mode: feature.mode === 'auto' ? (preview('orchestrator', feature.mode) ? 'shadow' : 'on') : feature.mode, threshold: feature.threshold, timeoutMs: feature.timeoutMs };
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = fork(path, [], {
      cwd: ctx.cwd, signal, silent: true, execArgv: [],
      env: { ...process.env, FLOW_HOME: process.env.FLOW_HOME ?? join(getAgentDir(), 'flow'),
        FLOW_PRESET: preset ?? process.env.FLOW_PRESET ?? 'gpt', FLOW_CATALOG: JSON.stringify(catalog),
        FLOW_CLASSIFIER: JSON.stringify(limits) },
    });
    const chunks: Buffer[] = [];
    let size = 0;
    const fail = () => reject(signal?.reason ?? new Error('Orchestrator controller failed'));
    child.on('error', fail);
    child.stderr!.resume();
    child.stdout!.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1024 * 1024) { child.kill(); fail(); return; }
      chunks.push(chunk);
    });
    child.once('close', code => code === 0 ? resolve(Buffer.concat(chunks).toString('utf8')) : fail());
    child.once('message', async (message: unknown) => {
      if (!message || typeof message !== 'object' || !('classify' in message)) return;
      if (limits?.mode === 'off' || !isRouteRequest(message.classify)) {
        if (child.connected) child.send({ failed: true }, () => {});
        return;
      }
      const timeout = AbortSignal.timeout(feature.timeoutMs);
      let reply: object = { failed: true };
      try {
        const deadline = AbortSignal.any([timeout, ...[signal, ctx.signal].filter((s): s is AbortSignal => !!s)]);
        const {key, result} = await classify(ctx, message.classify, deadline, 'orchestrator');
        child.once('message', (ack: unknown) => {
          if (ack && typeof ack === 'object' && 'applied' in ack && ack.applied === true) applied('orchestrator');
        });
        const u = result.usage;
        reply = { classifier:key, answers:result.answers, usage:u && {
          input_tokens:u.input + u.cacheRead + u.cacheWrite || undefined, output_tokens:u.output || undefined,
        }};
      } catch { /* The controller keeps its local route. */ }
      if (child.connected) child.send(reply, () => {});
    });
    child.stdin!.on("error", () => reject(new Error("Orchestrator controller input failed")));
    child.stdin!.end(JSON.stringify(input));
  });
  let response: Response;
  try { response = JSON.parse(stdout); }
  catch { throw new Error("Invalid orchestrator response"); }
  const stage = response?.stage;
  if (!response?.summary || typeof response.summary !== "object" || Array.isArray(response.summary) ||
    (stage != null && (typeof stage.prompt !== "string" || typeof stage.token !== "string" ||
      typeof stage.role !== "string" || (stage.effort !== undefined && !efforts.includes(stage.effort)) ||
      (stage.difficulty !== undefined && (!Number.isFinite(stage.difficulty) || stage.difficulty < 0 || stage.difficulty > 3)) ||
      (stage.tier != null && !tiers.has(stage.tier)) || !Number.isFinite(stage.seconds) || stage.seconds <= 0))) {
    throw new Error("Invalid orchestrator response");
  }
  return response;
}

// Choose against the resolved child, including same-provider fallback, never the parent's capabilities.
export function stageEffort(model: NonNullable<ExtensionContext['model']>, stage: Pick<Stage, 'effort' | 'difficulty'>,
  inherited?: Effort): Effort {
  if (stage.effort !== undefined) return clampThinkingLevel(model, stage.effort);
  if (stage.difficulty === undefined) return clampThinkingLevel(model, inherited ?? 'off');
  const levels = getSupportedThinkingLevels(model);
  return levels[Math.round(stage.difficulty / 3 * (levels.length - 1))] ?? 'off';
}

export async function runStage(ctx: ExtensionContext, stage: Stage, parent?: AbortSignal, customTools: ToolDefinition[] = [],
  accounting?: {plan:string; record:ExtensionAPI['appendUsage']}) {
  parent?.throwIfAborted();
  const { cwd, model: current, modelRegistry } = ctx;
  if (!current) throw new Error("No current model");
  if (stage.provider && current.provider !== stage.provider) throw new Error("Preset provider changed");
  const tier = stage.tier;
  const subscription = stage.subscription_model !== undefined;
  if (subscription && (!["openai", "openai-codex"].includes(current.provider) || !modelRegistry.isUsingOAuth(current))) {
    throw new Error("Select a ChatGPT subscription in Pi");
  }
  const id = stage.subscription_model ?? (tier && (process.env[`FLOW_PI_${tier.toUpperCase()}`] ??
    (current.provider === stage.provider ? stage.provider_model : undefined)));
  const chosen = id ? modelRegistry.find(current.provider, id) : undefined;
  if (subscription && (!chosen || chosen.api !== (current.provider === "openai" ? "openai-responses" : "openai-codex-responses"))) throw new Error("Missing subscription model");
  const model = chosen ?? current;
  const before = ctx.getContextUsage?.()?.tokens;
  const start = performance.now();
  const timeout = AbortSignal.timeout(Math.ceil(stage.seconds * 1000));
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  const settingsManager = SettingsManager.inMemory({
    retry: { enabled: false }, compaction: { enabled: false }, cacheWarming: "off",
  });
  const modelRuntime = await ModelRuntime.create({ refreshOnCreate: false, signal });
  const native = modelRegistry.getRegisteredNativeProvider(model.provider);
  const config = modelRegistry.getRegisteredProviderConfig(model.provider);
  if (native) modelRuntime.registerNativeProvider(native);
  else if (config) modelRuntime.registerProvider(model.provider, config);

  if (subscription) {
    await modelRuntime.refresh({ allowNetwork: false, signal });
    if (!modelRuntime.isUsingSubscription(model.provider)) throw new Error("No active subscription");
  }
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir: getAgentDir(), settingsManager, noExtensions: true, disabledBuiltinExtensions: ["mcp", "llama", "codemode"],
    noSkills: true, noThemes: true, noContextFiles: true, noPromptTemplates: true,
    systemPrompt: `Your role is ${stage.role}. Respond only to the supplied stage prompt.`,
    appendSystemPromptOverride: () => [],
  });
  await resourceLoader.reload();
  signal.throwIfAborted();
  const tools = customTools.map(tool => tool.name);
  const { session, extensionsResult } = await createAgentSession({
    cwd, model, modelRuntime, settingsManager, resourceLoader, sessionManager: SessionManager.inMemory(cwd),
    tools, customTools, thinkingLevel: stageEffort(model, stage, ctx.thinkingLevel),
  });
  let failed = true;
  const abort = () => { void session.abort(); };
  try {
    signal.throwIfAborted();
    const active = session.getActiveToolNames();
    if (extensionsResult.extensions.length || active.length !== tools.length || active.some(name => !tools.includes(name))) throw new Error("Stage not isolated");
    let turns = 0;
    if (tools.length) session.subscribe(event => {
      if (event.type === 'turn_start' && ++turns > 6) abort();
    });
    signal.addEventListener("abort", abort, { once: true });
    await session.prompt(stage.prompt);
    signal.throwIfAborted();
    const last = session.messages.at(-1);
    if (turns > 6 || last?.role !== "assistant" || last.stopReason === "error" || last.stopReason === "aborted") {
      throw new Error("Stage failed");
    }
    failed = false;
    const { tokens, cost } = session.getSessionStats();
    const after = ctx.getContextUsage?.()?.tokens;
    return { reply: session.getLastAssistantText() ?? "", usage: {
      ...(tier ? { effort: session.thinkingLevel, model: `${model.provider}/${model.id}`, fallback: chosen ? null : "no_same_provider_model" } : {}),
      window_growth: before == null || after == null ? null : after - before,
      uncached_input: tokens.input, cached_input: tokens.cacheRead, cache_write: tokens.cacheWrite, output: tokens.output,
      cost: subscription ? null : cost, seconds: (performance.now() - start) / 1000,
    } };
  } finally {
    signal.removeEventListener("abort", abort);
    try {
      if (accounting) {
        const meta = {id:randomUUID(), plan:accounting.plan, role:stage.taskId ? stage.taskId+':'+stage.role : stage.role,
          seconds:(performance.now()-start)/1000, failed, subscription:subscription || modelRegistry.isUsingOAuth(current)};
        for (const msg of session.messages) {
          if (msg.role === 'assistant' && msg.usage) accounting.record(agentRecord(meta, model, current, msg.usage));
        }
      }
    } catch { /* Accounting must never cause a paid stage to be repeated. */ }
    session.dispose();
  }
}

export default function orchestrator(pi: ExtensionAPI) {
  const path = process.env.MANAGED_FLOW ?? bundledController;
  if (!path || !isAbsolute(path) || basename(path) !== "controller.ts" || !statSync(path, { throwIfNoEntry: false })?.isFile()) return;
  const presets = new Map<string, string>();
  function discover(ctx: ExtensionContext) {
    const provider = ctx.model?.provider;
    const query: { provider?: string; catalog?: Catalog } = { provider };
    pi.events?.emit("flow:presets", query);
    if (provider && query.catalog?.provider === provider) return query.catalog;
  }
  pi.registerCommand("flow-preset", {
    description: "Choose a model preset for new managed plans",
    async handler(args, ctx) {
      const choices = [...new Set(["gpt", ...Object.keys(discover(ctx)?.ladders ?? {}), "current"])];
      const name = args.trim() || await ctx.ui.select("Orchestrator preset", choices);
      if (!name) return;
      if (!choices.includes(name)) return ctx.ui.notify("Unknown preset", "error");
      presets.set(ctx.sessionManager.getSessionId(), name);
      ctx.ui.notify(`New plans: ${name}. Explicit plan settings take priority.`, "info");
    },
  });
  pi.registerTool({
    name: "orchestrate", label: "Orchestrator", executionMode: "sequential",
    description: "Run or resume one prepared plan by name. Return its state, open questions and evidence.",
    promptSnippet: "Run a prepared research, change or verification plan",
    promptGuidelines: [
      "Use orchestrate only for an existing named plan. Do not invent plan names or route ordinary chat or task calls through it.",
      "For managed work, split by independently verifiable outcome, not by file. Keep dependent edits and their tests together. Run prerequisites first.",
      "Stop for decisions, missing evidence or approval. Never approve your own plan. A worker reply is not acceptance.",
    ],
    parameters: Type.Object({ plan: Type.String({ pattern: PLAN.source }) }, { additionalProperties: false }),
    async execute(_id, { plan }, signal, update, ctx) {
      if (typeof plan !== "string" || !PLAN.test(plan)) throw new Error("Invalid orchestrator plan");
      const catalog = discover(ctx);
      const preset = presets.get(ctx.sessionManager.getSessionId());
      const records: Parameters<ExtensionAPI['appendUsage']>[0][] = [];
      const tracker = trackFlow(ctx.sessionManager.getSessionId(), plan, data => pi.events?.emit(FLOW_PROGRESS, data));
      const calls = () => agentCalls(records.map(record => ({...record,type:'usage'})));
      const accounting = {plan, record(entry:Parameters<ExtensionAPI['appendUsage']>[0]) {
        records.push(entry);
        pi.appendUsage?.(entry);
        tracker.spending(agentSpending(calls()));
      }};
      let state: Response;
      try {
        state = await controller(path, ctx, { plan }, preset, signal, catalog);
        for (let i = 0; state.stage && i < 3; i++) {
          const { stage } = state;
          tracker.stage(String(state.summary.state ?? stage.role));
          if (!stage.team) tracker.task('@stage', stage.role, 'running');
          const label = [plan, state.summary.state, stage.role, stage.tier].filter(Boolean).join(' · ');
          update?.({ content: [{ type: 'text', text: label }], details: { plan, state: state.summary.state, role: stage.role, tier: stage.tier } });
          const deadline = AbortSignal.any([AbortSignal.timeout(Math.ceil(stage.seconds * 1000)),
            ...[signal, ctx.signal].filter((s): s is AbortSignal => !!s)]);
          const result = stage.team ? await runTeam(stage, stage.team, deadline,
            (spec, childSignal, tools) => runStage(ctx, spec, childSignal, tools, accounting),
            (id, role, status, tier, info) => {
              tracker.task(id, role, status, info);
              update?.({
                content:[{type:'text', text:[plan,id,role,status,tier].filter(Boolean).join(' · ')}],
                details:{plan,id,role,status,tier},
              });
            }) : await runStage(ctx, stage, signal, [], accounting).catch(() => ({ reply: "" }));
          if (!stage.team && !signal?.aborted && !ctx.signal?.aborted) tracker.task('@stage',stage.role,result.reply ? 'completed' : 'failed');
          ctx.signal?.throwIfAborted();
          state = await controller(path, ctx, { plan, token: stage.token, ...result }, preset, signal, catalog);
        }
      } catch (error) {
        tracker.finish(signal?.aborted || ctx.signal?.aborted ? 'cancelled' : 'failed');
        throw error;
      }
      tracker.finish(String(state.summary.state ?? 'finished'));
      if (records.length && ctx.hasUI) {
        const rows = calls();
        if (rows.length) ctx.ui.notify(plan+' · '+agentSummary(rows)+' · /usage → 9', 'info');
      }
      return { content: [{ type: "text", text: JSON.stringify(state.summary) }], details: state.summary };
    },
  });
}
