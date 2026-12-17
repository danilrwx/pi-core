import { createHash } from 'node:crypto';

// Tool payloads are normally JSON. Skip exotic or oversized structures rather
// than invoking getters, retaining payloads, or mistaking truncated data for a match.
function fingerprint(value: unknown): string {
  const hash = createHash('sha256');
  let remaining = 1024;
  function visit(item: unknown, depth: number) {
    if (--remaining < 0 || depth > 12) throw new Error('Unsupported tool payload');
    if (item === null || typeof item !== 'object') {
      if (typeof item === 'string') hash.update(`s${item.length}:`).update(item, 'utf16le');
      else if (item == null || typeof item === 'boolean' || typeof item === 'number') hash.update(`${item};`);
      else throw new Error('Unsupported tool value');
      return;
    }
    const array = Array.isArray(item);
    const proto = Object.getPrototypeOf(item);
    if (!array && proto !== Object.prototype && proto !== null) throw new Error('Unsupported tool object');
    const keys = Object.keys(item);
    if (keys.length > remaining || (array && keys.length !== item.length)) throw new Error('Unsupported tool fields');
    hash.update(array ? '[' : '{');
    for (const key of array ? keys : keys.sort()) {
      const field = Object.getOwnPropertyDescriptor(item, key);
      if (!field || !('value' in field)) throw new Error('Unsupported tool accessor');
      visit(key, depth + 1);
      visit(field.value, depth + 1);
    }
    hash.update(array ? ']' : '}');
  }
  visit(value, 0);
  return hash.digest('hex');
}

/** One worker's advisory signal. Two consecutive unchanged revisits indicate
 * a stall; new evidence clears the streak without erasing cumulative counts. */
export function repetition() {
  const recent = new Map<string, string>();
  let repeatedReads = 0, repeatedCommands = 0, repeatedErrors = 0, streak = 0;

  function observe(tool: string, args: unknown, result: unknown, error: boolean): void {
    try {
      const read = tool === 'read' || tool.endsWith('_read');
      const command = !read && (tool === 'bash' || tool.endsWith('_bash') ||
        (args !== null && typeof args === 'object' && typeof Object.getOwnPropertyDescriptor(args, 'command')?.value === 'string'));
      if (!read && !command && !error) {
        // A successful edit or other operation can invalidate earlier evidence.
        recent.clear();
        streak = 0;
        return;
      }
      const key = fingerprint([tool, args]);
      // Ignore volatile wrapper metadata (timing, log IDs) when Pi returns content.
      const content = result && typeof result === 'object' ? Object.getOwnPropertyDescriptor(result, 'content') : undefined;
      const visible = content && 'value' in content ? content.value : result;
      const digest = fingerprint([error, visible]);
      if (recent.get(key) === digest) {
        if (read) repeatedReads++;
        if (command) repeatedCommands++;
        if (error) repeatedErrors++;
        streak++;
      } else streak = 0;
      recent.delete(key);
      recent.set(key, digest);
      if (recent.size > 64) recent.delete(recent.keys().next().value!);
    } catch {
      // Telemetry must not interrupt a tool or infer a stall from missing evidence.
      streak = 0;
    }
  }

  return { observe, report: () => ({ repeatedReads, repeatedCommands, repeatedErrors, stalled: streak >= 2 }) };
}
