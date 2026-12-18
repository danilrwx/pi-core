const limit = 128 * 1024;

function bounded(text: string): boolean {
  return text.length <= limit && Buffer.byteLength(text) <= limit;
}

function worthwhile(text: string, preview: string): boolean {
  const size = Buffer.byteLength(text), saved = size - Buffer.byteLength(preview);
  return saved >= 512 && saved >= size / 5;
}

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// Only expand common, unambiguous paths. Irregular subtrees stay intact as JSON cells.
export function table(text: string): string | undefined {
  if (!bounded(text)) return;
  try {
    const doc: unknown = JSON.parse(text);
    const list: unknown = record(doc) ? doc.items : doc;
    if (!Array.isArray(list) || list.length < 8 || list.length > 2000 || !list.every(record)
      || JSON.stringify(doc) !== text.trim()) return;

    const fixed: string[] = [], names: string[] = [];
    const rows: string[][] = list.map(() => []);
    function column(path: string, values: unknown[], depth: number): (row: number) => unknown {
      const first = values[0];
      if (depth < 7 && (record(first) || Array.isArray(first))) {
        const array = Array.isArray(first), keys = Object.keys(first);
        if (keys.length && keys.length <= 40 && (array || keys.every(k => /^[a-zA-Z_]\w*$/.test(k)))
          && values.every(v => {
            if (!(array ? Array.isArray(v) : record(v))) return false;
            const other = Object.keys(v as object);
            return other.length === keys.length && keys.every((key, i) => other[i] === key);
          })) {
          const children = keys.map(key => column(array ? `${path}[${key}]` : path ? `${path}.${key}` : key,
            values.map(v => (v as RecordValue)[key]), depth + 1));
          return i => array ? children.map(f => f(i)) : Object.fromEntries(keys.map((k, j) => [k, children[j](i)]));
        }
      }
      if (!path || fixed.length + names.length >= 40) throw new Error('Unsupported table shape');
      const cells = values.map(v => JSON.stringify(v));
      if (cells.every(v => v === cells[0])) {
        fixed.push(`All rows: ${path} = ${cells[0]}`);
        return () => JSON.parse(cells[0]);
      }
      const index = names.push(path) - 1;
      rows.forEach((row, i) => row.push(cells[i]));
      return i => JSON.parse(rows[i][index]);
    }

    const rebuild = column('', list, 0);
    if (!names.length || JSON.stringify(list.map((_, i) => rebuild(i))) !== JSON.stringify(list)) return;
    const header = record(doc) ? [JSON.stringify({ ...doc, items: 'all rows below' })] : [];
    const preview = [...header, `Complete table: ${list.length} records. No omitted fields.`,
      ...fixed, names.join('\t'), ...rows.map(row => row.join('\t'))].join('\n');
    if (worthwhile(text, preview)) return preview;
  } catch {
    // Invalid JSON, unsupported shapes and excessive nesting leave the original intact.
  }
}

function generated(block: string): boolean {
  const path = /^diff --git a\/([\w./-]+) b\/\1\n/.exec(block)?.[1];
  return !!path && !path.split('/').some(part => !part || part === '.' || part === '..')
    && (/(?:^|\/)generated\//.test(path) || /(?:^|\/)(?:zz_generated\.[\w.]+\.go|[\w.-]+\.(?:pb\.go|generated\.\w+|min\.(?:js|css)))$/.test(path))
    && block.includes(`\n--- a/${path}\n+++ b/${path}\n@@ `)
    && block.indexOf('\n--- ') === block.lastIndexOf('\n--- ');
}

const slot = '{{n}}';

// The caller checks the explicit # ranges opt-in. Only generalize a changing
// decimal in the generated file name, and verify every occurrence in the body.
export function ranges(text: string): string | undefined {
  if (!bounded(text) || !text.startsWith('diff --git ') || text.includes(slot)
    || text.includes('[Repeat ') || /[\0\r]/.test(text)) return;
  const blocks = text.split(/(?=^diff --git )/m);
  if (blocks.length > 4096 || blocks.some(b => b.length > 8192)) return;
  const eligible = blocks.map(generated);
  const output: string[] = [], restored: string[] = [];
  for (let i = 0; i < blocks.length;) {
    if (eligible[i] && eligible[i + 1]) {
      const a = blocks[i].split(/(\d+)/), b = blocks[i + 1].split(/(\d+)/);
      const j = a.findIndex((v, k) => v !== b[k]);
      if (j > 0 && j % 2 && /^[1-9]\d{0,7}$/.test(a[j]) && a.slice(0, j).join('').indexOf('\n') < 0) {
        const start = Number(a[j]);
        const template = a.map((v, k) => v === a[j] && b[k] === String(start + 1) ? slot : v).join('');
        const expand = (n: number) => template.replaceAll(slot, String(n));
        let end = i;
        while (eligible[end] && expand(start + end - i) === blocks[end]) end++;
        if (end - i >= 4) {
          const last = start + end - i - 1;
          output.push(`[Repeat for each integer ${slot} from ${start} to ${last} inclusive]\n${template}`);
          for (let n = start; n <= last; n++) restored.push(expand(n));
          i = end;
          continue;
        }
      }
    }
    output.push(blocks[i]);
    restored.push(blocks[i++]);
  }
  const preview = output.join('');
  if (worthwhile(text, preview) && restored.join('') === text) return preview;
}
