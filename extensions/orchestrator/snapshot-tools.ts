import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

const maxBytes = 64 * 1024;
const pathSchema = Type.String({ minLength: 1, maxLength: 1024 });

function safePath(path: string) {
  return typeof path === 'string' && path.length <= 1024 &&
    !/^~|[\\:\p{Cc}\p{Cs}]/u.test(path) && path.split('/').every(part =>
      part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' && !Object.hasOwn(Object.prototype, part));
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= maxBytes && Buffer.byteLength(value) <= maxBytes &&
    !/[\0\p{Cs}]/u.test(value);
}

// Read data properties only: never follow the prototype chain or call accessors.
function field(input: unknown, key: string): string {
  const value = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, key)?.value : undefined;
  if (typeof value !== 'string') throw new Error('Expected a string field');
  return value;
}

function result(text: string) {
  return { content: [{ type: 'text' as const, text }], details: {} };
}

export function snapshotTools(files: Record<string, string>, writable: string[], changes: Map<string, string>): ToolDefinition[] {
  // Copy capabilities and text once. The caller's changes map is an output sink, not a source of authority.
  const view = new Map<string, string>();
  for (const path of Object.keys(files)) {
    if (!safePath(path)) continue;
    const text = Object.getOwnPropertyDescriptor(files, path)?.value;
    if (validText(text)) view.set(path, text);
  }
  const allowed = new Set<string>();
  for (let i = 0; i < writable.length; i++) {
    const path = Object.getOwnPropertyDescriptor(writable, i)?.value;
    if (safePath(path)) allowed.add(path);
  }
  const tools: ToolDefinition[] = [{
    name: 'snapshot_read', label: 'Read snapshot',
    description: 'Read one complete text file by exact snapshot-relative path, including staged edits (up to 64 KiB).',
    parameters: Type.Object({ path: pathSchema }, { additionalProperties: false }),
    async execute(_id, args, signal) {
      signal?.throwIfAborted();
      const text = view.get(field(args, 'path'));
      if (text === undefined) throw new Error('Snapshot file not available');
      return result(text);
    },
  }, {
    name: 'snapshot_search', label: 'Search snapshot',
    description: 'Search snapshot lines for a case-sensitive literal string. Returns path:line:excerpt, up to 40 matches or 8 KiB.',
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: 256 }) }, { additionalProperties: false }),
    async execute(_id, args, signal) {
      signal?.throwIfAborted();
      const query = field(args, 'query');
      if (!query || query.length > 256 || /[\r\n\0]/.test(query)) throw new Error('Expected a short, single-line literal');
      const hits: string[] = [];
      let bytes = 0;
      for (const [path, text] of view) {
        for (const [index, line] of text.split('\n').entries()) {
          const at = line.indexOf(query);
          if (at < 0) continue;
          const excerpt = line.slice(Math.max(0, at - 80), at + query.length + 80).replace(/\p{Cs}/gu, '�');
          const hit = `${path}:${index + 1}:${excerpt}`;
          bytes += Buffer.byteLength(hit) + 1;
          if (hits.length === 40 || bytes > 8192 - 16) return result([...hits, '[truncated]'].join('\n'));
          hits.push(hit);
        }
      }
      return result(hits.join('\n') || 'No matches');
    },
  }];
  if (allowed.size) tools.push({
    name: 'snapshot_write', label: 'Stage snapshot file', executionMode: 'sequential',
    description: 'Stage a complete text file in memory at an explicitly writable snapshot path (maximum 64 KiB).',
    parameters: Type.Object({ path: pathSchema, content: Type.String({ maxLength: maxBytes }) }, { additionalProperties: false }),
    async execute(_id, args, signal) {
      signal?.throwIfAborted();
      const path = field(args, 'path');
      if (!allowed.has(path)) throw new Error('Snapshot path not writable');
      const content = field(args, 'content');
      if (!validText(content)) throw new Error('Expected valid text of at most 64 KiB');
      changes.set(path, content);
      view.set(path, content);
      return result('Staged in memory');
    },
  });
  return tools;
}
