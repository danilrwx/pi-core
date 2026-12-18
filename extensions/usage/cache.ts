import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { coldDrop, costOf, formatCost, formatMoney } from "./data.ts";
import { inspectPrefix, modelDigest, type Prefix } from "./prefix.ts";

interface Turn {
  index: number;
  output?: number;
  prompt?: number;
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  hit?: number;
  cost?: number;
  cold: boolean;
  aborted: boolean;
  diagnostic?: string;
  checkpoint?: string;
}
interface Session {
  history: Turn[];
  previous?: Prefix;
  pending?: ReturnType<typeof inspectPrefix>;
  model?: string;
  compacted?: boolean;
}
const MAX_TURNS = 2000;

export function pct(value: number): string { return `${Math.round(value * 100)}%`; }
export function formatTokens(value: number): string {
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}k`;
  return String(Math.round(value));
}
function bar(hit: number, width = 8): string {
  const filled = Math.max(0, Math.min(width, Math.round(hit * width)));
  return "█".repeat(filled) + "░".repeat(width - filled);
}
function pad(value: string, width: number, right = true): string {
  return right ? value.padStart(width) : value.padEnd(width);
}
export function formatCacheReport(turns: Turn[]): string {
  if (!turns.length) return "No turns recorded in this session yet.";
  let cost = 0, unknownCosts = 0, prompt = 0, cold = 0;
  let measured = 0, input = 0, reads = 0, writes = 0;
  for (const turn of turns) {
    if (turn.cost === undefined) unknownCosts++;
    else cost += turn.cost;
    if (turn.prompt !== undefined && turn.input !== undefined && turn.cacheRead !== undefined && turn.cacheWrite !== undefined) {
      measured++;
      input += turn.input;
      reads += turn.cacheRead;
      writes += turn.cacheWrite;
      prompt += turn.prompt;
    }
    if (turn.cold) cold++;
  }
  const lines = [
    `Cache · ${turns.length} turns · ${formatCost({ cost, unknownCosts })} · ${prompt ? pct(reads / prompt) + " cached (measured)" : "cache hit unknown"} · ${cold} cold`,
    `Input tokens (${measured}/${turns.length} turns): ` + (measured ? `new ${input} · cache read ${reads} · cache write ${writes}` : "unknown"),
    "",
    `${pad("TURN", 4)}  ${pad("PROMPT", 8)}  ${pad("HIT", 14, false)}  ${pad("COST", 8)}  ${pad("OUT", 7)}`,
    "─".repeat(52),
  ];
  const tokens = (n?: number) => n === undefined ? "—" : formatTokens(n);
  for (const turn of turns.slice(-10)) {
    const hit = turn.hit === undefined ? "unknown" : bar(turn.hit) + " " + pad(pct(turn.hit), 3);
    lines.push([pad(String(turn.index), 4), pad(tokens(turn.prompt), 8), pad(hit, 14, false),
      pad(formatMoney(turn.cost), 8), pad(tokens(turn.output), 7)].join("  ") + (turn.cold ? "  COLD" : ""));
    if (turn.diagnostic) lines.push("      " + turn.diagnostic);
  }
  const last = turns.slice().reverse().find(t => t.checkpoint);
  if (last) lines.push(`After compaction · turn ${last.index} · ${last.checkpoint}`);
  lines.push("Changes are possible causes only. Provider cache expiry is unknown.");
  return lines.join("\n");
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export default function cacheGuard(pi: ExtensionAPI) {
  const sessions = new Map<string, Session>();
  function session(ctx: ExtensionContext) {
    const id = ctx.sessionManager.getSessionId();
    if (!id) return;
    let state = sessions.get(id);
    if (!state) sessions.set(id, state = { history: [] });
    return state;
  }

  pi.on("turn_start", (_event, ctx) => {
    const state = session(ctx);
    if (state) state.pending = undefined;
  });
  pi.on("before_provider_request", (event, ctx) => {
    const state = session(ctx);
    // Retries replace the pending observation. Returning a value would replace the request.
    if (state) state.pending = inspectPrefix(event.payload, state.previous);
  });
  pi.on("turn_end", (event, context) => {
    const message = event.message;
    const state = session(context);
    if (!state) return;
    const pending = state.pending;
    state.pending = undefined;
    if (message?.role !== "assistant") return;
    const { history } = state;
    const previous = history.at(-1);
    const usage = message.usage;
    const input = count(usage?.input);
    const cacheRead = count(usage?.cacheRead);
    const cacheWrite = count(usage?.cacheWrite);
    const prompt = input !== undefined && cacheRead !== undefined && cacheWrite !== undefined
      ? count(input + cacheRead + cacheWrite) : undefined;
    const hit = prompt && cacheRead !== undefined ? cacheRead / prompt : undefined;
    const aborted = message.stopReason === "aborted" || message.stopReason === "error";
    const previousHit = previous?.hit;
    const cold = !aborted && !previous?.aborted && previousHit !== undefined && hit !== undefined
      && prompt !== undefined && coldDrop(previousHit, hit, prompt);
    const changes = pending?.changes ?? [];
    const model = modelDigest(message.provider, message.model);
    if (model && state.model && state.model !== model && !changes.includes("model")) changes.push("model");
    let checkpoint: string | undefined;
    if (state.compacted && !aborted) {
      changes.push("compaction");
      const before = state.previous;
      const diff = (key: 'system' | 'tools' | 'settings' | 'model') =>
        pending && before && before[key] === pending.current[key] ? 'same' : 'changed';
      const sections = pending && before
        ? `system ${diff('system')} · tools ${diff('tools')} · settings ${diff('settings')} · model ${diff('model')} · history ${pending.rewritten ? 'rewritten' : 'preserved'}`
        : 'prefix unknown';
      checkpoint = `${sections} · hit ${hit === undefined ? 'unknown' : pct(hit)}`;
    }
    const diagnostic = changes.length ? "Changed: " + changes.join(", ")
      : !previous ? "Baseline" : !pending || !state.previous ? "Prefix comparison unavailable" : "No observed prefix or settings changes";
    if (!aborted) {
      state.compacted = false;
      state.previous = pending?.current;
      state.model = model;
    }
    history.push({
      index: (previous?.index ?? 0) + 1, output: count(usage?.output), input, cacheRead, cacheWrite, prompt, hit,
      cost: costOf(usage), cold, aborted, diagnostic, checkpoint,
    });
    if (history.length > MAX_TURNS) history.splice(0, history.length - MAX_TURNS);
    if (cold) {
      context.ui.notify(`Cache dropped to ${pct(hit)} (was ${pct(previousHit)}) on a ${formatTokens(prompt)} prompt. ${diagnostic}. Cause unknown.`, "warning");
    }
  });

  pi.on("session_before_compact", (_event, context) => {
    context.ui.notify("Compacting context — the cached prefix may change.", "info");
  });
  pi.on("session_compact", (event, context) => {
    const state = session(context);
    if (state) state.compacted = true;
    const entry = event.compactionEntry;
    const before = count(entry?.tokensBefore);
    const after = count(entry && "estimatedTokensAfter" in entry ? entry.estimatedTokensAfter : undefined);
    const size = before === undefined ? "" : after === undefined ? ` (${formatTokens(before)} tokens before)`
      : ` (${formatTokens(before)} → ~${formatTokens(after)} tokens)`;
    context.ui.notify(`Compaction done${size}. Check /cache for the next measured hit rate.`, "info");
  });

  pi.on("session_shutdown", () => { sessions.clear(); });
  return {
    report: (ctx: ExtensionContext) => formatCacheReport(sessions.get(ctx.sessionManager.getSessionId())?.history ?? []),
    clear: (ctx: ExtensionContext) => sessions.delete(ctx.sessionManager.getSessionId()),
  };
}
