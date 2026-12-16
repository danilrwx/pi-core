<div align="center">

# pi-core

**A personal extension suite for [pi](https://github.com/earendil-works/pi) — built for long sessions, small context, and a terminal that stays out of the way.**

![pi](https://img.shields.io/badge/pi-%E2%89%A5%201.10.0-6f42c1)
![tests](https://img.shields.io/badge/tests-226%20passing-brightgreen)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6)
![platform](https://img.shields.io/badge/platform-Unix-lightgrey)

</div>

---

## Why this exists

Coding agents are most useful when three things are true:

1. the model sees **less noise**, not more;
2. long-running work survives the turn that started it;
3. the human can see, steer, and undo what happened.

`pi-core` is a set of small, focused extensions that push pi in that direction. It is not a framework, not a sandbox, and not a replacement for git. It is a workshop: the tools are sharp, the state is explicit, and the edit history is visible.

The code here is maintained as **our own source copies**. Third-party work is vendored with its license and the exact upstream commit recorded in [`THIRD_PARTY.md`](THIRD_PARTY.md); there is no automatic updater.

---

## Quick start

Install straight from git:

```sh
pi install git:github.com/danilrwx/pi-core.git
```

Then reload with `/reload`. That is the whole install: the package manifest
declares the recommended extensions, and pi installs the git checkout and its
npm dependencies together. No other Pi extension package is required. The host supplies the Pi SDK and TypeBox. The optional Flant provider is a separate package.

To pin an exact revision, append a commit or tag:

```sh
pi install git:github.com/danilrwx/pi-core.git@<commit>
```

### Local checkout

For development, use a local path so edits are picked up by `/reload`:

```sh
git clone https://github.com/danilrwx/pi-core.git
cd pi-core
npm ci --ignore-scripts
pi install ./pi-core
```

To expose only the local `session-query` skill (instead of every skill under
`skills/`), set the resulting package entry to:

```json
{
  "packages": [
    { "source": "/absolute/path/to/pi-core", "skills": ["skills/session-query"] }
  ]
}
```

The default manifest loads 14 extensions. Add `permission` separately if needed.

> **Requirements:** pi `>= 1.10.0`, Node `>= 22.19.0`, and a Unix host for background jobs. `golangci-lint` and LSP servers are optional — each only matters when its extension is used.

---

## The design rules

| Rule | What it means in practice |
|---|---|
| **Context is expensive** | `index` and `output` exist to keep raw bytes out of the next request. |
| **State is explicit** | Todos, checkpoints, read fingerprints, cache warming, and memory live in custom session entries or bounded files — not in hidden process state. |
| **Safety is layered** | The permission extension and the AST shell parser are a policy layer, not an OS sandbox. Checkpoints are not a git replacement. |
| **The terminal is the UI** | No browser dashboard, no background daemon, no auto-downloaded binaries. If it needs a server, it is a service you start yourself. |
| **Own the source** | Upstream snippets are copied with a license and a pinned commit. Updates are deliberate. |

---

## What is inside

### Workflow

| Extension | What it does |
|---|---|
| [`background-jobs`](extensions/background-jobs) | `background_job`, `monitor`, and `watch_path`. Slow builds and tests move off the current turn; completion arrives as a message, without polling. Unix process groups, private 8 MiB logs, 30-day retention. |
| [`btw`](extensions/btw) | `/btw <question>` sends the latest main-session request plus a side question. No tools, no history mutation, 90-second deadline, separate cost status. |
| [`todo`](extensions/todo) | `todo_write` plus a persistent panel above the editor. Replace-all semantics, session-scoped snapshots, auto-clear only after a user message. |
| [`question`](extensions/question) | A 1–4 question terminal dialog with tabs, multi-select, free-text answers, and a single blocking tool call. |
| [`usage`](extensions/usage) | `/usage`: session, today, week, month, all time and classifiers (keys 1–6), plus model prices. `/context` inspects tools and skills, `/cache` shows recent hits, `/warming` controls idle warming (30 min, $0.05 budget, $0.005 minimum expected savings by default). |
| [`notify`](extensions/notify) | OSC 99 in Kitty, OSC 777 elsewhere. Fires when the agent is ready or needs input, not after every low-level retry. |

### Context economy

| Extension | What it does |
|---|---|
| [`code-intelligence`](extensions/code-intelligence) | `lsp` tool and automatic diagnostics. `index` returns a file skeleton with imports, declarations, methods, and line ranges. Tree-sitter first for C, C++, C#, Go, Rust, TS/JS/TSX, Python, Java, Kotlin, Ruby, PHP, Lua, Scala, Swift, Dart, Zig, Elixir, plus JSON/TOML keys, HTML/Vue elements, and CSS rules; then a template-aware indentation extractor for every `.yaml`/`.yml`/`.tpl` (Helm actions, list-item keys and block scalars all handled) and Markdown headings; then LSP `documentSymbols`. |
| [`output`](extensions/output) | When bash output is truncated to a tail, reads the beginning of the full log (80 lines / 12 KiB) and puts it before the tail. Labels aborted/timed-out bash and codemode output as partial, preserving the streamed text and exit code 130/124. |
| [`classifier`](extensions/classifier) | Select providers, preview per-feature decisions and compare models. |
| [`memory`](extensions/memory) | Claude-compatible Markdown memory with `MEMORY.md` index, project/global scopes, Claude import, secret-aware auto-memory, and optional Jev classifier recall. |

### Safety, recovery, and observation

| Extension | What it does |
|---|---|
| [`permission`](extensions/permission) | Optional layered policy: `minimal`, `low`, `medium`, `high`, `yolo`, `bypassed`. Bash is parsed with tree-sitter; allow rules apply per command, not per unsafe prefix. |
| [`workspace`](extensions/workspace) | Checks read fingerprints before edits. File-level snapshots before `edit`/`write`; gzip blobs, safety checkpoint before restore, `/checkpoint`, `/rewind`, and a confirmation-gated `checkpoint` tool. |

### Editor and code intelligence

| Extension | What it does |
|---|---|
| [`golangci-lint`](extensions/golangci-lint) | Runs `golangci-lint run --fix=false` only for packages containing files the agent actually changed — never the whole module. |
| [`sessions`](extensions/sessions) | `/handoff` distills the current conversation into a focused prompt for a fresh session, optionally with a mode or model. `session_query` asks a model about a previous session file. |
| [`orchestrator`](extensions/orchestrator) | Set `MANAGED_FLOW` to the absolute path of [flow/controller.ts](flow/README.md) to enable `orchestrate`. Use `/flow-preset` for new plans in this session. `/flow-preset gpt` requires a ChatGPT subscription, not an API key. Explicit plan settings take priority. |

---

## Commands and shortcuts

### Commands

| Command | Extension | Purpose |
|---|---|---|
| `/jobs` | background-jobs | List jobs and file watches; choose one to stop. |
| `/btw [cancel]` | btw | Ask a side question, or cancel the active one. |
| `/todos [clear \| collapse \| expand]` | todo | Show or manage the task list. |
| `/classifier feature NAME auto \| shadow \| on \| off [ORDER]` | classifier | Override one feature, optionally pinning its providers. |
| `/classifier [status \| auto \| jev \| provider/model,...]` | classifier | Select a classifier and save the order for future sessions. |
| `/memory [add \| rule \| stats \| feedback \| migrate preview \| search \| forget \| clear \| list \| import \| auto \| review \| jev]` | memory | Manage long-term memory. |
| `/checkpoint [list \| restore \| on \| off]` | workspace | Manage code snapshots. |
| `/rewind` | workspace | Restore code and optionally rewind the conversation tree. |
| `/output-filter [auto \| shadow \| on \| off]` | output | Review or apply classifier suggestions for repetitive shell output. |
| `/cache [clear]` | usage | Prompt-cache history for this session. |
| `/warming [status \| on \| off]` | usage | Cache-warming policy and budget. |
| `/usage` | usage | Local usage panel. |
| `/read-watch [on \| off]` | workspace | Enable or disable stale-read protection. |
| `/notify [on \| off \| status]` | notify | Terminal notifications. |
| `/golangci-lint [status \| enable \| disable] [project \| global]` | golangci-lint | Manage the lint hook. |
| `/permission [level \| config]` | permission | Optional policy level. |
| `/permission-mode [ask \| block]` | permission | Prompt or block when policy requires approval. |
| `/handoff [-mode <name>] [-model <provider/id>] <goal>` | sessions | Start a focused follow-up session. |
| `/lsp` | code-intelligence | LSP status and hook mode. |
| `/context` | usage | Context overview. |

### Shortcuts

| Key | Action |
|---|---|
| `Ctrl+Shift+T` | Collapse/expand the todo panel. |

---

## Configuration

Jev is the only classifier. It checks eligible output, background events, memory, session excerpts, skill suggestions and ambiguous orchestrator plans. The chat model does not change. Use `/classifier status` to inspect the effective policy for each feature.

- `/classifier jev` pins one available Jev model for all six features. You can also select an exact `provider/model` in `/classifier`. A pin never switches providers.
- `/classifier auto` restores the default provider order: OpenRouter, then Flant. Missing credentials and unregistered models are skipped. After dispatch, only HTTP 402 permits switching to another configured provider. A timeout or invalid answer leaves ordinary behavior intact.
- Settings are written atomically to `~/.pi/agent/classifier.json`. Credentials stay in Pi. A minimal configuration is `{"order":["openrouter","flant"],"threshold":0.8,"timeoutMs":2500}`. Invalid settings disable inference. Retired CPU-only profiles must be replaced explicitly; a trailing obsolete fallback is ignored.

A model selection does not authorize private data. Memory, sessions and skills need a feature-specific order or an authorized provider in `privateFallback`. A feature order takes precedence. For example, `/classifier feature memory shadow PROVIDER/MODEL` authorizes memory previews for that exact Jev ID. Use the pinned ID if one is set. Even previews can incur charges.

In `auto`, the first valid answer for each feature and policy in this process is a preview. Later eligible decisions can apply. Use `/classifier feature NAME shadow` to keep previewing, `on` after reviewing a successful preview, or `off` to disable. The orchestrator also requires a trusted plan with `jev.allow_public_hint: true` and an ambiguous request. Without an explicit plan mode, it previews the Q80 difficulty estimate. Applying a suggestion requires a reviewed plan; Jev cannot grant permissions. See [flow](flow/README.md).

- Use `/memory rule When packaging the desktop app => Include the offline dictionary` to save a project rule. The memory tool accepts `{ "action": "add", "trigger": "When packaging the desktop app", "lesson": "Include the offline dictionary" }`. The condition (up to 240 characters) is stored in Markdown front matter and the lesson in the body. Ordinary notes need no migration. Manual search covers both fields.
- Memory ranks candidates before asking Jev. For conditional notes, the provider receives the query and condition, not the lesson. Shadow mode keeps ordinary keyword results.
- Memory ranks all notes locally, evaluates up to 12 summaries and injects at most five notes within 4,000 characters. `/memory review [query]` suggests maintenance without editing notes.
- `/memory stats` counts notes actually added to the prompt, not successful use. Record explicit feedback with `/memory feedback project/<id> useful` or `/memory feedback global/<id> miss`. Three misses with no positive votes flag a note as possibly stale. Eight recalls without votes mean unverified, not stale. Nothing is archived or deleted automatically. Each scope stores up to 500 counters and hashes in a private `.usage.json` file. Edited notes start with new counters.
- `/memory migrate preview` locally suggests condition/lesson pairs for unambiguous single-line English or Russian notes, showing up to eight examples. It skips existing rules and secret-like text, contacts no provider and writes nothing. Check each suggestion before saving a rule manually.
- Session retrieval masks matched identifiers in short candidate excerpts. Jev never receives the entire branch. In shadow mode or on failure, the answering model still receives the approved branch.
- Skill suggestions send up to four visible skill names, descriptions and matching terms from those descriptions, never the raw prompt. Explicit skill selections bypass suggestions.
- Routine monitors send only counts for up to 40 recognized heartbeat or unfinished progress lines. Explicit watches, terminal events, dropped lines and unfamiliar output pass through unchanged.
- `/usage` → 6 shows calls, errors, applied decisions, latency, characters saved and avoided wakeups. Missing costs are unknown, not zero.

**Synthetic checks**

`/classifier benchmark tasks` replays the task rules offline. All provider probes require confirmation and use synthetic cases, not chat history. They do not change routing.

- `/classifier compare ORDER` checks 48 bilingual cases per target. `/classifier validate ORDER` uses 24 separate examples. Both report false positives and negatives at 0.5 and 0.8.
- `/classifier benchmark [PROVIDER[/MODEL]]` checks 120 feature decisions and 40 passage choices on one Jev model. It stops on the first failure and reports coverage separately from accuracy.
- `/classifier benchmark quantiles [PROVIDER [FIRST]]` compares two difficulty prompts and nine quantiles (0.30–0.95) from one response per synthetic hint. It reports exact, under- and overestimation counts separately for development (100) and validation (200, including the 40 battery cases). No live thresholds change. A confirmed Jev run sends at most 300 requests.
- `/classifier benchmark battery [PROVIDER [FIRST]]` tests 40 synthetic tasks (four per language and difficulty). Each request shares one public hint across ten questions. Mu rescales a four-level score; Distill maps the winning step and mistake cost. Both are approximations, not upstream policies. Expected and quantile (75th percentile) use the five-way choice distribution, not score confidence. Hybrid combines flags and local rules. Exact and within-one counts use rounded predictions; MAE uses unrounded values. Expert FN and FP count missed and spurious top-level assignments. Same confirmation and continuation rules as below.
- `/classifier benchmark prompts [PROVIDER [FIRST]]` compares the original routing question, Russian wording and the same Russian options in a different order. It also checks five difficulty levels and compares two blocker prompts. These are frozen experiments, not live routing policy. The 200 task hints and 60 blocker hints are synthetic. The first configured Jev model is used unless overridden. Confirmation allows up to 260 requests without retries or fallback. `FIRST` is a one-based start index. If a call times out, skip its index rather than retrying it. External benchmark calls have a timeout of at least 15 seconds. Only complete responses are scored. A missing provider charge is not a zero cost.

The output filter defaults to `auto`. Use `/output-filter shadow` for manual review and `/output-filter on` after a successful preview. The classifier gets counts, not commands or log text. Automatic LSP reports can group repeated messages while retaining every position. Explicit LSP calls are unchanged.

Only successful, complete, top-level bash results with at least 512 characters of potential savings qualify. The filter can collapse consecutive identical lines and increasing percentage updates. For simple test, build and install commands it also recognizes passing Go, Node and Rust test lines, Cargo and CMake build steps, successful npm, Go and Cargo downloads, npm timings and selected Cargo fingerprint traces. Additional candidates include git status, repeated lint findings, healthy kubectl/Helm output and successful CI steps. Generated diff lines qualify only with an explicit trailing `# overview` on `git diff`. Use `/output-original <id>` for the last 12 shortened bash results in this session (memory only, 30 minutes). Other diagnostics stay visible. A single classifier request asks separately about each detected category. Each approved run keeps its first and last lines and an omission count. Low-confidence categories stay intact. A failed or incomplete response preserves the entire result. It never rewrites commands. Use codemode for exact programmatic output.

Most extensions work without configuration. The useful knobs:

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
| `PI_PERMISSION_LEVEL` | permission | Headless policy level. |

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

## Repository layout

```text
pi-core/
├── extensions/
│   ├── background-jobs/     jobs, monitors, path watches
│   ├── workspace/           stale-read checks, snapshots and rewind
│   ├── code-intelligence/   LSP + tree-sitter + regex skeletons
│   ├── memory/              Claude-format memory and Jev recall
│   ├── permission/          optional AST-backed policy
│   ├── usage/               local /usage panel
│   └── ...                  one directory per feature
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

Run the full suite against an installed pi SDK, without installing a second copy:

```sh
PI_OFFLINE=1 \
PI_TEST_NODE_MODULES="$HOME/.pi/agent/install/releases/1.10.0/node_modules" \
npm run test:agent-features
```

Typecheck the extension set:

```sh
npm run typecheck:agent-features
```

The tests use temporary directories, separate process groups, and local HTTP fakes. They do not call real models or paid APIs. The suite covers permission and session state, job cleanup, bounded logs, atomic saves, `/btw` cancellation, codemode, cache warming, AST shell parsing, partial output, read-watch, todo, question, `index`, memory, notify, checkpoints, the local usage collector, and the vendored-file lock.

---

## Limits and non-goals

- These extensions run with **your user privileges**. They are not an OS sandbox.
- Background jobs belong to the pi process. They survive `/reload`, but not quitting pi. Use systemd or tmux for daemons.
- Checkpoints cover `edit` and `write`. Changes made through `bash`, MCP, or another editor are not automatically reversible.
- `read-watch` detects that a file changed, not who changed it. It is not a lock and not a full multi-agent coordination layer.
- `/usage` uses persisted chat usage and process-local classifier counters. It does not invent subscription limits, and it does not include unrecorded tool costs.
- Memory recall with Jev sends memory summaries and the current query to the selected provider. Do not store secrets in memory.

---

## Roadmap

- Isolated-context subagents and a `task` tool.
- Plan mode with a read-only exploration phase.
- Checkpoints for changes made through `bash` and MCP.
- Multi-agent coordination and file-conflict notifications.

---

## Third-party code

Vendored code and WASM grammars are listed in [`THIRD_PARTY.md`](THIRD_PARTY.md), with exact upstream commits and license files in [`licenses/`](licenses). [`third-party.lock.json`](third-party.lock.json) records the SHA-256 of every vendored file and license.

Verify the inventory offline:

```sh
npm run third-party:check
```

The check rejects a changed vendored file, a missing license, and any unlisted file under `vendor/` or `licenses/`. After an intentional upstream refresh, update the copied files and run:

```sh
npm run third-party:lock
```

`lock` only refreshes hashes for files already declared in the lock; it does not fetch upstream and does not silently add new files. This repository does not include an automatic upstream updater.
