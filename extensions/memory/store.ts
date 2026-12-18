import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";

export type MemoryScope = "global" | "project";
export type MemoryType = "feedback" | "project" | "reference" | "user";
export interface Memory {
  id: string;
  text: string; // For conditional rules the Markdown body is the lesson.
  trigger?: string;
  description: string;
  tags: string[];
  type: MemoryType;
  scope: MemoryScope;
  createdAt: string;
  updatedAt: string;
  importedFrom?: string;
  originSessionId?: string;
  revision?: number; // Only the active lesson enters normal retrieval.
}

export const MAX_MEMORIES = 500;
const MAX_TEXT = 20000;
const MAX_DESCRIPTION = 240;
const MAX_TAGS = 12;
const MAX_TAG = 64;
const INDEX = "MEMORY.md";

export function memoryRoot(): string {
  return process.env.PI_MEMORY_DIR || join(homedir(), ".pi", "agent", "memory");
}
/** Same project directory naming as Claude Code: /home/me/repo -> -home-me-repo. */
export function projectSlug(cwd: string): string {
  return `-${cwd.replace(/^\/+/, "").replace(/\/+/g, "-")}`;
}
export function projectMemoryDir(cwd: string): string { return join(memoryRoot(), "projects", projectSlug(cwd)); }
export function scopeDir(scope: MemoryScope, cwd: string): string {
  return scope === "global" ? join(memoryRoot(), "global") : projectMemoryDir(cwd);
}
export function claudeMemoryDir(cwd: string): string {
  const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  return join(config, "projects", projectSlug(cwd), "memory");
}

function clean(value: unknown, max: number, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  const text = value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").replace(/\s+/g, " ").trim();
  if (!text) throw new Error(`${label} must not be empty`);
  return text.slice(0, max);
}
/** Keep Markdown structure and line breaks; only strip terminal control characters. */
function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") throw new Error("text must be a string");
  const text = value.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim();
  if (!text) throw new Error("text must not be empty");
  return text.slice(0, max);
}
function cleanTags(input: unknown): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new Error("tags must be an array");
  return [...new Set(input.map((tag) => clean(tag, MAX_TAG, "tag").toLowerCase()))].slice(0, MAX_TAGS);
}
function slug(text: string, fallback: string): string {
  const base = text.toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").split("-").slice(0, 7).join("-").slice(0, 60);
  return base || fallback;
}
function yamlString(value: string): string {
  return JSON.stringify(value.replace(/\s+/g, " ").trim());
}
function titleOf(memory: Memory): string {
  return memory.description || memory.text.split("\n")[0].slice(0, 120) || memory.id;
}
function parseScalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try { return JSON.parse(trimmed) as string; } catch { /* Fall through. */ }
  }
  return trimmed.replace(/^'|'$/g, "");
}
function parseFrontmatter(raw: string, file: string, scope: MemoryScope): Memory | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  const body = (match ? match[2] : raw).trim();
  if (!body) return;
  const front = match ? match[1] : "";
  let name = basename(file, ".md");
  let description = "";
  let trigger: string | undefined;
  let type: MemoryType = scope === "global" ? "user" : "project";
  let modified = new Date(0).toISOString();
  let originSessionId: string | undefined;
  let importedFrom: string | undefined;
  const tags: string[] = [];
  let revision: number | undefined;
  let inMetadata = false;
  for (const line of front.split(/\r?\n/)) {
    if (/^metadata:\s*/.test(line)) { inMetadata = true; continue; }
    if (inMetadata && /^\s+tags:\s*$/.test(line)) continue;
    const nested = /^\s+([\w-]+):\s*(.*)$/.exec(line);
    if (inMetadata && nested) {
      const [, key, value] = nested;
      if (key === "type" && ["feedback", "project", "reference", "user"].includes(value.trim())) type = value.trim() as MemoryType;
      else if (key === "lessonRevision" && /^\d+$/.test(value)) revision = Number(value);
      else if (key === "modified" && value.trim()) modified = value.trim();
      else if (key === "originSessionId" && value.trim()) originSessionId = value.trim();
      else if (key === "importedFrom" && value.trim()) importedFrom = value.trim();
      continue;
    }
    const tag = /^\s+-\s+(.+)$/.exec(line);
    if (inMetadata && tag) { tags.push(parseScalar(tag[1]).toLowerCase()); continue; }
    const top = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!top) continue;
    const [, key, value] = top;
    if (key === "name") name = parseScalar(value) || name;
    else if (key === "description") description = parseScalar(value);
    else if (key === "trigger") trigger = clean(parseScalar(value), MAX_DESCRIPTION, "trigger");
  }
  return {
    id: name.replace(/[^a-zA-Z0-9._-]/g, "-"),
    text: body.slice(0, MAX_TEXT),
    ...(trigger ? { trigger } : {}),
    description: (description || trigger || body.split("\n")[0]).replace(/\s+/g, " ").slice(0, MAX_DESCRIPTION),
    tags: [...new Set(tags)].slice(0, MAX_TAGS),
    type,
    scope,
    ...(revision && trigger && name === lessonId(trigger) ? { revision } : {}),
    createdAt: modified,
    updatedAt: modified,
    ...(originSessionId ? { originSessionId } : {}),
    ...(importedFrom ? { importedFrom } : {}),
  };
}
function serialize(memory: Memory, history?: PriorLesson[]): string {
  const lines = [
    "---",
    `name: ${yamlString(memory.id)}`,
    `description: ${yamlString(memory.description)}`,
    ...(memory.trigger ? [`trigger: ${yamlString(memory.trigger)}`] : []),
    "metadata:",
    "  node_type: memory",
    `  type: ${memory.type}`,
    ...(memory.originSessionId ? [`  originSessionId: ${yamlString(memory.originSessionId)}`] : []),
    ...(memory.importedFrom ? [`  importedFrom: ${yamlString(memory.importedFrom)}`] : []),
    ...(history ? [`  lessonRevision: ${history.length + 1}`, `  superseded: ${JSON.stringify(history)}`] : []),
    `  modified: ${memory.updatedAt}`,
  ];
  if (memory.tags.length) {
    lines.push("  tags:");
    for (const tag of memory.tags) lines.push(`    - ${yamlString(tag)}`);
  }
  lines.push("---", "", memory.text, "");
  return lines.join("\n");
}
async function atomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(temp, content, { mode: 0o600 });
  await rename(temp, path);
}
async function updateIndex(dir: string): Promise<void> {
  const memories = await loadDir(dir, "project");
  const lines = memories
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
    .map((memory) => `- [${titleOf(memory).replace(/[[\]]/g, "")}](${memory.id}.md) — ${memory.description}`);
  await atomic(join(dir, INDEX), lines.length ? `${lines.join("\n")}\n` : "# Memory\n");
}
async function loadDir(dir: string, scope: MemoryScope): Promise<Memory[]> {
  let names: string[];
  try { names = await readdir(dir); } catch { return []; }
  const memories: Memory[] = [];
  for (const name of names) {
    if (!name.endsWith(".md") || name === INDEX) continue;
    try { const memory = parseFrontmatter(await readFile(join(dir, name), "utf8"), name, scope); if (memory) memories.push(memory); } catch { /* Ignore malformed files. */ }
  }
  return memories;
}

export async function loadScope(scope: MemoryScope, cwd: string): Promise<Memory[]> {
  return loadDir(scopeDir(scope, cwd), scope);
}
export async function loadAll(cwd: string): Promise<Memory[]> {
  const [global, project] = await Promise.all([loadScope("global", cwd), loadScope("project", cwd)]);
  return [...global, ...project];
}

export async function addMemory(cwd: string, input: {
  text: unknown; trigger?: unknown; tags?: unknown; scope?: unknown; description?: unknown; type?: unknown; id?: unknown; importedFrom?: string;
}): Promise<{ memory: Memory; duplicate: boolean }> {
  const scope: MemoryScope = input.scope === "global" ? "global" : "project";
  const text = cleanText(input.text, MAX_TEXT);
  const tags = cleanTags(input.tags);
  const trigger = input.trigger === undefined ? undefined : clean(input.trigger, MAX_DESCRIPTION, "trigger");
  const description = input.description === undefined ? clean(trigger ?? text.split("\n")[0], MAX_DESCRIPTION, "description") : clean(input.description, MAX_DESCRIPTION, "description");
  const type: MemoryType = ["feedback", "project", "reference", "user"].includes(String(input.type))
    ? input.type as MemoryType : scope === "global" ? "user" : "project";
  const dir = scopeDir(scope, cwd);
  const target = join(dir, INDEX);
  let result: { memory: Memory; duplicate: boolean } | undefined;
  await withFileMutationQueue(target, async () => {
    const existing = await loadDir(dir, scope);
    const duplicate = existing.find((memory) => memory.text.toLowerCase() === text.toLowerCase() && memory.trigger?.toLowerCase() === trigger?.toLowerCase());
    if (duplicate) { result = { memory: duplicate, duplicate: true }; return; }
    if (existing.length >= MAX_MEMORIES) throw new Error(`Memory limit reached (${MAX_MEMORIES} per scope); forget something first`);
    const now = new Date().toISOString();
    let id = typeof input.id === "string" && input.id.trim()
      ? input.id.trim().replace(/[^a-zA-Z0-9._-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 80)
      : slug(trigger ?? text, `memory-${randomBytes(3).toString("hex")}`);
    if (!id) id = `memory-${randomBytes(3).toString("hex")}`;
    const used = new Set(existing.map((memory) => memory.id));
    if (reservedLessonId(id) || used.has(id)) id = `${id}-${randomBytes(2).toString("hex")}`;
    const memory: Memory = {
      id, text, description, tags, type, scope, ...(trigger ? {trigger} : {}), createdAt: now, updatedAt: now,
      ...(input.importedFrom ? { importedFrom: input.importedFrom } : {}),
    };
    await atomic(join(dir, `${id}.md`), serialize(memory));
    await updateIndex(dir);
    result = { memory, duplicate: false };
  });
  if (!result) throw new Error("Memory write failed");
  return result;
}

export function searchMemories(memories: Memory[], query: string, limit = 8): Memory[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const tokens = [...new Set(needle.split(/[^\p{L}\p{N}_-]+/u).filter((token) => token.length >= 2))];
  const scored = memories.map((memory) => {
    const haystack = `${memory.trigger ?? ""} ${memory.text} ${memory.description} ${memory.tags.join(" ")} ${memory.type}`.toLowerCase();
    let score = haystack.includes(needle) ? 10 : 0;
    for (const token of tokens) if (haystack.includes(token)) score += 1;
    return { memory, score };
  }).filter((entry) => entry.score > 0);
  scored.sort((a, b) => b.score - a.score || b.memory.updatedAt.localeCompare(a.memory.updatedAt));
  return scored.slice(0, limit).map((entry) => entry.memory);
}

export async function forgetMemory(cwd: string, id: string, fromTool = false): Promise<Memory[]> {
  if (fromTool && reservedLessonId(id)) throw new Error("Only /memory forget can remove a versioned lesson");
  const removed: Memory[] = [];
  for (const scope of ["project", "global"] as const) {
    const dir = scopeDir(scope, cwd);
    const target = join(dir, INDEX);
    await withFileMutationQueue(target, async () => {
      const existing = await loadDir(dir, scope);
      const memory = existing.find((entry) => entry.id === id);
      if (!memory) return;
      try { await unlink(join(dir, `${memory.id}.md`)); } catch { /* Already gone. */ }
      removed.push(memory);
      await updateIndex(dir);
    });
  }
  return removed;
}

export async function clearScope(cwd: string, scope: MemoryScope, fromTool = false): Promise<number> {
  const dir = scopeDir(scope, cwd);
  let count = 0;
  await withFileMutationQueue(join(dir, INDEX), async () => {
    const existing = await loadDir(dir, scope);
    if (fromTool && existing.some(m => reservedLessonId(m.id))) throw new Error("Only /memory clear can remove versioned lessons");
    count = existing.length;
    for (const memory of existing) { try { await unlink(join(dir, `${memory.id}.md`)); } catch { /* Already gone. */ } }
    await atomic(join(dir, INDEX), "# Memory\n");
  });
  return count;
}

/** Import memories written by Claude Code's memory tool, preserving its Markdown format. */
export async function importClaude(cwd: string): Promise<number> {
  const source = claudeMemoryDir(cwd);
  let names: string[];
  try { names = await readdir(source); } catch { return 0; }
  const dir = scopeDir("project", cwd);
  let changed = 0;
  await withFileMutationQueue(join(dir, INDEX), async () => {
    const existing = await loadDir(dir, "project");
    for (const name of names) {
      if (!name.endsWith(".md") || name === INDEX) continue;
      let memory: Memory | undefined;
      try { memory = parseFrontmatter(await readFile(join(source, name), "utf8"), name, "project"); } catch { continue; }
      if (!memory || reservedLessonId(memory.id)) continue;
      const sameId = existing.find((entry) => entry.id === memory.id);
      if (sameId) {
        const unchanged = sameId.text === memory.text && sameId.description === memory.description &&
          sameId.trigger === memory.trigger && sameId.type === memory.type && sameId.tags.join("\0") === memory.tags.join("\0");
        if (unchanged) continue;
        const updated: Memory = {
          ...sameId, trigger: memory.trigger, text: memory.text, description: memory.description, tags: memory.tags,
          type: memory.type, updatedAt: memory.updatedAt, importedFrom: "claude",
          ...(memory.originSessionId ? { originSessionId: memory.originSessionId } : {}),
        };
        await atomic(join(dir, `${updated.id}.md`), serialize(updated));
        changed++;
        continue;
      }
      const sameText = existing.find((entry) => entry.text.toLowerCase() === memory.text.toLowerCase() && entry.trigger?.toLowerCase() === memory.trigger?.toLowerCase());
      if (sameText) continue;
      if (existing.length >= MAX_MEMORIES) break;
      const stored: Memory = { ...memory, importedFrom: "claude" };
      await atomic(join(dir, `${stored.id}.md`), serialize(stored));
      existing.push(stored);
      changed++;
    }
    if (changed) await updateIndex(dir);
  });
  return changed;
}

// One atomic Markdown replacement per subject. History is never returned by loadAll,
// the model's memory tool, search, indexing, classifier summaries or recall.
type PriorLesson = { text: string; updatedAt: string };
const reservedLessonId = (id: string) => /^lesson-[a-f0-9]{24}$/.test(id);
function lessonId(topic: string) {
  const normalized = topic.trim().replace(/\s+/gu, ' ').normalize('NFC').toLowerCase();
  return 'lesson-' + createHash('sha256').update(normalized).digest('hex').slice(0, 24);
}

export async function lessonHistory(cwd: string, topic: string): Promise<PriorLesson[]> {
  const id = lessonId(topic);
  let raw: string;
  try { raw = await readFile(join(projectMemoryDir(cwd), `${id}.md`), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const active = parseFrontmatter(raw, `${id}.md`, 'project');
  const history = /^  superseded: (.+)$/m.exec(raw)?.[1];
  const previous = history && JSON.parse(history);
  if (!active?.revision || active.id !== id || !Array.isArray(previous) || previous.length !== active.revision - 1 ||
      !previous.every(p => typeof p?.text === 'string' && typeof p.updatedAt === 'string') || serialize(active, previous) !== raw)
    throw new Error('Unrecognized lesson file. Review it before updating.');
  return [...previous, { text: active.text, updatedAt: active.updatedAt }];
}

export async function saveLesson(cwd: string, topic: string, value: string) {
  const trigger = topic.trim().replace(/\s+/gu, ' ');
  const text = value.trim();
  if (!trigger || trigger.length > MAX_DESCRIPTION || !text || text.length > 1200 || /[\p{Cc}\p{Cf}]/u.test(trigger + text))
    throw new Error('Use a single-line topic (1–240 characters) and lesson (1–1200 characters).');
  const dir = projectMemoryDir(cwd), id = lessonId(trigger);
  return withFileMutationQueue(join(dir, INDEX), async () => {
    const previous = await lessonHistory(cwd, trigger);
    if (previous.at(-1)?.text === text) return { id, revision: previous.length, duplicate: true };
    if (!previous.length && (await loadDir(dir, 'project')).length >= MAX_MEMORIES) throw new Error('Project memory limit reached');
    const now = new Date().toISOString();
    const active: Memory = { id, trigger, description: trigger, text, tags: [], scope: 'project', type: 'feedback', createdAt: now, updatedAt: now };
    await atomic(join(dir, `${id}.md`), serialize(active, previous));
    await updateIndex(dir);
    return { id, revision: previous.length + 1, duplicate: false };
  });
}
