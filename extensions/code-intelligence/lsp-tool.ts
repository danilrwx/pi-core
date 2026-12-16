/**
 * LSP Tool Extension for pi-coding-agent
 *
 * Provides Language Server Protocol tool for:
 * - definitions, references, hover, signature help
 * - document symbols, diagnostics, workspace diagnostics
 * - rename, code actions
 *
 * Supported languages:
 *   - Dart/Flutter (dart language-server)
 *   - TypeScript/JavaScript (typescript-language-server)
 *   - Vue (vue-language-server)
 *   - Svelte (svelteserver)
 *   - Python (pyright-langserver)
 *   - Go (gopls)
 *   - Kotlin (kotlin-ls)
 *   - Swift (sourcekit-lsp)
 *   - Rust (rust-analyzer)
 *
 * Usage:
 *   pi --extension ./lsp-tool.ts
 *
 * Or use the combined lsp.ts extension for both hook and tool functionality.
 */

import * as path from "node:path";
import { Type, type Static } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { getOrCreateManager, formatDiagnostic, filterDiagnosticsBySeverity, uriToPath, resolvePosition, type SeverityFilter, type LSPManager, type FileDiagnosticsResult } from "../lib/lsp-core.js";

const PREVIEW_LINES = 10;

const DIAGNOSTICS_WAIT_MS_DEFAULT = 3000;

function diagnosticsWaitMsForFile(filePath: string): number {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".kt" || ext === ".kts") return 30000;
  if (ext === ".swift") return 20000;
  if (ext === ".rs") return 20000;
  return DIAGNOSTICS_WAIT_MS_DEFAULT;
}

const ACTIONS = ["definition", "references", "hover", "symbols", "diagnostics", "workspace-diagnostics", "signature", "rename", "codeAction"] as const;
const SEVERITY_FILTERS = ["all", "error", "warning", "info", "hint"] as const;

const LspParams = Type.Object({
  action: Type.Enum(ACTIONS, { type: "string" }),
  file: Type.Optional(Type.String({ description: "File path (required for most actions)" })),
  files: Type.Optional(Type.Array(Type.String(), { description: "File paths for workspace-diagnostics" })),
  line: Type.Optional(Type.Number({ description: "Line (1-indexed). Required for position-based actions unless query provided." })),
  column: Type.Optional(Type.Number({ description: "Column (1-indexed). Required for position-based actions unless query provided." })),
  endLine: Type.Optional(Type.Number({ description: "End line for range-based actions (codeAction)" })),
  endColumn: Type.Optional(Type.Number({ description: "End column for range-based actions (codeAction)" })),
  query: Type.Optional(Type.String({ description: "Symbol name filter (for symbols) or to resolve position (for definition/references/hover/signature)" })),
  newName: Type.Optional(Type.String({ description: "New name for rename action" })),
  severity: Type.Optional(Type.Enum(SEVERITY_FILTERS, { type: "string", description: 'Filter diagnostics: "all"|"error"|"warning"|"info"|"hint"' })),
});

type LspParamsType = Static<typeof LspParams>;

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error("aborted"));

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("aborted"));
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { cleanup(); resolve(value); },
      error => { cleanup(); reject(error); },
    );
  });
}

function isAbortedError(e: unknown): boolean {
  return e instanceof Error && e.message === "aborted";
}

function cancelledToolResult() {
  return toolResult("Cancelled", { cancelled: true });
}

type ExecuteArgs = {
  signal: AbortSignal | undefined;
  onUpdate: ((update: { content: Array<{ type: "text"; text: string }>; details?: Record<string, unknown> }) => void) | undefined;
  ctx: { cwd: string };
};

function isAbortSignalLike(value: unknown): value is AbortSignal {
  return !!value
    && typeof value === "object"
    && "aborted" in value
    && typeof (value as any).aborted === "boolean"
    && typeof (value as any).addEventListener === "function";
}

function isContextLike(value: unknown): value is { cwd: string } {
  return !!value && typeof value === "object" && typeof (value as any).cwd === "string";
}

function normalizeExecuteArgs(onUpdateArg: unknown, ctxArg: unknown, signalArg: unknown): ExecuteArgs {
  // Runtime >= 0.51: (signal, onUpdate, ctx)
  if (isContextLike(signalArg)) {
    return {
      signal: isAbortSignalLike(onUpdateArg) ? onUpdateArg : undefined,
      onUpdate: typeof ctxArg === "function" ? ctxArg as ExecuteArgs["onUpdate"] : undefined,
      ctx: signalArg,
    };
  }

  // Runtime <= 0.50: (onUpdate, ctx, signal)
  if (isContextLike(ctxArg)) {
    return {
      signal: isAbortSignalLike(signalArg) ? signalArg : undefined,
      onUpdate: typeof onUpdateArg === "function" ? onUpdateArg as ExecuteArgs["onUpdate"] : undefined,
      ctx: ctxArg,
    };
  }

  throw new Error("Invalid tool execution context");
}

function formatLocation(loc: { uri: string; range?: { start?: { line: number; character: number } } }, cwd?: string): string {
  const abs = uriToPath(loc.uri);
  const display = cwd && path.isAbsolute(abs) ? path.relative(cwd, abs) : abs;
  const { line, character: col } = loc.range?.start ?? {};
  return typeof line === "number" && typeof col === "number" ? `${display}:${line + 1}:${col + 1}` : display;
}

function formatHover(contents: unknown): string {
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents)) return contents.map(c => typeof c === "string" ? c : (c as any)?.value ?? "").filter(Boolean).join("\n\n");
  if (contents && typeof contents === "object" && "value" in contents) return String((contents as any).value);
  return "";
}

function formatSignature(help: any): string {
  if (!help?.signatures?.length) return "No signature help available.";
  const sig = help.signatures[help.activeSignature ?? 0] ?? help.signatures[0];
  let text = sig.label ?? "Signature";
  if (sig.documentation) text += `\n${typeof sig.documentation === "string" ? sig.documentation : sig.documentation?.value ?? ""}`;
  if (sig.parameters?.length) {
    const params = sig.parameters.map((p: any) => typeof p.label === "string" ? p.label : Array.isArray(p.label) ? p.label.join("-") : "").filter(Boolean);
    if (params.length) text += `\nParameters: ${params.join(", ")}`;
  }
  return text;
}

function collectSymbols(symbols: any[], depth = 0, lines: string[] = [], query?: string): string[] {
  for (const sym of symbols) {
    const name = sym?.name ?? "<unknown>";
    if (query && !name.toLowerCase().includes(query.toLowerCase())) {
      if (sym.children?.length) collectSymbols(sym.children, depth + 1, lines, query);
      continue;
    }
    const loc = sym?.range?.start ? `${sym.range.start.line + 1}:${sym.range.start.character + 1}` : "";
    lines.push(`${"  ".repeat(depth)}${name}${loc ? ` (${loc})` : ""}`);
    if (sym.children?.length) collectSymbols(sym.children, depth + 1, lines, query);
  }
  return lines;
}

function formatWorkspaceEdit(edit: any, cwd?: string): string {
  const lines: string[] = [];
  
  if (edit.documentChanges?.length) {
    for (const change of edit.documentChanges) {
      if (change.textDocument?.uri) {
        const fp = uriToPath(change.textDocument.uri);
        const display = cwd && path.isAbsolute(fp) ? path.relative(cwd, fp) : fp;
        lines.push(`${display}:`);
        for (const e of change.edits || []) {
          const loc = `${e.range.start.line + 1}:${e.range.start.character + 1}`;
          lines.push(`  [${loc}] → "${e.newText}"`);
        }
      }
    }
  }
  
  if (edit.changes) {
    for (const [uri, edits] of Object.entries(edit.changes)) {
      const fp = uriToPath(uri);
      const display = cwd && path.isAbsolute(fp) ? path.relative(cwd, fp) : fp;
      lines.push(`${display}:`);
      for (const e of edits as any[]) {
        const loc = `${e.range.start.line + 1}:${e.range.start.character + 1}`;
        lines.push(`  [${loc}] → "${e.newText}"`);
      }
    }
  }
  
  return lines.length ? lines.join("\n") : "No edits.";
}

function formatCodeActions(actions: any[]): string[] {
  return actions.map((a, i) => {
    const title = a.title || a.command?.title || "Untitled action";
    const kind = a.kind ? ` (${a.kind})` : "";
    const isPreferred = a.isPreferred ? " ★" : "";
    return `${i + 1}. ${title}${kind}${isPreferred}`;
  });
}

function toolResult(text: string, details: unknown) {
  return { content: [{ type: "text" as const, text }], details };
}

function formatWorkspaceDiagnostics({ items }: FileDiagnosticsResult, severity: SeverityFilter, cwd: string) {
  const lines: string[] = [];
  let errors = 0, warnings = 0, filesWithIssues = 0;
  for (const item of items) {
    const display = cwd && path.isAbsolute(item.file) ? path.relative(cwd, item.file) : item.file;
    if (item.status !== "ok") {
      lines.push(`${display}: ${item.error || item.status}`);
      continue;
    }
    const filtered = filterDiagnosticsBySeverity(item.diagnostics, severity);
    if (!filtered.length) continue;
    filesWithIssues++;
    lines.push(`${display}:`);
    for (const diagnostic of filtered) {
      if (diagnostic.severity === 1) errors++;
      if (diagnostic.severity === 2) warnings++;
      lines.push(`  ${formatDiagnostic(diagnostic)}`);
    }
  }
  const summary = `Analyzed ${items.length} file(s): ${errors} error(s), ${warnings} warning(s) in ${filesWithIssues} file(s)`;
  return `${summary}\n\n${lines.join("\n") || "No diagnostics."}`;
}

async function diagnostics(manager: LSPManager, params: LspParamsType, { ctx, signal }: ExecuteArgs) {
  const { action, file, files } = params;
  const severity = params.severity || "all";
  const header = `action: ${action}\n` + (severity === "all" ? "" : `severity: ${severity}\n`);
  if (action === "workspace-diagnostics") {
    if (!files?.length) throw new Error('Action "workspace-diagnostics" requires a "files" array.');
    const wait = Math.max(...files.map(diagnosticsWaitMsForFile));
    const result = await abortable(manager.getDiagnosticsForFiles(files, wait), signal);
    return toolResult(header + formatWorkspaceDiagnostics(result, severity, ctx.cwd), result);
  }
  if (!file) throw new Error(`Action "${action}" requires a file path.`);
  const result = await abortable(manager.touchFileAndWait(file, diagnosticsWaitMsForFile(file)), signal);
  const filtered = filterDiagnosticsBySeverity(result.diagnostics, severity);
  let payload: string;
  if (result.unsupported) payload = `Unsupported: ${result.error || "No LSP for this file."}`;
  else if (!result.receivedResponse) payload = "Timeout: LSP server did not respond. Try again.";
  else payload = filtered.map(formatDiagnostic).join("\n") || "No diagnostics.";
  return toolResult(header + payload, { ...result, diagnostics: filtered });
}

async function queryServer(manager: LSPManager, params: LspParamsType, args: ExecuteArgs) {
  const { action, file, query, newName, endLine, endColumn } = params;
  const { ctx, signal } = args;
  if (action === "diagnostics" || action === "workspace-diagnostics") return diagnostics(manager, params, args);
  if (!file) throw new Error(`Action "${action}" requires a file path.`);

  let header = `action: ${action}\n` + (query ? `query: ${query}\n` : "");
  if (action === "symbols") {
    const symbols = await abortable(manager.getDocumentSymbols(file), signal);
    const matches = collectSymbols(symbols, 0, [], query);
    const empty = query ? `No symbols matching "${query}".` : "No symbols found.";
    return toolResult(header + (matches.join("\n") || empty), symbols);
  }

  const { line, column } = params;
  const fromQuery = line === undefined || column === undefined;
  const position = fromQuery ? query && await abortable(resolvePosition(manager, file, query), signal) : { line, column };
  if (!position) throw new Error(`Action "${action}" requires line/column or a query matching a symbol.`);
  if (fromQuery && position.line && position.column) header += `resolvedPosition: ${position.line}:${position.column}\n`;
  const at = [file, position.line, position.column] as const;
  switch (action) {
    case "definition":
    case "references": {
      const request = action === "definition" ? manager.getDefinition(...at) : manager.getReferences(...at);
      const locations = await abortable(request, signal);
      const lines = locations.map(loc => formatLocation(loc, ctx.cwd));
      if (!lines.length && action === "definition" && fromQuery) lines.push(at.join(":"));
      const empty = action === "definition" ? "No definitions found." : "No references found.";
      return toolResult(header + (lines.join("\n") || empty), locations);
    }
    case "hover": {
      const hover = await abortable(manager.getHover(...at), signal);
      return toolResult(header + (formatHover(hover?.contents) || "No hover information."), hover ?? null);
    }
    case "signature": {
      const help = await abortable(manager.getSignatureHelp(...at), signal);
      return toolResult(header + formatSignature(help), help ?? null);
    }
    case "rename": {
      if (!newName) throw new Error('Action "rename" requires a "newName" parameter.');
      const edit = await abortable(manager.rename(...at, newName), signal);
      const payload = edit ? `newName: ${newName}\n\n${formatWorkspaceEdit(edit, ctx.cwd)}` : "No rename available at this position.";
      return toolResult(header + payload, edit ?? null);
    }
    case "codeAction": {
      const actions = await abortable(manager.getCodeActions(...at, endLine, endColumn), signal);
      return toolResult(header + (formatCodeActions(actions).join("\n") || "No code actions available."), actions);
    }
  }
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "lsp",
    label: "LSP",
    description: `Query language server for definitions, references, types, symbols, diagnostics, rename, and code actions.

Actions: definition, references, hover, signature, rename (require file + line/column or query), symbols (file, optional query), diagnostics (file), workspace-diagnostics (files array), codeAction (file + position).
Use bash to find files: find src -name "*.ts" -type f`,
    parameters: LspParams,

    async execute(_toolCallId, params, onUpdateArg, ctxArg, signalArg) {
      const args = normalizeExecuteArgs(onUpdateArg, ctxArg, signalArg);
      if (args.signal?.aborted) return cancelledToolResult();
      args.onUpdate?.({ content: [{ type: "text", text: "Working..." }], details: { status: "working" } });
      const manager = getOrCreateManager(args.ctx.cwd);
      try {
        return await queryServer(manager, params, args);
      } catch (e) {
        if (args.signal?.aborted || isAbortedError(e)) return cancelledToolResult();
        throw e;
      }
    },

    renderCall(args, theme) {
      const params = args as LspParamsType;
      let text = theme.fg("toolTitle", theme.bold("lsp ")) + theme.fg("accent", params.action || "...");
      if (params.file) text += " " + theme.fg("muted", params.file);
      else if (params.files?.length) text += " " + theme.fg("muted", `${params.files.length} file(s)`);
      if (params.query) text += " " + theme.fg("dim", `query="${params.query}"`);
      else if (params.line !== undefined && params.column !== undefined) text += theme.fg("warning", `:${params.line}:${params.column}`);
      if (params.severity && params.severity !== "all") text += " " + theme.fg("dim", `[${params.severity}]`);
      return new Text(text, 0, 0);
    },

    renderResult(result, options, theme) {
      if (options.isPartial) return new Text(theme.fg("warning", "Working..."), 0, 0);

      const textContent = (result.content?.find((c: any) => c.type === "text") as any)?.text || "";
      const lines = textContent.split("\n");

      let headerEnd = 0;
      for (let i = 0; i < lines.length; i++) {
        if (/^(action|query|severity|resolvedPosition):/.test(lines[i])) headerEnd = i + 1;
        else break;
      }

      const header = lines.slice(0, headerEnd);
      const content = lines.slice(headerEnd);
      const maxLines = options.expanded ? content.length : PREVIEW_LINES;
      const display = content.slice(0, maxLines);
      const remaining = content.length - maxLines;

      let out = header.map((l: string) => theme.fg("muted", l)).join("\n");
      if (display.length) {
        if (out) out += "\n";
        out += display.map((l: string) => theme.fg("toolOutput", l)).join("\n");
      }
      if (remaining > 0) out += theme.fg("dim", `\n... (${remaining} more lines)`);

      return new Text(out, 0, 0);
    },
  });
}
