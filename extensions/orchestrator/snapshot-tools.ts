import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

const maxBytes = 64 * 1024;
const maxLargeBytes = 4 * 1024 * 1024;
const pageBytes = 32 * 1024;
const pathSchema = Type.String({ minLength: 1, maxLength: 1024 });

function safePath(path: string) {
  return typeof path === 'string' && path.length <= 1024 &&
    !/^~|[\\:\p{Cc}\p{Cs}]/u.test(path) && path.split('/').every(part =>
      part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' && !Object.hasOwn(Object.prototype, part));
}

function validText(value: unknown, limit = maxBytes): value is string {
  return typeof value === 'string' && value.length <= limit && Buffer.byteLength(value) <= limit &&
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

function integer(args: unknown, key: string, min: number, max: number) {
  if (!args || typeof args !== 'object') throw new Error('Expected tool arguments');
  const prop = Object.getOwnPropertyDescriptor(args, key);
  if (!prop) return undefined;
  const n: unknown = prop.value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) throw new Error('Invalid ' + key);
  return n;
}

// Offsets are string indices, not lines: even a multi-megabyte single line can be paged.
function readPage(text: string, offset: number, limit: number) {
  if (/[\uDC00-\uDFFF]/.test(text.charAt(offset))) throw new Error('Offset splits a Unicode character');
  let end = Math.min(offset + limit, text.length);
  if (/[\uDC00-\uDFFF]/.test(text.charAt(end))) end--;
  if (end === offset && offset < text.length) throw new Error('Limit splits a Unicode character');
  // Buffer.write never emits a partial UTF-8 character. Reserve space for the ASCII header.
  const buffer = Buffer.allocUnsafe(pageBytes - 128);
  const bytes = buffer.write(text.slice(offset, end));
  const body = buffer.toString('utf8', 0, bytes);
  const next = offset + body.length;
  return result(`[offset=${offset} total=${text.length} next=${next < text.length ? next : 'end'}]\n${body}`);
}

export function snapshotTools(files: Record<string, string>, writable: string[], changes: Map<string, string>, large = false): ToolDefinition[] {
  // Copy capabilities and text once. The caller's changes map is an output sink, not a source of authority.
  const view = new Map<string, string>();
  for (const path of Object.keys(files)) {
    if (!safePath(path)) continue;
    const text = Object.getOwnPropertyDescriptor(files, path)?.value;
    if (typeof text === 'string') view.set(path, text);
  }
  // Validate on first access, not once per file per delegate at construction time.
  const checked = new Set<string>();
  function read(path: string) {
    const text = view.get(path);
    if (text === undefined || checked.has(path)) return text;
    if (!validText(text, large ? maxLargeBytes : maxBytes)) {
      view.delete(path);
      return undefined;
    }
    checked.add(path);
    return text;
  }
  const allowed = new Set<string>();
  for (let i = 0; i < writable.length; i++) {
    const path = Object.getOwnPropertyDescriptor(writable, i)?.value;
    if (safePath(path)) allowed.add(path);
  }
  const tools: ToolDefinition[] = [{
    name: 'snapshot_read', label: 'Read snapshot',
    description: large
      ? 'Read a snapshot file (up to 4 MiB). Files over 64 KiB or explicit ranges return pages up to 32 KiB. Use zero-based UTF-16 offset and optional limit in UTF-16 units. Continue at next until end.'
      : 'Read one complete text file by exact snapshot-relative path, including staged edits (up to 64 KiB).',
    parameters: Type.Object({ path: pathSchema, ...(large ? {
      offset: Type.Optional(Type.Integer({ minimum: 0, maximum: maxLargeBytes })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: pageBytes })),
    } : {}) }, { additionalProperties: false }),
    async execute(_id, args, signal) {
      signal?.throwIfAborted();
      const text = read(field(args, 'path'));
      if (text === undefined) throw new Error('Snapshot file not available');
      if (large) {
        const offset = integer(args, 'offset', 0, text.length);
        const limit = integer(args, 'limit', 1, pageBytes);
        if (offset !== undefined || limit !== undefined || text.length > maxBytes || Buffer.byteLength(text) > maxBytes) {
          return readPage(text, offset ?? 0, limit ?? pageBytes);
        }
      }
      return result(text);
    },
  }, {
    name: 'snapshot_search', label: 'Search snapshot',
    description: large
      ? 'Find case-sensitive literal occurrences, optionally in one exact path. Returns path:line:offset=...:excerpt. Use the UTF-16 offset with snapshot_read. For more hits repeat the same query and path with the returned cursor.'
      : 'Search snapshot lines for a case-sensitive literal string, optionally in one exact path. Returns path:line:excerpt, up to 40 matches or 8 KiB.',
    parameters: Type.Object({
      query: Type.String({ minLength: 1, maxLength: 256 }), path: Type.Optional(pathSchema),
      ...(large ? { cursor: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })) } : {}),
    }, { additionalProperties: false }),
    async execute(_id, args, signal) {
      signal?.throwIfAborted();
      const query = field(args, 'query');
      if (!query || query.length > 256 || /[\r\n\0\p{Cs}]/u.test(query)) throw new Error('Expected a short, single-line literal');
      const filter = args && typeof args === 'object' && Object.hasOwn(args, 'path') ? field(args, 'path') : undefined;
      if (filter !== undefined && read(filter) === undefined) throw new Error('Snapshot file not available');
      const cursor = large ? integer(args, 'cursor', 0, Number.MAX_SAFE_INTEGER) ?? 0 : 0;
      const hits: string[] = [];
      let bytes = 0, base = 0;
      for (const path of view.keys()) {
        if (filter !== undefined && path !== filter) continue;
        const text = read(path);
        if (text === undefined) continue;
        // Cursor is a position in the filtered sequence of files, never a path or a grant.
        const start = Math.max(0, cursor - base);
        let line = 1, from = 0, to = -1;
        for (let at = text.indexOf(query, start); at >= 0; at = text.indexOf(query, large ? at + 1 : to + 1)) {
          while (to < at) {
            from = to + 1;
            if (from) line++;
            to = text.indexOf('\n', from);
            if (to < 0) to = text.length;
          }
          const excerpt = text.slice(Math.max(from, at - 80), Math.min(to, at + query.length + 80)).replace(/\p{Cs}/gu, '�');
          const hit = `${path}:${line}:${large ? 'offset=' + at + ':' : ''}${excerpt}`;
          bytes += Buffer.byteLength(hit) + 1;
          if (hits.length === 40 || bytes > 8192 - (large ? 40 : 16)) {
            const marker = large ? `[cursor=${base + at}]` : '[truncated]';
            return result([...hits, marker].join('\n'));
          }
          hits.push(hit);
        }
        base += text.length;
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
  if (large && allowed.size) tools.push({
    name:'snapshot_edit', label:'Edit snapshot', executionMode:'sequential',
    description:'Replace one unique literal in a writable file in memory. Include context to disambiguate. Use snapshot_read to inspect staged edits.',
    parameters:Type.Object({path:pathSchema, oldText:Type.String({minLength:1,maxLength:maxBytes}),newText:Type.String({maxLength:maxBytes})},{additionalProperties:false}),
    async execute(_id,args,signal) {
      signal?.throwIfAborted();
      const path=field(args,'path');
      if (!allowed.has(path)) throw new Error('Snapshot path not writable');
      const text=read(path), old=field(args,'oldText'), replacement=field(args,'newText');
      if (!old || !validText(old) || !validText(replacement) || text===undefined) throw new Error('Invalid edit or missing snapshot file');
      const at=text.indexOf(old);
      if (at<0 || at!==text.lastIndexOf(old)) throw new Error('Expected exactly one match, include more context');
      const next=text.slice(0,at)+replacement+text.slice(at+old.length);
      if (!validText(next)) throw new Error('Expected valid text of at most 64 KiB');
      view.set(path,next);
      changes.set(path,next);
      return result('Staged in memory');
    },
  });
  return tools;
}
