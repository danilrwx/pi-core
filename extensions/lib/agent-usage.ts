// Read-only compatibility with usage entries written by the former orchestrator.
// A subscription has token counts but no per-call charge. Otherwise the journal
// carries the catalog estimate at the time of the call, not today's rates.
export function legacyAgentPricing(entry: {
  type?: string; kind?: string; note?: string; model?: string; provider?: string; usage?: { cost?: unknown };
} | undefined) {
  if (entry?.type !== "usage" || entry.kind !== "pi-core:agent:v1" || !entry.note || !entry.usage?.cost) return;
  try {
    const note = JSON.parse(entry.note);
    if (![note.id, note.plan, note.role, note.parent, entry.model, entry.provider].every(value =>
      typeof value === "string" && !/[\x00-\x1f\x7f-\x9f]/.test(value)) || !Number.isFinite(note.seconds) ||
      ![note.price, note.baseline].every(value => value === null || (Number.isFinite(value) && value > 0))) return;
    return { subscription: Boolean(note.subscription), price: typeof note.price === "number" ? note.price : undefined };
  } catch {
    // Malformed notes fall back to ordinary auxiliary usage accounting.
    return;
  }
}
