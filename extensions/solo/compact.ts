// Pi sends strict built-ins as developer additional_tools on Responses.
// Keep the runtime definitions, tool order and validation untouched.
const builtins = new Map([
  ['read', ['Read the contents of a file.', 'Read text or images. Text: 2000 lines/50KB; page with 1-based offset and limit.']],
  ['bash', ['Execute a bash command in the current working directory.', 'Run Bash; timeout in seconds. Last 2000 lines/50KB; full output in temp file if truncated.']],
  ['edit', ['Edit a single file using exact text replacement.', 'Replace unique, non-overlapping oldText matches in the original file. Merge overlapping edits.']],
  ['write', ['Write content to a file.', 'Create or overwrite file, creating parents.']],
]);

// Only compact Pi's built-in declaration blocks, not guidelines or extension tools.
export function compactDeclarations(section:string) {
  return section.split(/(?=^### \x60)/m).map(block => {
    const name = /^### \x60(\w+)\x60\n/.exec(block)?.[1];
    const spec = name && builtins.get(name);
    if (!spec || !block.startsWith('### \x60'+name+'\x60\n'+spec[0])) return block;
    return block.replace(/^([^\n]+\n)[^\n]+/, '$1'+spec[1]).replace(
      /codemode tool declaration:\n\x60{3}ts\n(declare const tools: [\s\S]*?)\n\x60{3}/,
      (_, signature:string) => signature.replace(/^ +\/\/[^\n]*\n/gm,'').replace(/\n */g,' '));
  }).join('');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Only visit schema nodes: a property named "description" is not an annotation.
function withoutHints(schema: unknown): unknown {
  if (!record(schema)) return schema;
  const result = { ...schema };
  if (typeof result.description === 'string') delete result.description;
  if (record(result.properties)) result.properties = Object.fromEntries(
    Object.entries(result.properties).map(([name, child]) => [name, withoutHints(child)]),
  );
  if (result.items) result.items = withoutHints(result.items);
  if (Array.isArray(result.anyOf)) result.anyOf = result.anyOf.map(withoutHints);
  return result;
}

export function compactBuiltins(payload: unknown) {
  if (!record(payload) || !Array.isArray(payload.input)) return;
  const group = payload.input[0];
  if (!record(group) || group.role !== 'developer' || group.type !== 'additional_tools' || !Array.isArray(group.tools)) return;
  let changed = false;
  const tools = group.tools.map((tool: unknown) => {
    // The optional tools are not strict functions. Keep the grammar and schema intact.
    if (record(tool) && typeof tool.description === 'string') {
      if (tool.type === 'custom' && tool.name === 'codemode' && record(tool.format) && tool.format.syntax === 'lark' &&
          tool.description.startsWith('Run JavaScript in a sandbox:') && tool.description.endsWith('/pi/docs/codemode.md.')) {
        changed = true;
        return {...tool, description:'Raw async JS body, no fences/JSON. Inspect APIs first: return await api("read",{query:"search"}). Batch await tools.name(args); returns JSON or text, throws or reports failure. Filter before return or text(). store/load persist across calls. Options, models, images: /pi/docs/codemode.md.'};
      }
      if (tool.type === 'function' && tool.name === 'tool_search' && tool.strict === false &&
          tool.description.startsWith('# Tool discovery\n\nSearches over deferred tool metadata') && tool.description.endsWith('always use `tool_search`.')) {
        changed = true;
        return {...tool, description:'Find deferred tools for the next call (BM25). Always use for MCP discovery.'};
      }
    }
    if (!record(tool) || tool.type !== 'function' || tool.strict !== true || typeof tool.name !== 'string') return tool;
    const spec = builtins.get(tool.name);
    if (!spec || typeof tool.description !== 'string' || !tool.description.startsWith(spec[0]) || !record(tool.parameters)) return tool;
    changed = true;
    return { ...tool, description: spec[1], parameters: withoutHints(tool.parameters) };
  });
  // The CLI adds its CodeMode section after our before_agent_start hook.
  const [, prompt, ...rest] = payload.input;
  if (record(prompt) && prompt.role === 'developer' && typeof prompt.content === 'string' &&
      prompt.content.startsWith('Use tools through codemode.\nYou are a coding assistant.')) {
    const content = prompt.content.replace(/<codemode>\n([\s\S]*?)\n<\/codemode>/, (_, section:string) =>
      '<codemode>\n'+compactDeclarations(section)+'\n</codemode>');
    if (content !== prompt.content) return {...payload,input:[{...group,tools},{...prompt,content},...rest]};
  }
  if (changed) return { ...payload, input: [{ ...group, tools }, ...payload.input.slice(1)] };
}
