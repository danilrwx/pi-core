import { createHash } from "node:crypto";

// Keep one digest per section, never the payload, tool names, keys or messages.
export interface Prefix {
  system: string;
  tools: string;
  settings: string;
  model: string;
  count: number;
  history: string;
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Compare only the part already present in the last request. Appending a tool
// result or a new turn is normal. Feed messages separately to bound temporary strings.
export function inspectPrefix(payload: unknown, previous?: Prefix) {
  try {
    if (!payload || typeof payload !== "object") return;
    const p = payload as Record<string, unknown>;
    const items = p.messages ?? p.input ?? p.contents;
    if (!Array.isArray(items) && typeof items !== "string") return;
    const messages = Array.isArray(items) ? items : [items];
    // Chat providers can embed instructions and tool declarations in the transcript.
    // Compare those sections separately from the conversation that Pi replaces.
    const instructions: unknown[] = [], tools: unknown[] = [];
    const hash = createHash("sha256");
    let rewritten = !!previous && messages.length < previous.count;
    for (const [i, message] of messages.entries()) {
      if (message && typeof message === 'object') {
        if ((message.role === 'system' || message.role === 'developer') && message.content !== undefined) {
          instructions.push([message.role, message.content]);
        }
        if (message.tools !== undefined) tools.push(message.tools);
      }
      hash.update(JSON.stringify(message)).update("\n");
      if (previous && i + 1 === previous.count) rewritten = hash.copy().digest("hex") !== previous.history;
    }
    const current: Prefix = {
      count: messages.length, history: hash.digest("hex"),
      system: digest([p.system, p.instructions, p.systemInstruction, instructions]),
      tools: digest([p.tools, p.functions, tools]),
      model: digest([p.model]),
      // Do not fingerprint arbitrary metadata, headers or per-request tracing IDs.
      settings: digest([p.temperature, p.top_p, p.top_k, p.max_tokens, p.max_output_tokens,
        p.max_completion_tokens, p.thinking, p.reasoning, p.reasoning_effort, p.tool_choice,
        p.parallel_tool_calls, p.response_format, p.text, p.cache_control, p.prompt_cache_key,
        p.prompt_cache_retention, p.generationConfig, p.toolConfig]),
    };
    const changes: string[] = [];
    if (previous) {
      if (previous.system !== current.system || rewritten) changes.push("prefix");
      for (const key of ["tools", "settings", "model"] as const) {
        if (previous[key] !== current[key]) changes.push(key);
      }
    }
    return { current, changes, rewritten };
  } catch {
    // Unknown or non-JSON provider shapes must not interrupt a request or leak errors.
    return;
  }
}

export function modelDigest(provider: string, model: string) {
  return typeof model === "string" && model ? digest([typeof provider === "string" ? provider : null, model]) : undefined;
}
