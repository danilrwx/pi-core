import type { Catalog } from "../../flow/ladder.ts";
import { efforts, type Effort } from '../../flow/types.ts';
import { classifyRoute } from './cascade.ts';
import { classify } from '../lib/classifier.ts';
import { preview, classifierConfig, featureConfig } from '../lib/classifier-config.ts';
import { applied } from '../lib/classifier-stats.ts';
import { clampThinkingLevel, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import { fork } from "node:child_process";
import { statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import {
  createAgentSession, DefaultResourceLoader, getAgentDir, ModelRuntime, SessionManager, SettingsManager,
  type ExtensionAPI, type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const PLAN = /^[A-Za-z0-9_-]+$/;
type Tier = "weak" | "medium" | "strong";
const tiers = new Set(["weak", "medium", "strong"]);
type Stage = { tier?: Tier; effort?: Effort; difficulty?: number; provider?: string; provider_model?: string; subscription_model?: string; prompt: string; token: string; role: string; seconds: number };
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
      env: { ...process.env, FLOW_PRESET: preset ?? process.env.FLOW_PRESET ?? 'gpt', FLOW_CATALOG: JSON.stringify(catalog),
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
      if (limits?.mode === 'off') {
        if (child.connected) child.send({ failed: true }, () => {});
        return;
      }
      const timeout = AbortSignal.timeout(feature.timeoutMs);
      let reply: object = { failed: true };
      try {
        const request = message.classify as Parameters<typeof classify>[1];
        const deadline = AbortSignal.any([timeout, ...[signal, ctx.signal].filter((s): s is AbortSignal => !!s)]);
        const floor = 'escalationFloor' in message ? message.escalationFloor : undefined;
        const {key, result} = typeof floor === 'number' && limits?.mode === 'on'
          ? await classifyRoute(ctx, request, deadline, floor)
          : await classify(ctx, request, deadline, 'orchestrator');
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

async function runStage(ctx: ExtensionContext, stage: Stage, parent?: AbortSignal) {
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
  const { session, extensionsResult } = await createAgentSession({
    cwd, model, modelRuntime, settingsManager, resourceLoader, sessionManager: SessionManager.inMemory(cwd),
    tools: [], thinkingLevel: stageEffort(model, stage, ctx.thinkingLevel),
  });
  const abort = () => { void session.abort(); };
  try {
    signal.throwIfAborted();
    if (extensionsResult.extensions.length || session.getActiveToolNames().length) throw new Error("Stage not isolated");
    signal.addEventListener("abort", abort, { once: true });
    await session.prompt(stage.prompt);
    signal.throwIfAborted();
    const last = session.messages.at(-1);
    if (last?.role !== "assistant" || last.stopReason === "error" || last.stopReason === "aborted") {
      throw new Error("Stage failed");
    }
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
    session.dispose();
  }
}

export default function orchestrator(pi: ExtensionAPI) {
  const path = process.env.MANAGED_FLOW;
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
    name: "orchestrate", label: "Orchestrator", description: "Run a named managed plan and return its summary.",
    parameters: Type.Object({ plan: Type.String({ pattern: PLAN.source }) }, { additionalProperties: false }),
    async execute(_id, { plan }, signal, _update, ctx) {
      if (typeof plan !== "string" || !PLAN.test(plan)) throw new Error("Invalid orchestrator plan");
      const catalog = discover(ctx);
      const preset = presets.get(ctx.sessionManager.getSessionId());
      let state = await controller(path, ctx, { plan }, preset, signal, catalog);
      for (let i = 0; state.stage && i < 3; i++) {
        const { stage } = state;
        const result = await runStage(ctx, stage, signal).catch(() => ({ reply: "" }));
        state = await controller(path, ctx, { plan, token: stage.token, ...result }, preset, signal, catalog);
      }
      return { content: [{ type: "text", text: JSON.stringify(state.summary) }], details: state.summary };
    },
  });
}
