# pi-core reference

[Home](../README.md) · [Extensions](#what-is-inside) · [Commands](#commands) · [Jev](#configuration) · [Environment](#environment) · [Development](#local-checkout)

## What is inside

### Workflow

| Extension | What it does |
|---|---|
| [`background-jobs`](../extensions/background-jobs) | `background_job`, `monitor`, and `watch_path`. Slow builds and tests move off the current turn; completion arrives as a message, without polling. Unix process groups, private 8 MiB logs, 30-day retention. |
| [`btw`](../extensions/btw) | `/btw <question>` sends the latest main-session request plus a side question. No tools, no history mutation, 90-second deadline, separate cost status. |
| [`todo`](../extensions/todo) | `todo_write` plus a persistent panel above the editor. Manual tasks and the current orchestrator stage share a panel. Agent updates never replace the manual list. Press `Alt+T` to collapse the panel. `Ctrl+Shift+Y` or `/todos` opens a scrollable view with full goals, models, dependencies, elapsed time and results. ↑/↓ select an agent, Enter opens details, Esc goes back. Tab jumps between sections. Use `x` then `y` to stop a running chat agent. |
| [`question`](../extensions/question) | A 1–4 question terminal dialog with tabs, multi-select, free-text answers, and a single blocking tool call. |
| [`usage`](../extensions/usage) | `/usage`: session, today, week, month, all time, Jev, cache, context and agents (keys 1–9). `/context` and `/cache` open their tabs directly. `/cache warming` controls idle warming (30 min, $0.05 budget, $0.005 minimum expected savings by default). |
| [`notify`](../extensions/notify) | OSC 99 in Kitty, OSC 777 elsewhere. Fires when the agent is ready or needs input, not after every low-level retry. |

### Context and recovery

| Extension | What it does |
|---|---|
| [`code-intelligence`](../extensions/code-intelligence) | `lsp` tool and automatic diagnostics. `index` returns a file skeleton with imports, declarations, methods, and line ranges. Tree-sitter first for C, C++, C#, Go, Rust, TS/JS/TSX, Python, Java, Kotlin, Ruby, PHP, Lua, Scala, Swift, Dart, Zig, Elixir, plus JSON/TOML keys, HTML/Vue elements, and CSS rules; then a template-aware indentation extractor for every `.yaml`/`.yml`/`.tpl` (Helm actions, list-item keys and block scalars all handled) and Markdown headings; then LSP `documentSymbols`. |
| [`output`](../extensions/output) | When bash output is truncated to a tail, reads the beginning of the full log (80 lines / 12 KiB) and puts it before the tail. Labels aborted/timed-out bash and codemode output as partial, preserving the streamed text and exit code 130/124. |
| [`classifier`](../extensions/classifier) | Select Jev providers, preview decisions and compare models. |
| [`memory`](../extensions/memory) | Claude-compatible Markdown memory with `MEMORY.md` index, project/global scopes, Claude import, secret-aware auto-memory, and optional Jev classifier recall. |
| [`workspace`](../extensions/workspace) | Checks read fingerprints before edits. File-level snapshots before `edit`/`write`; gzip blobs, safety checkpoint before restore, `/checkpoints`, `/rewind`, and a confirmation-gated `checkpoint` tool. |

### Linting and managed plans

| Extension | What it does |
|---|---|
| [`golangci-lint`](../extensions/golangci-lint) | Runs `golangci-lint run --fix=false` only for packages containing files the agent actually changed — never the whole module. |
| [`orchestrator`](../extensions/orchestrator) | `delegate` batches 1–16 analyses or approved worker tasks from chat (three concurrent by default, up to five). Snapshot budgets adapt to scope: 4–24 tool turns per attempt plus a final answer, 60–600 seconds and a shared reported-token limit. `source` accepts local base/head commit IDs or a confirmed GitLab MR number. Agents share a diff index; line checks validate quotes, not claims. `insufficient_skill` can hand off once to the next model. The parent supplies context and can attach up to four successful `bash` text results from this request by exact command (64 KiB inline or up to 4 MiB per verified Pi log, no replay). Agents search and page through attachments and can read selected committed sources via `paths` and `revision`. A blocked task skips only its dependents. The parent can supply new evidence once within the same deadline. Findings are not acceptance evidence. `orchestrate` runs the [bundled controller](../flow/controller.ts) by default. Keep named plans in `flow/` under the Pi agent directory (mode `0700`), or set `FLOW_HOME` to an absolute private directory. Only override `MANAGED_FLOW` with a trusted absolute `controller.ts` path. Use `/agents` for delegation and new plans in this session. `/agents gpt` requires a ChatGPT subscription, not an API key. Explicit plan settings take priority. [Parallel stages](../flow/README.md#параллельная-работа) can make additional model calls; set `"parallel": false` in the plan for a single session per stage. |

---

## Commands and shortcuts

### Agent modes

In the interactive editor, press Tab on an empty line while idle or select a mode with `/agents mode`. The mode resets to `orchestrator` on a new session or reload. SDK and noninteractive sessions retain their own tool settings.

- `/agents mode planner`: the model reads, asks questions and tracks todos. It cannot launch agents, edit project files or run commands.
- `/agents mode agent`: work directly with the enabled Pi tools. The model cannot call `task`, `delegate` or `orchestrate`, including through nested tool calls.
- `/agents mode orchestrator`: the model can read, answer focused questions and delegate work. It cannot use direct edits, shell, background jobs, MCP or codemode. The restriction applies to model tool calls, not manual commands or arbitrary extension code.

**Todo activity.** Running refers to the parent turn. Paused means the turn ended with open items; it does not schedule another turn. Interrupted, Model error and Output limit indicate abnormal stops. The last batch can complete while the plan remains open. Use `/tasks` to inspect pending items and any reported `blockedReason`.

**Task size.** Give each task one result that another agent can check. Keep edits, unit tests and lint together. For a small fix, one worker is enough. For independent acceptance, assign a separate tester or reviewer. Use `dependsOn` to pass the candidate revision. Keep setup, testing, diagnosis and restoration of one environment together.

**Task briefs.** Put common facts in `context`. Keep the objective and main risk in `goal` for model selection. For nontrivial work, add `tasks[].brief`. A brief requires `acceptance` and can include `state`, `evidence`, `constraints`, `approach`, `failure` and `deliverables`. Only the assigned agent receives its brief. Size guidance is advisory. The selected ladder step affects execution guidance, not the contents of the brief.

**External tasks.** Only one worker receives the publication instructions. Infrastructure instructions go to a single tester, or to one worker if there is no tester or publication. When both scopes apply, the tester must depend directly on the publisher. Invalid assignments stop before dispatch. These scopes guide agents and do not sandbox Bash.

**Native Pi sessions.** In chat, the parent can call `delegate` with `access: {}`, a short context and a task graph. The orchestrator starts agents in a registered worktree without a batch dialog. Pi requires a trusted project for execution. Workers and testers use Bash, CodeMode, direct edits and task-local background jobs. Testers are instructed to edit tests and fixtures, not the implementation. Explorers and reviewers get only read, grep, find and ls. Trusted sessions load project instructions and installed skills, not parent history, arbitrary extensions, MCP servers or recursive delegation.

This is not a sandbox: tools can access files outside the checkout, and shell runs with your account's permissions. The parent must specify authorized publication and infrastructure operations in `access.publish` and `access.infrastructure`. These restrictions are instructions, not enforced network or file isolation. Inspect live changes even after cancellation. For untrusted input prefer snapshot review.

**Reuse.** Native results list `native.agents`. For a related follow-up, pass the returned ID as `tasks[].agent` with a new objective. Keep the same role, registered worktree, preset and external scopes. Supply current authorization again. Pi retains history and uses its own compaction. Provider cache hits are not guaranteed. Each assignment gets fresh jobs, cancellation and usage accounting. Omit the ID for independent judgment or a different scope. A missing or incompatible ID stops dispatch instead of silently starting another agent.

Use `/agents sessions` to inspect active, idle and waiting agents. To close idle or waiting agents, the parent sends only `context`, `tasks: []` and `close: [agent IDs]`. The parent keeps at most 16 inactive sessions in memory for up to one hour. Reload, shutdown, failure or cancellation releases the affected sessions. Snapshots and managed stages do not reuse sessions.

Native reports accept a single JSON object, optionally fenced. Prose and malformed replies block dependencies. A bounded, unverified excerpt is available for clarification with the same agent. Invalid optional evidence fields are omitted and flagged (`evidenceOmitted`); valid fields survive. Neither a report nor its format implies acceptance. Snapshot and managed responses still require plain JSON.

Agents can report bounded evidence: revision, changes, checks, artifacts, failed approaches, remaining work and risks. Direct dependencies receive those claims, not permission to act. Repeated reads, commands and errors are advisory. A stall flag does not trigger a retry or a model switch.

Each new `delegate` call gets a fresh token budget; `resume` shares the original one. Subscription cache reads count in usage and the panel but not against this limit. API calls still count all tokens.

Tasks in a shell-capable batch run sequentially per worktree. Independent local tasks can specify different existing registered roots with `tasks[].worktree`. Per-task roots exclude external scopes and one-use `resume`. Each agent has 20–56 tool turns plus a final answer. A batch has 15–60 minutes and up to 3 million reported tokens. Each child can start up to 16 jobs, four at once. Jobs stop at the end of each assignment. A blocked task skips its dependents, not independent work. Agents return `needs_decision` with a specific request to the parent. For a local-only batch the parent can answer once via `resume`, `tasks: []` and a decision in `context` within the same request and budget. Only unfinished tasks run. The waiting agent receives the decision in its original session. For publication or infrastructure, the parent supplies an exact user quote in `access.authorization` from this branch. The check verifies the source, not whether the quote authorizes a particular action. The parent must respect later restrictions and ask in chat for missing authority. Inspect external results before continuing; never replay an uncertain action.

**Snapshot alternative.** Without `access`, `delegate` accepts workers with an exact `write` list. One batch uses one existing Git worktree of the same repository (default: current repository root). Each of the 1–16 writable paths has one owner. Use clean source files or new files, up to 64 KiB each. Do not mix workers with review sources or continuations. Extra `paths` provide read access to selected committed files at that worktree's HEAD.

The confirmation grants access to the named files and permission to apply the team's changes. Workers edit in memory. A dependent reviewer can read the staged candidate. A blocked or failed task prevents application of the batch. Pi checks HEAD and assigned paths again before applying edits. It does not stage a Git commit or create a Pi checkpoint. Inspect the worktree if application fails. For already modified files use trusted native delegation or `agent` mode.

Optional `checks` run after application and a second confirmation: up to four `node --test test/example.test.ts` or `go test ./pkg` commands with explicit paths. Only approve trusted code. Tests run as your user, not in a sandbox. Failed or declined tests leave applied edits in place and the result incomplete. Agent reports are not proof that tests passed.

### Commands

| Command | Extension | Purpose |
|---|---|---|
| `/jobs` | background-jobs | List jobs and file watches; choose one to stop. |
| `/agents [name]` | orchestrator | Choose a preset for delegation and new plans in this session. Use `/agents status` to see the preset, parent and concurrency. `/agents settings` limits chat delegation to 1–5 concurrent agents (managed plans: at most 3); `/agents usage` opens the Agents tab. Use `/agents model [provider/id]` to select and confirm one model for this session without saving it. `new`, `edit` and `delete` open the builder. Save 1–5 models in `flow-presets.json` under the Pi agent directory. A single model handles every difficulty without thresholds. Each step pins a provider and model. OpenAI and Codex require a subscription; other providers may bill per call. Custom routes never fall back to the chat model. |
| `/output show <id>` | output | Open a recent unfiltered result. |
| `/btw <question> \| cancel` | btw | Ask a side question, or cancel the active one. |
| `/todos [clear \| collapse \| expand]` | todo | Show the full list and agent progress. `/tasks` is an alias for `/todos`. Clearing the panel does not cancel work. |
| `/jev feature NAME auto \| shadow \| on \| off [ORDER]` | classifier | Override one feature, optionally pinning its providers. |
| `/jev [status \| auto \| pin \| provider/model,...]` | classifier | Select a classifier and save the order for future sessions. |
| `/memory [add \| rule \| stats \| feedback \| migrate preview \| search \| forget \| clear \| list \| import \| auto \| review \| jev]` | memory | Manage long-term memory. |
| `/checkpoints [status \| list \| restore \| on \| off]` | workspace | Manage code snapshots. |
| `/rewind` | workspace | Restore code and optionally rewind the conversation tree. |
| `/output [status \| auto \| shadow \| on \| off]` | output | Review or apply classifier suggestions for repetitive shell output. |
| `/cache [clear]` | usage | Open tab 7 or clear this session’s cache history. |
| `/cache warming [status \| on \| off]` | usage | Cache-warming policy and budget. |
| `/usage [session \| today \| week \| month \| all \| jev \| cache \| context \| agents]` | usage | Switch tabs with `1`–`9` or the arrow keys. |
| `/guards [status \| on \| off]` | workspace | Enable or disable stale-read protection. |
| `/notify [on \| off \| status]` | notify | Terminal notifications. |
| `/lint [status \| on \| off] [project \| global]` | golangci-lint | Manage the lint hook. |
| `/lsp` | code-intelligence | LSP status and hook mode. |
| `/context` | usage | Open tab 8: context, active tools and skills. |

### Shortcuts

| Key | Action |
|---|---|
| `Alt+T` | Collapse/expand the todo panel. |

---

## Configuration

### Jev routing

Jev is the only classifier. It checks eligible output, background events, memory, skill suggestions and ambiguous orchestrator plans. The chat model does not change. Use `/jev status` to inspect the effective policy for each feature.

- `/jev pin` pins one available Jev model for all five features. You can also select an exact `provider/model` in `/jev`. A pin never switches providers.
- `/jev auto` restores the default provider order: OpenRouter, then Flant. Missing credentials and unregistered models are skipped. For output, background and orchestrator checks, only HTTP 402 permits switching providers after dispatch. A timeout or invalid answer leaves ordinary behavior intact.
- Settings are written atomically to `~/.pi/agent/classifier.json`. Credentials stay in Pi. A minimal configuration is `{"order":["openrouter","flant"],"threshold":0.8,"timeoutMs":2500}`. Invalid settings disable inference. Retired CPU-only profiles must be replaced explicitly; a trailing obsolete fallback is ignored.

Memory and skills use the first available Jev in the configured order without a separate prompt. They never resend a request to another provider, even on HTTP 402. A feature-specific order overrides the global order unless a model is pinned. Older profiles still load; Pi ignores `privateFallback` and removes it on the next settings save. To disable a feature, use `/jev feature memory off`, for example.

In `auto`, the first valid answer for each feature and policy in this process is a preview. Later eligible decisions can apply. Use `/jev feature NAME shadow` to keep previewing, `on` after reviewing a successful preview, or `off` to disable. The orchestrator also requires a trusted plan with `jev.allow_public_hint: true` and an ambiguous request. Without an explicit plan mode, it previews the Q80 difficulty estimate. Applying a suggestion requires a reviewed plan; Jev cannot grant permissions. See [flow](../flow/README.md).

### Memory and retrieval

- Use `/memory rule When packaging the desktop app => Include the offline dictionary` to save a project rule. The memory tool accepts `{ "action": "add", "trigger": "When packaging the desktop app", "lesson": "Include the offline dictionary" }`. The condition (up to 240 characters) is stored in Markdown front matter and the lesson in the body. Ordinary notes need no migration. Manual search covers both fields.
- Memory ranks candidates before asking Jev. For conditional notes, the provider receives the query and condition, not the lesson. Shadow mode keeps ordinary keyword results.
- Memory ranks all notes locally, evaluates up to 12 summaries and injects at most five notes within 4,000 characters. `/memory review [query]` suggests maintenance without editing notes.
- `/memory stats` counts notes actually added to the prompt, not successful use. Record explicit feedback with `/memory feedback project/<id> useful` or `/memory feedback global/<id> miss`. Three misses with no positive votes flag a note as possibly stale. Eight recalls without votes mean unverified, not stale. Nothing is archived or deleted automatically. Each scope stores up to 500 counters and hashes in a private `.usage.json` file. Edited notes start with new counters.
- `/memory migrate preview` locally suggests condition/lesson pairs for unambiguous single-line English or Russian notes, showing up to eight examples. It skips existing rules and secret-like text, contacts no provider and writes nothing. Check each suggestion before saving a rule manually.
- Skill suggestions send up to four visible skill names, descriptions and matching terms from those descriptions, never the raw prompt. Explicit skill selections bypass suggestions.
- Routine monitors send only counts for up to 40 recognized heartbeat or unfinished progress lines. Explicit watches, terminal events, dropped lines and unfamiliar output pass through unchanged.
- `/usage` → 6 shows calls, errors, applied decisions, latency, characters saved and avoided wakeups. Missing costs are unknown, not zero.

### Agent spending

After a managed run, Pi displays a summary. Open `/usage` → `9` for the current branch. Each child session has one row, including planning and synthesis. Tool follow-ups count as additional model calls. Pi persists usage records without prompts or replies. The first five tabs also include these records; do not add them twice. Older runs without records are not reconstructed.

The comparison uses each call’s uncached input, output, cache reads and writes at both models’ catalog rates at execution time. Provider-reported charges appear separately. A difference is not a measurement of how many tokens a solo run would use. Missing rates or subscription billing suppress the comparison. Parent chat and Jev are outside this calculation.

### Synthetic checks

The [Jev benchmarks](../benchmarks/jev/) load only when requested. `/jev benchmark tasks` replays the task rules offline. All provider probes require confirmation and use synthetic cases, not chat history. They do not change routing.

- `/jev compare ORDER` checks 40 bilingual cases per target. `/jev validate ORDER` uses 20 separate examples. Both report false positives and negatives at 0.5 and 0.8.
- `/jev benchmark [PROVIDER[/MODEL]]` checks 100 feature decisions and 20 passage choices on one Jev model. It stops on the first failure and reports coverage separately from accuracy.
- `/jev benchmark quantiles [PROVIDER [FIRST]]` compares two difficulty prompts and nine quantiles (0.30–0.95) from one response per synthetic hint. It reports exact, under- and overestimation counts separately for development (100) and validation (200, including the 40 battery cases). No live thresholds change. A confirmed Jev run sends at most 300 requests.
- `/jev benchmark battery [PROVIDER [FIRST]]` tests 40 synthetic tasks (four per language and difficulty). Each request shares one public hint across ten questions. Mu rescales a four-level score; Distill maps the winning step and mistake cost. Both are approximations, not upstream policies. Expected and quantile (75th percentile) use the five-way choice distribution, not score confidence. Hybrid combines flags and local rules. Exact and within-one counts use rounded predictions; MAE uses unrounded values. Expert FN and FP count missed and spurious top-level assignments. Same confirmation and continuation rules as below.
- `/jev benchmark prompts [PROVIDER [FIRST]]` compares the original routing question, Russian wording and the same Russian options in a different order. It also checks five difficulty levels and compares two blocker prompts. These are frozen experiments, not live routing policy. The 200 task hints and 60 blocker hints are synthetic. The first configured Jev model is used unless overridden. Confirmation allows up to 260 requests without retries or fallback. `FIRST` is a one-based start index. If a call times out, skip its index rather than retrying it. External benchmark calls have a timeout of at least 15 seconds. Only complete responses are scored. A missing provider charge is not a zero cost.

### Output filtering

The output filter defaults to `auto`. Use `/output shadow` for manual review and `/output on` after a successful preview. The classifier gets counts, not commands or log text. Automatic LSP reports can group repeated messages while retaining every position. Explicit LSP calls are unchanged.

Only successful, complete, top-level bash results with at least 512 characters of potential savings qualify. The filter can collapse consecutive identical lines and increasing percentage updates. For simple test, build and install commands it also recognizes passing Go, Node and Rust test lines, Cargo and CMake build steps, successful npm, Go and Cargo downloads, npm timings and selected Cargo fingerprint traces. Additional candidates include git status, repeated lint findings, healthy kubectl/Helm output and successful CI steps. Generated diff lines qualify only with an explicit trailing `# overview` on `git diff`. Use `/output show <id>` for the last 12 shortened bash results in this session (memory only, 30 minutes). Other diagnostics stay visible. A single classifier request asks separately about each detected category. Each approved run keeps its first and last lines and an omission count. Low-confidence categories stay intact. A failed or incomplete response preserves the entire result. It never rewrites commands. Use codemode for exact programmatic output.

## Environment

Most extensions need no configuration.

| Variable | Used by | Meaning |
|---|---|---|
| `PI_CACHE_WARM_POLICY=0` | usage | Disable idle warming entirely. |
| `PI_CACHE_WARM_IDLE_MINUTES` | usage | Idle window in minutes (default `30`, floor `1`). |
| `PI_CACHE_WARM_IDLE_BUDGET` | usage | Maximum spend per idle window (default `0.05`). |
| `PI_CACHE_WARM_MIN_SAVINGS` | usage | Minimum expected saving (default `0.005`). |
| `PI_CHECKPOINT=0` | workspace | Disable checkpoint capture. |
| `PI_CHECKPOINT_DIR` | workspace | Override the blob directory. |
| `PI_MEMORY_DIR` | memory | Override the memory root. |
| `PI_MEMORY_AUTO=0` | memory | Disable auto-memory. |
| `PI_NOTIFY=0` | notify | Disable notifications. |

### Cache warming model override

`cacheWarming: "idle"` and a model with a declared prompt cache are required. A typical DeepSeek override in `~/.pi/agent/models.json`:

```json
{
  "providers": {
    "deepseek": {
      "modelOverrides": {
        "deepseek-flash": {
          "promptCache": { "short": 300 }
        }
      }
    }
  }
}
```

---

## Local checkout

For development, use a local path so edits are picked up by `/reload`:

```sh
git clone https://github.com/danilrwx/pi-core.git
cd pi-core
npm ci --ignore-scripts
pi install "$PWD"
```

The default manifest loads 13 extensions.

> **Requirements:** pi `>= 1.10.0`, Node `>= 22.19.0`, and a Unix host for background jobs. `golangci-lint` and LSP servers are optional — each only matters when its extension is used.

---

## Repository layout

```text
pi-core/
├── benchmarks/jev/          synthetic classifier checks
├── extensions/
│   ├── background-jobs/     jobs, monitors, path watches
│   ├── workspace/           stale-read checks, snapshots and rewind
│   ├── code-intelligence/   LSP + tree-sitter + regex skeletons
│   ├── memory/              Claude-format memory and Jev recall
│   ├── usage/               local /usage panel
│   └── ...                  one directory per feature
├── flow/                    managed plans, routing and evidence
├── licenses/                third-party license texts
├── scripts/third-party.mjs  offline lock verification
├── skills/                  local skill definitions
├── test/                    Node test runner suites
├── third-party.lock.json    SHA-256 inventory of vendored files
├── vendor/                  pinned WASM grammars
├── THIRD_PARTY.md           provenance and upstream commits
└── package.json
```

---

## Testing

From the checkout, after `npm ci --ignore-scripts`:

```sh
npm run test:agent-features
npm run test:flow
npm run typecheck:agent-features
npm run typecheck:flow
npm run third-party:check
```

The two test scripts overlap on orchestrator tests. Neither requires live model calls.

## Limits and non-goals

- These extensions run with **your user privileges**. They are not an OS sandbox.
- Background jobs and monitors check the shell command before starting. This check is not a sandbox. Jobs belong to the Pi process. They survive `/reload`, but not quitting pi. Use systemd or tmux for daemons.
- Checkpoints cover `edit` and `write`. Changes made through `bash`, MCP, or another editor are not automatically reversible.
- `read-watch` detects that a file changed, not who changed it. It is not a lock and not a full multi-agent coordination layer.
- `/usage` uses persisted chat usage and process-local classifier counters. It does not invent subscription limits, and it does not include unrecorded tool costs.
- Memory recall with Jev sends memory summaries and the current query to the selected provider. Do not store secrets in memory.

---

## Third-party code

Vendored code and WASM grammars are listed in [`THIRD_PARTY.md`](../THIRD_PARTY.md), with exact upstream commits and license files in [`licenses/`](../licenses). [`third-party.lock.json`](../third-party.lock.json) records the SHA-256 of every vendored file and license.

Verify the inventory offline:

```sh
npm run third-party:check
```

The check rejects a changed vendored file, a missing license, and any unlisted file under `vendor/` or `licenses/`. After an intentional upstream refresh, update the copied files and run:

```sh
npm run third-party:lock
```

`lock` only refreshes hashes for files already declared in the lock; it does not fetch upstream and does not silently add new files. This repository does not include an automatic upstream updater.
