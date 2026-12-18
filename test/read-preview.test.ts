import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolResultEvent } from '@earendil-works/pi-coding-agent';
import { readPreview } from '../extensions/output/read-preview.ts';

const raw = 'some source line\n'.repeat(2000);
function read(text=raw, path='src/a.go'): ToolResultEvent {
  return {type:'tool_result',toolName:'read',toolCallId:'r',input:{path},isError:false,
    content:[{type:'text',text}], structuredContent:text, details:undefined};
}

test('unbounded reads show a prefix and an exact continuation, not a second copy in structured output', () => {
  const page = readPreview(read())!;
  assert.equal(page.structuredContent,page.content[0].text);
  assert.ok(page.structuredContent.startsWith('some source line\n'.repeat(80)));
  assert.match(page.structuredContent,/offset=81/);
  const truncated = {...read(raw+'\n[Showing lines 1-2000]'),details:{truncation:{content:raw}}};
  assert.deepEqual(readPreview(truncated),page);
  const wide = readPreview(read(('x'.repeat(1000)+'\n').repeat(20)))!;
  assert.match(wide.structuredContent,/offset=5/);
});

test('explicit ranges, nested reads, instructions, errors and nonstandard results pass through', () => {
  const original = read();
  for (const event of [read('short'),read('x'.repeat(20000)),read(raw+'\0'),read(raw,'AGENTS.md'),read(raw,'docs/a.go'),
    read(raw,'skills/a.js'), {...original,input:{path:'a.go',offset:1}}, {...original,input:{path:'a.go',limit:2000}},
    {...original,isError:true}, {...original,parentToolCallId:'p'}, {...original,structuredContent:'different'},
    {...original,details:{custom:true}}, {...original,content:[]}]) assert.equal(readPreview(event),undefined);
});
