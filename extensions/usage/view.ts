import { localSavings, unfiltered } from '../lib/local-savings.ts';
import { collectContext, contextText, renderContext } from "./context.ts";
import { classifierStats } from "../lib/classifier-stats.ts";
import type { ExtensionAPI, ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { frameLines } from "../lib/frame.ts";
import {
  USAGE_PERIODS, cacheRate, collectUsage, formatCost, formatMoney, formatTokens,
  type ModelPrice, type Summary, type UsageData, type UsagePeriod,
} from "./data.ts";

interface ThemeLike { fg(token: string, text: string): string; bold(text: string): string; bg?(token: string, text: string): string }

function padRight(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}
function padLeft(text: string, width: number): string {
  return " ".repeat(Math.max(0, width - visibleWidth(text))) + text;
}
function bar(theme: ThemeLike, ratio: number, width = 12): string {
  const filled = Math.max(0, Math.min(width, Math.round((Number.isFinite(ratio) ? ratio : 0) * width)));
  return theme.fg("success", "█".repeat(filled)) + theme.fg("dim", "░".repeat(width - filled));
}

export function summaryFor(data: UsageData, period: UsagePeriod): Summary {
  switch (period) {
    case "session": return data.current;
    case "day": return data.today;
    case "week": return data.week;
    case "month": return data.month;
    default: return data.all;
  }
}

const tabs = [...USAGE_PERIODS, { key: "jev", label: "jev" },
  { key: "cache", label: "cache" }, { key: "context", label: "context" }] as const;
export type Tab = typeof tabs[number]["key"];

export function renderTabs(active: Tab, width: number, theme: ThemeLike): string {
  const parts = tabs.map((period) => {
    const text = ` ${period.label} `;
    if (period.key === active) return theme.bg ? theme.bg("selectedBg", theme.fg("text", text)) : theme.bold(text);
    return theme.fg("muted", text);
  });
  const strip = parts.join(width < 76 ? "" : " ");
  if (visibleWidth(strip) <= width) return strip;
  const compact = parts.map((part, i) => tabs[i].key === active ? part : theme.fg("muted", String(i + 1)));
  return truncateToWidth(compact.join(" "), width, "…");
}

interface Column {
  title: string;
  width: number;
  right: boolean;
  value(summary: Summary, model: Summary["models"][number]): string;
}

const COLUMNS: Column[] = [
  { title: "cost", width: 9, right: true, value: (_summary, model) => formatCost(model) },
  { title: "tokens", width: 7, right: true, value: (_summary, model) => formatTokens(model.input + model.output + model.cacheRead + model.cacheWrite) },
  { title: "in", width: 7, right: true, value: (_summary, model) => formatTokens(model.input) },
  { title: "out", width: 6, right: true, value: (_summary, model) => formatTokens(model.output) },
  { title: "cached", width: 7, right: true, value: (_summary, model) => formatTokens(model.cacheRead) },
  { title: "hit", width: 4, right: true, value: (_summary, model) => `${Math.round(cacheRate(model) * 100)}%` },
  { title: "msgs", width: 6, right: true, value: (_summary, model) => String(model.messages) },
];

/** The per-model table, dropping the least important columns on a narrow panel. */
export function renderModelTable(summary: Summary, width: number, theme: ThemeLike): string[] {
  // Two columns of prefix, two of gap before each numeric column.
  const nameWidth = (columns: Column[]) => width - 2 - columns.reduce((sum, column) => sum + column.width + 2, 0);

  let columns = [...COLUMNS];
  let name = nameWidth(columns);
  while (columns.length > 2 && name < 18) {
    columns = columns.slice(0, -1);
    name = nameWidth(columns);
  }
  name = Math.max(10, name);

  const header = `  ${padRight(theme.fg("dim", "model"), name)}${columns.map((column) => padLeft(theme.fg("dim", column.title), column.width + 2)).join("")}`;
  const lines = [header];
  if (!summary.models.length) {
    lines.push(theme.fg("dim", "  no recorded model usage in this period"));
    return lines;
  }
  summary.models.slice(0, 8).forEach((model, index) => {
    const label = `${model.provider}/${model.model}`;
    const shade = index % 2 === 1 ? "muted" : "text";
    lines.push(`  ${padRight(theme.fg(shade, truncateToWidth(label, name, "…")), name)}${columns.map((column) => padLeft(theme.fg(shade, column.value(summary, model)), column.width + 2)).join("")}`);
  });
  if (summary.models.length > 8) lines.push(theme.fg("dim", `  … ${summary.models.length - 8} more models`));
  return lines;
}

export function renderPrices(prices: ModelPrice[], width: number): string[] {
  if (!prices.length) return [];
  const rate = (n?: number) => n !== undefined && Number.isFinite(n) && n > 0 ? "$" + n : "unknown";
  const lines = ["Current rates · USD per 1M tokens"];
  for (const { provider, model, rates } of prices) {
    lines.push(`  ${provider}/${model}`,
      `    in ${rate(rates?.input)} · out ${rate(rates?.output)} · cache read ${rate(rates?.cacheRead)} · write ${rate(rates?.cacheWrite)}`);
  }
  return lines.flatMap(line => wrapTextWithAnsi(line, width));
}

export function renderClassifiers(rows: ReturnType<typeof classifierStats>, width: number): string[] {
  const lines = ["Jev · this process only"];
  if (!rows.length) lines.push("No classifier calls recorded.");
  for (const row of rows) {
    lines.push(`${row.feature} · ${row.model}`,
      `  ${row.calls} calls · ${row.errors} errors · ${row.applied} applied · avg ${row.avgMs} ms`,
      `  ${row.savedChars} chars saved · cost ${formatMoney(row.cost)}`);
  }
  return lines.flatMap(line => wrapTextWithAnsi(line, width));
}

function economicsLines({ economics }: UsageData, width: number) {
  if (!economics || (!economics.records && !economics.tools.length)) return [];
  const { split, compactions, following, tools } = economics;
  const lines = ['', 'Context economics · active branch'];
  if (economics.records) lines.push(
    `SDK estimates · cache read ${formatCost(split.cacheRead)} · fresh input ${formatCost(split.input)}`,
    `  output ${formatCost(split.output)} · cache write ${formatCost(split.cacheWrite)}`,
  );
  for (const [key, label] of [['withTools','with tool calls'],['withoutTools','without tool calls']] as const) {
    const row = economics.generation[key];
    if (!row.count) continue;
    const value = (n: number, known: number) => !known ? 'unknown' : known === row.count ? n : n + ' + ?';
    lines.push(`Output ${label} ×${row.count}: ${value(row.output,row.measured)} tokens · includes reasoning ${value(row.reasoning,row.reported)}`);
  }
  if (compactions.count) {
    lines.push(`Subsets, not extra charges · compactions ×${compactions.count}: ${formatCost(compactions)}`);
    const input = following.missingInput ? (following.input ? `${following.input} + ?` : 'unknown') : following.input;
    lines.push(following.count ? `First successful request after compaction ×${following.count}: ${formatCost(following)} · uncached input ${input} tokens` :
      'No successful request after compaction yet.');
  }
  if (tools.length) lines.push('Top tool results · UTF-8 text bytes', tools.map(t => `${t.family} ${t.bytes} B`).join(' · '));
  const { buckets, totalFresh } = economics.resume;
  if (buckets.length) {
    lines.push('', 'Smart Resume · shadow observations, not cache expiry',
      'First request after pause · fresh = input + cache writes',
      'Share of successful assistant fresh tokens · weighted cache hit');
    const pct = (n?: number, total?: number) => n !== undefined && total ? `${Math.round(100 * n / total)}%` : 'unknown';
    for (const { minutes, count, measured, cold, fresh, cached } of buckets) {
      const prompt = fresh !== undefined && cached !== undefined ? fresh + cached : undefined;
      lines.push(`${minutes} min ×${count} · cold ${measured ? `${cold}/${measured}` : 'unknown'} · hit ${pct(cached, prompt)} · fresh ${fresh ?? 'unknown'} (${pct(fresh, totalFresh)})`);
    }
  }
  return lines.flatMap(line => wrapTextWithAnsi(line, width));
}

function savingsLines(session:string) {
  const rows = localSavings(session);
  const missed = unfiltered(session);
  const total = rows.reduce((sum,row) => sum + row.bytes, 0);
  const lines = (rows: {category:string; count:number; bytes:number}[]) =>
    rows.map(r => '  ' + r.category + ' ×' + r.count + ': ' + r.bytes + ' B');
  return [
    ...(rows.length ? ['', 'Local filters · session in this process', total + ' UTF-8 bytes removed', ...lines(rows)] : []),
    ...(missed.length ? ['', 'Unfiltered Bash · ≥4 KiB · session', ...lines(missed)] : []),
  ];
}

export function renderUsage(data: UsageData, width: number, theme: ThemeLike, active: UsagePeriod | "jev" = "session"): string[] {
  const w = Math.max(40, width);
  const body = active === "jev" ? renderClassifiers(classifierStats(), w) : renderPeriod(data, w, theme, active);
  return [renderTabs(active, w, theme), theme.fg("dim", "─".repeat(w)), ...body];
}

function renderPeriod(data: UsageData, w: number, theme: ThemeLike, active: UsagePeriod): string[] {
  const summary = summaryFor(data, active);
  const prompt = summary.input + summary.cacheRead + summary.cacheWrite;
  const lines: string[] = [];

  lines.push(`${theme.fg("accent", theme.bold(formatCost(summary)))}${theme.fg("dim", `   ${summary.messages} messages · ${formatTokens(prompt + summary.output)} tokens`)}`);
  lines.push([
    theme.fg("muted", "in "), theme.fg("text", formatTokens(summary.input)),
    theme.fg("muted", " · out "), theme.fg("text", formatTokens(summary.output)),
    theme.fg("muted", " · cached "), theme.fg("text", formatTokens(summary.cacheRead)),
    theme.fg("muted", " · write "), theme.fg("text", formatTokens(summary.cacheWrite)),
    theme.fg("muted", " · hit "), theme.fg("accent", `${Math.round(cacheRate(summary) * 100)}%`),
  ].join(""));

  if (active === "session") {
    if (data.context && data.context.contextWindow > 0) {
      const ratio = data.context.tokens / data.context.contextWindow;
      lines.push(`${theme.fg("muted", "context")} ${bar(theme, ratio)} ${padLeft(`${Math.round(ratio * 100)}%`, 4)} ${theme.fg("dim", `${formatTokens(data.context.tokens)} / ${formatTokens(data.context.contextWindow)}`)}`);
    } else {
      lines.push(`${theme.fg("muted", "cache")}   ${bar(theme, cacheRate(summary))} ${padLeft(`${Math.round(cacheRate(summary) * 100)}%`, 4)}`);
    }
  } else {
    const since = {
      day: "since midnight", week: "since Monday", month: "since the 1st", all: "everything on this machine",
    }[active as Exclude<UsagePeriod, "session">];
    lines.push(theme.fg("dim", since));
  }

  if (summary.unknownCosts) lines.push(theme.fg("dim", `Unknown cost for ${summary.unknownCosts} messages`));
  lines.push("");
  lines.push(...renderModelTable(summary, w, theme));
  if (active === "session") lines.push(...economicsLines(data, w), ...savingsLines(data.currentSessionId));
  if (active === "session" && data.prices?.length) lines.push("", ...renderPrices(data.prices, w));
  return lines.map((line) => truncateToWidth(line, w, ""));
}

const plainTheme: ThemeLike = { fg: (_token, text) => text, bold: (text) => text };

/** Text mode (`ctx.hasUI === false`): every period, compact. */
function usageText(data: UsageData): string {
  const sections = USAGE_PERIODS.map((period) => {
    const summary = summaryFor(data, period.key);
    const prompt = summary.input + summary.cacheRead + summary.cacheWrite;
    return `${period.label}: ${formatCost(summary)} · ${summary.messages} messages · ${formatTokens(prompt + summary.output)} tokens · hit ${Math.round(cacheRate(summary) * 100)}%`;
  });
  const table = renderUsage(data, 80, plainTheme, "all").join("\n");
  return ["Usage", ...sections, ...economicsLines(data, 100), ...savingsLines(data.currentSessionId), "", table, "", ...renderPrices(data.prices ?? [], 100), "", ...renderClassifiers(classifierStats(), 100)].join("\n");
}

export async function showUsage(pi: ExtensionAPI, ctx: ExtensionCommandContext, start: Tab, report: () => string) {
  if (!ctx.hasUI) {
    if (start === "cache") return ctx.ui.notify(report(), "info");
    let content: string;
    switch (start) {
      case "context": content = contextText(await collectContext(pi, ctx)); break;
      case "jev": content = renderClassifiers(classifierStats(), 100).join("\n"); break;
      case "session": content = usageText(await collectUsage(ctx)); break;
      default: content = renderPeriod(await collectUsage(ctx), 100, plainTheme, start).join("\n");
    }
    pi.sendMessage({ customType: start === "context" ? "context" : "usage", content, display: true }, { triggerTurn: false });
    return;
  }

  // One snapshot per expensive source, shared by every visit in this overlay.
  let usage: Promise<UsageData> | undefined;
  let context: ReturnType<typeof collectContext> | undefined;
  type Render = (width: number, theme: Theme) => string[];
  async function load(tab: Tab): Promise<Render> {
    if (tab === "context") {
      const data = await (context ??= collectContext(pi, ctx));
      return (width, theme) => renderContext(data, width, theme);
    }
    if (tab === "cache") return width => report().split("\n").flatMap(line => wrapTextWithAnsi(line, width));
    if (tab === "jev") return width => renderClassifiers(classifierStats(), width);
    const data = await (usage ??= collectUsage(ctx));
    return (width, theme) => renderPeriod(data, width, theme, tab);
  }
  let render = await load(start);
  await ctx.ui.custom<void>((tui, theme, _keys, done) => {
    let index = tabs.findIndex(tab => tab.key === start);
    let offset = 0;
    let body: string[] = [];
    let width = -1;
    async function select(next: number) {
      index = next;
      offset = 0;
      render = () => ["Loading…"];
      width = -1;
      tui.requestRender();
      const loaded = await load(tabs[next].key).catch(() => () => ["Could not load this view."]);
      if (next !== index) return;
      render = loaded;
      width = -1;
      tui.requestRender();
    }
    return {
      render(currentWidth: number) {
        const tab = tabs[index].key;
        const inner = Math.max(20, currentWidth - 4);
        if (width !== currentWidth) {
          body = render(inner, theme);
          width = currentWidth;
        }
        const maxBody = Math.max(1, Math.floor((tui.terminal?.rows ?? 40) * 0.8) - 6);
        offset = Math.min(offset, Math.max(0, body.length - maxBody));
        return frameLines({
          theme, title: `usage · ${tabs[index].label}`, width: currentWidth,
          body: [renderTabs(tab, inner, theme), theme.fg("dim", "─".repeat(inner)), ...body.slice(offset, offset + maxBody)],
          footer: [theme.fg("dim", `←/→ or tab · 1-${tabs.length} jump · ↑/↓ scroll · Esc close`)],
        });
      },
      handleInput(input: string) {
        const step = matchesKey(input, "right") || matchesKey(input, "tab") || input === "l" ? 1
          : matchesKey(input, "left") || matchesKey(input, "shift+tab") || input === "h" ? -1 : 0;
        if (matchesKey(input, "up") || matchesKey(input, "down")) {
          offset = Math.max(0, offset + (matchesKey(input, "up") ? -1 : 1));
          tui.requestRender();
        } else if (step) void select((index + step + tabs.length) % tabs.length);
        else if (/^[1-9]$/.test(input) && Number(input) <= tabs.length) void select(Number(input) - 1);
        else if (matchesKey(input, "escape") || matchesKey(input, "ctrl+c") || input.toLowerCase() === "q" || matchesKey(input, "return")) done();
      },
      invalidate() { width = -1; },
    };
  }, { overlay: true, overlayOptions: { width: "80%", maxHeight: "80%", minWidth: 56, anchor: "center" } });
}
