import { fileURLToPath } from "node:url";
import { Parser, Language, type Node } from "web-tree-sitter";
import { parse as words } from "shell-quote";

const grammar = fileURLToPath(new URL("../../vendor/tree-sitter-bash/tree-sitter-bash.wasm", import.meta.url));
let parser: Promise<Parser> | undefined;
function loadShellParser(): Promise<Parser> {
  return parser ??= (async () => {
    await Parser.init();
    const p = new Parser();
    p.setLanguage(await Language.load(grammar));
    return p;
  })();
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const WRAPPERS = new Set(["env", "command", "builtin", "exec", "nohup", "nice", "timeout", "stdbuf"]);
const EXPANSIONS = new Set(["expansion", "simple_expansion", "command_substitution", "process_substitution", "arithmetic_expansion"]);
const SAFE_REDIRECTS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/fd/1", "/dev/fd/2"]);

function getCommandName(tokens: string[]): string {
  if (tokens.length === 0) return "";

  let cmd = tokens[0];
  if (cmd.includes("/")) {
    cmd = cmd.split("/").pop() || cmd;
  }
  if (cmd.startsWith("\\")) {
    cmd = cmd.slice(1);
  }
  return cmd.toLowerCase();
}

function isDangerousCommand(tokens: string[]): boolean {
  if (tokens.length === 0) return false;

  const cmd = getCommandName(tokens);
  const args = tokens.slice(1);
  const argsStr = args.join(" ");

  if (cmd === "sudo") return true;

  if (cmd === "rm") {
    let hasRecursive = false;
    let hasForce = false;

    for (const arg of args) {
      if (arg === "--recursive") hasRecursive = true;
      if (arg === "--force") hasForce = true;
      if (arg.startsWith("-") && !arg.startsWith("--")) {
        if (arg.includes("r") || arg.includes("R")) hasRecursive = true;
        if (arg.includes("f")) hasForce = true;
      }
    }

    if (hasRecursive && hasForce) return true;
  }

  if (cmd === "chmod") {
    if (argsStr.includes("777") || argsStr.includes("a+rwx")) return true;
  }

  if (cmd === "dd") {
    if (argsStr.match(/of=\/dev\//)) return true;
  }

  if (["fdisk", "parted", "format"].includes(cmd)) return true;
  if (cmd.startsWith("mkfs")) return true;
  if (["shutdown", "reboot", "halt", "poweroff", "init"].includes(cmd)) return true;
  if (tokens.join("").includes(":(){ :|:& };:")) return true;

  return false;
}

const BLOCKED_PATTERNS: RegExp[] = [
  /(?:^|\s)git\s+push\b.*(?:--force|-f\b)/i,
  /(?:^|\s)git\s+reset\s+--hard\b/i,
  /(?:^|\s)git\s+clean\b.*-[a-z]*f/i,
  /(?:^|\s)kubectl\s+(?:delete|drain|cordon|taint)\b/i,
  /(?:^|\s)helm\s+(?:delete|uninstall)\b/i,
  /(?:^|\s)terraform\s+destroy\b/i,
  /(?:^|\s)(?:curl|wget)\b.*\|\s*(?:ba|z|k)?sh\b/i,
  /(?:^|\s)(?:npm|cargo|gem|poetry)\s+publish\b/i,
  /(?:^|\s)rm\s+[^\n]*\s\/\s*$/i,
];

function blocked(reason: string): never {
  throw new Error('Dangerous background command blocked: ' + reason);
}

// Check each command in the effective shell input, including nested commands and the Pi prefix.
export async function checkBackgroundCommand(source: string, depth = 0): Promise<void> {
  if (source.length > 65536 || depth > 4) blocked("Shell analysis limit reached");
  let tree;
  try { tree = (await loadShellParser()).parse(source); }
  catch { blocked("Shell AST parser unavailable"); }
  if (!tree) blocked("Shell AST parser produced no tree");
  try {
    if (tree.rootNode.hasError) blocked("Shell syntax is not fully understood");
    const stack: Node[] = [tree.rootNode];
    let count = 0;
    while (stack.length) {
      if (++count > 10000) blocked("Shell AST node limit reached");
      const node = stack.pop()!;
      stack.push(...node.namedChildren.filter((child): child is Node => child !== null));
      if (EXPANSIONS.has(node.type)) blocked("Dynamic shell expansion is not supported");
      if (node.type === "variable_assignment" && /^(PATH|ENV|BASH_ENV|SHELLOPTS|LD_[A-Z_]+)=/.test(node.text)) blocked("Execution environment is modified");
      if (node.type === "file_redirect") {
        const target = node.childForFieldName("destination")?.text;
        if (/[>]/.test(node.text) && target && !SAFE_REDIRECTS.has(target) && !/^\d+$/.test(target)) {
          if (/^['"]?\/(etc|dev)\//.test(target)) blocked("Writes to a system path");
        }
      }
      if (node.type !== "command") continue;
      const name = node.childForFieldName("name");
      if (!name) blocked("Command name is unresolved");
      // Only literal argv is decoded. shell-quote never receives environment access.
      let argv: string[];
      try {
        const parsed = words(node.text, () => "__DYNAMIC__");
        if (parsed.some((part) => typeof part !== "string")) blocked("Non-literal command arguments");
        argv = parsed as string[];
      } catch { blocked("Cannot decode command arguments"); }
      while (argv[0] && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0])) argv.shift();
      const commandName = getCommandName(argv);
      if (isDangerousCommand(argv) || BLOCKED_PATTERNS.some(pattern => pattern.test(node.text))) {
        blocked("Unsafe command or arguments");
      }
      if (commandName === "eval" || commandName === "source" || commandName === ".") blocked("Runtime shell code is not supported");
      if (SHELLS.has(commandName)) {
        const flag = argv.findIndex((arg, i) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(arg));
        if (flag >= 0 && argv[flag + 1] !== undefined) {
          await checkBackgroundCommand(argv[flag + 1], depth + 1);
        } else blocked("Shell script body is not available for analysis");
      }
      if (WRAPPERS.has(commandName)) {
        const rest = argv.slice(1);
        if (commandName === "env") {
          while (rest.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0]) || rest[0] === "--" || rest[0] === "-i")) rest.shift();
        } else if (["command", "builtin", "exec", "nohup"].includes(commandName)) {
          if (rest[0] === "--") rest.shift();
        } else { blocked("Unsupported wrapper options"); }
        if (rest.length && !rest[0].startsWith("-")) {
          const innerSource = rest.map((word) => `'${word.replace(/'/g, `'\\''`)}'`).join(" ");
          await checkBackgroundCommand(innerSource, depth + 1);
        } else blocked("Wrapped command is unresolved");
      }
      if (commandName === "find" && argv.some((arg) => ["-exec", "-execdir", "-ok", "-okdir", "-delete"].includes(arg))) blocked("find can execute commands or delete files");
      if (commandName === "xargs") blocked("xargs builds argv from external input");
      if (commandName === "patch") blocked("patch modifies files");
      if (commandName === "sed") {
        const inPlace = argv.some((arg) => arg === "-i" || arg.startsWith("-i") || arg === "--in-place");
        const script = argv.slice(1).filter((arg) => !arg.startsWith("-")).join(" ");
        // `sed -n '1,20p'` is read-only; `w`, `e`, or `-i` can write/execute.
        if (inPlace || /(?:^|[;{}])\s*[we]\b/.test(script)) blocked("sed can modify files or execute code");
      }
      if (commandName === "awk" || commandName === "gawk") {
        const script = argv.slice(1).filter((arg) => !arg.startsWith("-")).join(" ");
        if (/\bsystem\s*\(|\|\s*getline|(?:print|printf)\b[^;]*>/.test(script)) blocked("awk can execute code or write files");
      }
    }
  } finally { tree.delete(); }
}
