import type { ToolResultEvent } from '@earendil-works/pi-coding-agent';

// Only unpaged source/data reads. A range always asks for the native result.
const source = /\.(?:[cm]?[jt]sx?|go|rs|py|java|kt|[ch](?:pp)?|cs|rb|php|sh|sql|ya?ml|jsonl?|csv|log|xml|toml)$/i;
export function previewPath(path:unknown): path is string {
  return typeof path === 'string' && source.test(path) && !/(?:^|[\\/])(?:skills?|docs?)[\\/]/i.test(path);
}

export function readPreview(event: ToolResultEvent) {
  const {input,content,structuredContent} = event;
  if (event.toolName !== 'read' || event.parentToolCallId !== undefined || event.isError ||
      input.offset != null || input.limit != null || !previewPath(input.path) || content.length !== 1 || content[0].type !== 'text' ||
      structuredContent !== content[0].text || Buffer.byteLength(structuredContent) < 16384) return;
  const details = event.details as {truncation?:{content?:string}} | undefined;
  const raw = details ? details.truncation?.content : structuredContent;
  if (!raw || !structuredContent.startsWith(raw) || raw.includes('\0')) return;
  let end = 0, count = 0;
  while (count < 80) {
    const next = raw.indexOf('\n', end);
    if (next < 0 || next >= 4096) break;
    end = next + 1;
    count++;
  }
  if (!count || end >= raw.length) return;
  const text = raw.slice(0,end) + `\n[Large file preview: lines 1-${count}. Search exact names with rg -n -w or continue with offset=${count+1}. Use offset=1 for the native first page.]`;
  return {content:[{type:'text' as const,text}], structuredContent:text, details:{previewLines:count}};
}
