import { legacyAgentPricing } from '../lib/agent-usage.ts';
/**
 * Compact local usage accounting.
 *
 * This is intentionally smaller than a full dashboard: it reads persisted
 * assistant/compaction/summary usage, caches per-file extraction by mtime/size,
 * and exposes period summaries for /usage. No provider subscription limits are
 * invented; the bars show observed context and cache reuse.
 */

import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { basename, join } from "node:path";
import {
  getAgentDir,
  SessionManager,
  withFileMutationQueue,
  type ExtensionContext,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";

export interface UsagePoint {
  id: string;
  sessionId: string;
  timestamp: number;
  provider: string;
  model: string;
  cost?: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  source: "assistant" | "auxiliary";
}

export interface Totals {
  cost: number;
  unknownCosts: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  messages: number;
}

export interface ModelTotal extends Totals { provider: string; model: string }

export interface Summary extends Totals { models: ModelTotal[] }

export interface UsageData {
  currentSessionId: string;
  economics?: ReturnType<typeof contextEconomics>;
  current: Summary;
  today: Summary;
  week: Summary;
  month: Summary;
  all: Summary;
  prices?: ModelPrice[];
  context?: { tokens: number; contextWindow: number };
}

/** The five tabs of the usage panel, in reading order. */
export const USAGE_PERIODS = [
  { key: "session", label: "session" },
  { key: "day", label: "today" },
  { key: "week", label: "week" },
  { key: "month", label: "month" },
  { key: "all", label: "all time" },
] as const;

export type UsagePeriod = typeof USAGE_PERIODS[number]["key"];

const CACHE_VERSION = 3;
const CACHE_FILE = "usage-cache.json";

interface CachedFile {
  size: number;
  mtimeMs: number;
  sessionId: string;
  points: UsagePoint[];
}
interface CacheFile { version: number; files: Record<string, CachedFile> }

function finite(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}
// Pi also writes zero totals for models without pricing metadata.
export function costOf(usage: any): number | undefined {
  const value = usage?.cost?.total ?? usage?.cost;
  const n = typeof value === "string" ? Number(value) : value;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

type Rates = Partial<Record<"input" | "output" | "cacheRead" | "cacheWrite", number>>;
export interface ModelPrice { provider: string; model: string; rates?: Rates }

export function modelPrices(ctx: ExtensionContext, models: ModelTotal[]): ModelPrice[] {
  const active = ctx.model;
  const prices: ModelPrice[] = [];
  if (active) prices.push({ provider: active.provider, model: active.id, rates: active.cost });
  for (const { provider, model } of models) {
    if (provider === active?.provider && model === active.id) continue;
    if (provider === "tools" && model === "summaries") continue;
    prices.push({ provider, model, rates: ctx.modelRegistry.find(provider, model)?.cost });
  }
  return prices;
}
function timestampOf(value: unknown, fallback = Date.now()): number {
  const ms = typeof value === "string" ? Date.parse(value) : Number(value);
  return Number.isFinite(ms) ? ms : fallback;
}
function emptyTotals(): Totals {
  return { cost: 0, unknownCosts: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, messages: 0 };
}
function addPoint(target: Totals, point: UsagePoint): void {
  if (point.cost !== undefined && point.cost > 0 && Number.isFinite(point.cost)) target.cost += point.cost;
  else target.unknownCosts++;
  target.input += point.input;
  target.output += point.output;
  target.cacheRead += point.cacheRead;
  target.cacheWrite += point.cacheWrite;
  target.messages++;
}

export function summarize(points: UsagePoint[], since = 0, until = Number.POSITIVE_INFINITY): Summary {
  const totals = emptyTotals();
  const models = new Map<string, ModelTotal>();
  for (const point of points) {
    if (point.timestamp < since || point.timestamp >= until) continue;
    addPoint(totals, point);
    const key = `${point.provider}\0${point.model}`;
    let model = models.get(key);
    if (!model) {
      model = { provider: point.provider, model: point.model, ...emptyTotals() };
      models.set(key, model);
    }
    addPoint(model, point);
  }
  return {
    ...totals,
    models: [...models.values()].sort((a, b) => b.cost - a.cost || b.messages - a.messages || a.model.localeCompare(b.model)),
  };
}

export function startOfDay(now = Date.now()): number {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}
export function startOfMonth(now = Date.now()): number {
  const date = new Date(startOfDay(now));
  date.setDate(1);
  return date.getTime();
}
export function startOfWeek(now = Date.now()): number {
  const date = new Date(startOfDay(now));
  const mondayOffset = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - mondayOffset);
  return date.getTime();
}

export function formatCost({ cost, unknownCosts }: Pick<Totals, "cost" | "unknownCosts">): string {
  if (!unknownCosts) return formatMoney(cost);
  return cost > 0 ? formatMoney(cost) + " + ?" : "unknown";
}

export function formatMoney(value?: number): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) return "unknown";
  if (value === 0) return "$0";
  if (value < 0.0001) return "<$0.0001";
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (value >= 0.1) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(4)}`;
}

export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}k`;
  return String(Math.round(value));
}

export function cacheRate(summary: Totals): number {
  const prompt = summary.input + summary.cacheRead + summary.cacheWrite;
  return prompt > 0 ? summary.cacheRead / prompt : 0;
}

function pointFromEntry(entry: any, sessionId: string, fallbackModel?: { provider: string; model: string }): UsagePoint | undefined {
  const usage = entry?.usage ?? entry?.message?.usage;
  if (!usage) return;
  const message = entry?.message;
  const agent = legacyAgentPricing(entry);
  const provider = String(message?.provider ?? entry?.provider ?? fallbackModel?.provider ?? "unknown");
  const model = String(message?.model ?? entry?.model ?? fallbackModel?.model ?? "unknown");
  const id = String(entry?.id ?? `${sessionId}:${entry?.timestamp ?? ""}:${provider}:${model}`);
  return {
    id,
    sessionId,
    timestamp: timestampOf(entry?.timestamp ?? message?.timestamp),
    provider,
    model,
    cost: agent ? (agent.subscription ? undefined : usage.cost.totalFromProvider ? costOf(usage) : agent.price) : costOf(usage),
    input: finite(usage.input ?? usage.inputTokens),
    output: finite(usage.output ?? usage.outputTokens),
    cacheRead: finite(usage.cacheRead),
    cacheWrite: finite(usage.cacheWrite),
    source: entry?.type === "message" ? "assistant" : "auxiliary",
  };
}

/** Parse a branch already loaded by the session manager. */
export function parseBranch(entries: any[], sessionId: string): UsagePoint[] {
  const points: UsagePoint[] = [];
  let current: { provider: string; model: string } | undefined;
  for (const entry of entries) {
    if (entry?.type === "model_change") {
      current = { provider: String(entry.provider ?? "unknown"), model: String(entry.modelId ?? "unknown") };
      if (entry.provider || entry.modelId) continue;
    }
    if (entry?.type === "message" && entry.message?.role === "assistant") {
      const point = pointFromEntry(entry, sessionId, current);
      if (point) points.push(point);
      continue;
    }
    if (entry?.type === "compaction" || entry?.type === "branch_summary") {
      const point = pointFromEntry({ ...entry, provider: "tools", model: "summaries" }, sessionId);
      if (point) points.push({ ...point, source: "auxiliary" });
      continue;
    }
    if (entry?.type === "usage") {
      const point = pointFromEntry(entry, sessionId);
      if (point) points.push({ ...point, source: "auxiliary" });
    }
  }
  return points;
}

/** Parse one session JSONL file, skipping non-accounting lines. */
export async function parseSessionFile(path: string): Promise<{ sessionId: string; points: UsagePoint[] }> {
  let sessionId = basename(path).replace(/^.*?_/, "").replace(/\.jsonl$/, "");
  const points: UsagePoint[] = [];
  let current: { provider: string; model: string } | undefined;
  let lineNumber = 0;
  const stream = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      lineNumber++;
      if (!line.includes('"usage"') && !line.includes('"model_change"') && !line.includes('"type":"session"')) continue;
      let entry: any;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry?.type === "session" && typeof entry.id === "string") { sessionId = entry.id; continue; }
      if (entry?.type === "model_change") {
        current = { provider: String(entry.provider ?? "unknown"), model: String(entry.modelId ?? "unknown") };
        continue;
      }
      if (entry?.type === "message" && entry.message?.role === "assistant") {
        const point = pointFromEntry({ ...entry, id: entry.id ?? `${sessionId}:${lineNumber}` }, sessionId, current);
        if (point) points.push(point);
        continue;
      }
      if (entry?.type === "compaction" || entry?.type === "branch_summary") {
        const point = pointFromEntry({ ...entry, provider: "tools", model: "summaries", id: entry.id ?? `${sessionId}:${lineNumber}` }, sessionId);
        if (point) points.push({ ...point, source: "auxiliary" });
        continue;
      }
      if (entry?.type === "usage") {
        const point = pointFromEntry({ ...entry, id: entry.id ?? `${sessionId}:${lineNumber}` }, sessionId);
        if (point) points.push({ ...point, source: "auxiliary" });
      }
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  return { sessionId, points };
}

async function loadCache(): Promise<CacheFile> {
  try {
    const data = JSON.parse(await readFile(join(getAgentDir(), CACHE_FILE), "utf8")) as CacheFile;
    if (data?.version === CACHE_VERSION && data.files && typeof data.files === "object") return data;
  } catch { /* Missing/corrupt cache is an empty cache. */ }
  return { version: CACHE_VERSION, files: {} };
}

async function saveCache(cache: CacheFile): Promise<void> {
  const path = join(getAgentDir(), CACHE_FILE);
  await withFileMutationQueue(path, async () => {
    await mkdir(getAgentDir(), { recursive: true, mode: 0o700 });
    const temp = `${path}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(cache), { mode: 0o600 });
    await rename(temp, path);
  });
}

async function pooled<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      await run(items[index]);
    }
  });
  await Promise.all(workers);
}

const toolFamilies = new Set(['read', 'grep', 'find', 'ls', 'edit', 'write', 'codemode', 'background_job', 'output_read', 'rg', 'kubectl', 'glab']);
const amount = () => ({ cost: 0, unknownCosts: 0 });
function charge(sum: ReturnType<typeof amount>, value?: number) {
  if (value !== undefined && Number.isFinite(value) && value >= 0) sum.cost += value;
  else sum.unknownCosts++;
}

const tokens = (n: number | undefined) => n !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
function sumTokens(a?: number, b?: number) {
  return a === undefined || b === undefined ? undefined : tokens(a + b);
}

export function coldDrop(previous: number, current: number, prompt: number) {
  return prompt >= 4000 && current < .5 && previous - current >= .35;
}

// A pause ends at the first user message, not when the model finishes responding.
export function resumeShadow(branch: readonly SessionEntry[]) {
  const buckets = ['5–15', '15–60', '>60'].map(minutes => ({ minutes, count: 0, cold: 0, measured: 0, fresh: 0 as number | undefined, cached: 0 as number | undefined }));
  let previous: { at: number; provider: string; model: string; hit?: number } | undefined;
  let pause: number | undefined, totalFresh: number | undefined = 0;
  for (const entry of branch) {
    if (entry.type === 'compaction' || entry.type === 'branch_summary' || entry.type === 'model_change') {
      previous = pause = undefined;
    }
    if (entry.type !== 'message') continue;
    const msg = entry.message;
    if (msg.role === 'user' && previous && pause === undefined) {
      const at = Number.isFinite(msg.timestamp) ? msg.timestamp : Date.parse(entry.timestamp);
      pause = (at - previous.at) / 60000;
    }
    if (msg.role !== 'assistant') continue;
    if (!['stop', 'length', 'toolUse'].includes(msg.stopReason)) {
      previous = pause = undefined;
      continue;
    }
    const { provider, model, usage } = msg;
    const fresh = sumTokens(tokens(usage?.input), tokens(usage?.cacheWrite));
    const read = tokens(usage?.cacheRead), prompt = sumTokens(fresh, read);
    const hit = prompt && read !== undefined ? read / prompt : undefined;
    totalFresh = sumTokens(totalFresh, fresh);
    if (previous && provider && model && previous.provider === provider && previous.model === model &&
        pause !== undefined && Number.isFinite(pause) && pause >= 5) {
      const row = buckets[pause < 15 ? 0 : pause <= 60 ? 1 : 2];
      row.count++;
      row.fresh = sumTokens(row.fresh, fresh);
      row.cached = sumTokens(row.cached, read);
      if (previous.hit !== undefined && hit !== undefined && prompt !== undefined) {
        row.measured++;
        // Same cold observation as /cache, not evidence that a pause caused a miss.
        if (coldDrop(previous.hit, hit, prompt)) row.cold++;
      }
    }
    // Assistant timestamp is request start; prefer the journal's completion timestamp.
    const recorded = Date.parse(entry.timestamp);
    const at = Number.isFinite(recorded) ? recorded : sumTokens(tokens(msg.timestamp), tokens(msg.durationMs)) ?? NaN;
    previous = { at, provider, model, hit };
    pause = undefined;
  }
  return { buckets: buckets.filter(row => row.count), totalFresh };
}

// Active branch only. Never persist commands, call IDs or text in the usage cache.
export function contextEconomics(branch: readonly SessionEntry[]) {
  const split = { input: amount(), cacheRead: amount(), output: amount(), cacheWrite: amount() };
  const group = () => ({ count: 0, output: 0, measured: 0, reasoning: 0, reported: 0 });
  const generation = { withTools: group(), withoutTools: group() };
  const compactions = { count: 0, ...amount() };
  const following = { count: 0, ...amount(), input: 0, missingInput: 0 };
  const pending = new Map<string, string>();
  const bytes = new Map<string, number>();
  let after = false, records = 0;
  for (const entry of branch) {
    const msg = entry.type === 'message' ? entry.message : undefined;
    if (msg?.role === 'toolResult') {
      const family = msg.toolName === 'bash' ? pending.get(msg.toolCallId) ?? 'bash' :
        toolFamilies.has(msg.toolName) ? msg.toolName : 'other';
      pending.delete(msg.toolCallId);
      if (Array.isArray(msg.content)) for (const part of msg.content) {
        if (part?.type === 'text' && typeof part.text === 'string' && part.text) {
          bytes.set(family, (bytes.get(family) ?? 0) + Buffer.byteLength(part.text));
        }
      }
      continue;
    }
    if (msg?.role === 'assistant' && Array.isArray(msg.content) && ['stop','length','toolUse'].includes(msg.stopReason)) {
      const row = msg.content.some(part => part.type === 'toolCall') ? generation.withTools : generation.withoutTools;
      row.count++;
      const output = tokens(msg.usage?.output), reasoning = tokens(msg.usage?.reasoning);
      if (output !== undefined) {
        row.measured++;
        row.output += output;
        if (reasoning !== undefined && reasoning <= output) {
          row.reported++;
          row.reasoning += reasoning;
        }
      }
    }
    if (msg?.role === 'assistant' && Array.isArray(msg.content)) for (const call of msg.content) {
      if (call.type !== 'toolCall' || call.name !== 'bash' || !call.id || call.id.length > 512) continue;
      const command = call.arguments?.command;
      const family = typeof command === 'string' && /^\s*(rg|kubectl|glab|git|go|cat|npm|node)(?=\s|$)/.exec(command)?.[1];
      if (pending.size >= 256) pending.delete(pending.keys().next().value!);
      pending.set(call.id, family || 'bash');
    }
    const usage = msg?.role === 'assistant' ? msg.usage :
      entry.type === 'compaction' || entry.type === 'branch_summary' || entry.type === 'usage' ? entry.usage : undefined;
    if (entry.type === 'compaction') {
      compactions.count++;
      charge(compactions, costOf(usage));
      after = true;
    } else if (after && msg?.role === 'assistant' && ['stop', 'length', 'toolUse'].includes(msg.stopReason)) {
      // Consecutive compactions can share one next request. Count it only once.
      after = false;
      following.count++;
      charge(following, costOf(usage));
      if (usage && Number.isSafeInteger(usage.input) && usage.input >= 0) following.input += usage.input;
      else following.missingInput++;
    }
    if (!usage && entry.type !== 'compaction' && msg?.role !== 'assistant') continue;
    records++;
    for (const key of ['input', 'cacheRead', 'output', 'cacheWrite'] as const) {
      const value = usage?.cost?.[key];
      // An SDK zero with nonzero tokens can mean the model has no rate.
      charge(split[key], value === 0 && usage?.[key] !== 0 ? undefined : value);
    }
  }
  const tools = Array.from(bytes, ([family, bytes]) => ({ family, bytes }))
    .sort((a, b) => b.bytes - a.bytes || a.family.localeCompare(b.family)).slice(0, 5);
  return { records, split, generation, compactions, following, tools, resume: resumeShadow(branch) };
}

export async function collectUsage(ctx: ExtensionContext): Promise<UsageData> {
  const currentSessionId = ctx.sessionManager.getSessionId();
  const branch = ctx.sessionManager.getBranch();
  const branchPoints = parseBranch(branch, currentSessionId);
  const economics = contextEconomics(branch);
  const points = new Map<string, UsagePoint>();
  for (const point of branchPoints) points.set(point.id, point);

  const cache = await loadCache();
  const nextFiles: Record<string, CachedFile> = {};
  let changed = false;
  const paths = new Set<string>();
  try {
    const sessions = await SessionManager.listAll();
    for (const session of sessions) paths.add(session.path);
  } catch { /* Session listing is best effort. */ }
  const currentFile = ctx.sessionManager.getSessionFile();
  if (currentFile) paths.add(currentFile);

  const files = [...paths];
  await pooled(files, 8, async (path) => {
    let info;
    try { info = await stat(path); } catch { return; }
    if (!info.isFile()) return;
    const cached = cache.files[path];
    let record: CachedFile;
    if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
      record = cached;
    } else {
      try {
        const parsed = await parseSessionFile(path);
        record = { size: info.size, mtimeMs: info.mtimeMs, sessionId: parsed.sessionId, points: parsed.points };
      } catch {
        return;
      }
      changed = true;
    }
    nextFiles[path] = record;
    for (const point of record.points) if (!points.has(point.id)) points.set(point.id, point);
  });

  // Remove records for deleted/renamed files.
  if (Object.keys(cache.files).length !== Object.keys(nextFiles).length) changed = true;
  if (changed) {
    cache.files = nextFiles;
    await saveCache(cache).catch(() => {});
  }

  const allPoints = [...points.values()];
  const now = Date.now();
  const current = summarize(branchPoints);
  const context = ctx.getContextUsage();
  return {
    currentSessionId, economics,
    current,
    prices: modelPrices(ctx, current.models),
    today: summarize(allPoints, startOfDay(now), now + 1),
    week: summarize(allPoints, startOfWeek(now), now + 1),
    month: summarize(allPoints, startOfMonth(now), now + 1),
    all: summarize(allPoints, 0, now + 1),
    ...(context?.tokens != null ? { context: { tokens: context.tokens, contextWindow: context.contextWindow } } : {}),
  };
}
