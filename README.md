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
| `/classifier [status \| auto \| local \| provider/model,...]` | classifier | Select a classifier and save the order for future sessions. |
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

Use **one model for every feature** with `/classifier jev` or `/classifier flash` (Julia-2 Flash). Pi selects an available registered model, preferring providers already in your order, and saves one exact `provider/model` ID. An unavailable family leaves settings unchanged. A single exact ID pins all live classification, including the orchestrator. There is no model fallback on missing credentials, errors or HTTP 402. Feature modes, thresholds and ordinary non-model behavior remain independent. Explicit benchmarks still use their documented targets.

A pin grants **no private data permission**. Memory, sessions and skills skip classification unless their feature order authorizes that ID, or their existing bare provider permission covers Jev. A feature-specific list takes precedence over `privateFallback`. To authorize one feature explicitly, use `/classifier feature memory shadow PROVIDER/MODEL` with the exact selected ID. Review what the feature sends first. Flash requires a compatible Pi classifier registration; `/classifier local` installs Julia-1, not Flash.

Use `/classifier` to select a registered classifier, `/classifier status` to inspect the active order, or `/classifier auto` to try registered Jev models from OpenRouter and Flant first, then installed Julia. Missing models or credentials are skipped. A negative or uncertain local answer is not retried in the cloud. The command writes `~/.pi/agent/classifier.json` atomically. Credentials stay in Pi. Example:

```json
{"order":["openrouter","flant","local"],"memory":false,"threshold":0.8,"timeoutMs":2500}
```

Use `/classifier local` for CPU-only classification without a login, server setup or cloud fallback. On Linux ARM64 and x64, Pi asks before downloading the pinned llama.cpp runtime and Julia-1 Q8_0 (about 190 MB, SHA-256 verified; requires curl and tar). The first request starts a private worker on a Unix socket. It stops after 60 idle seconds, when switching away, or on session shutdown. This does not enable memory recall or change the chat model.

The minimal configuration is `{"order":["local"]}`. Optional overrides in `local` replace only the supplied fields:

```json
{"order":["local"],"local":{"threads":2,"idleTimeout":30}}
```

Defaults: `model` = `Julia-1-Q8_0`, `threads` = available CPU count minus one (minimum 1, maximum 4), `context` = 1024 tokens, `idleTimeout` = 60 seconds. To use another compatible System One GGUF, put it in `~/.local/opt/pi/julia-1/models/` alongside the default weights and set `local.model` to its file name. For an independently managed llama.cpp router use `/classifier llama.cpp/ID`.

If a model or its credentials are missing, the next configured provider is eligible. Only HTTP 402 permits switching after a request. Malformed settings never activate a cloud fallback. Cloud calls can incur charges, including in shadow mode.

The default is `auto`: the first valid decision for each feature and policy in the Pi process is previewed, not applied. Subsequent qualifying decisions apply without a manual switch. Errors never count as a preview. Explicit `off`, `shadow` and `on` settings still take precedence. Use `/classifier status` to inspect routing. To keep suggestions in preview only:

```text
/classifier feature memory shadow local
/classifier feature background shadow
/classifier feature sessions shadow local
/classifier feature skills shadow local
/output-filter shadow
```

After a successful shadow decision in this process, review the result and use e.g. `/classifier feature memory on`. Use `/classifier feature memory auto` to restore automatic operation or `off` to disable. The commands persist settings; each entry under `features` accepts a mode or overrides like `{"mode":"shadow","order":["local"],"threshold":0.9,"timeoutMs":2500}`. Legacy `memory` and `outputFilter` remain readable. An absent orchestrator policy keeps the plan's existing opt-in. A feature policy cannot grant plan permissions. Child thinking effort follows complexity and model support unless the plan specifies `effort`; the parent stays unchanged.

- In unpinned mode, new memory, sessions and skills policies default to local. To allow Jev fallback for these three features, explicitly set `"privateFallback":["openrouter","flant"]`. Only matching bare provider names from `order` are eligible after local; explicit per-feature orders override this list. An explicit provider order can send queries and note summaries, short session excerpts or skill descriptions to that provider. Only select a provider authorized for these data. The session-only `/memory jev shadow` shortcut uses the configured memory route; check it first.
- Use `/memory rule When packaging the desktop app => Include the offline dictionary` to save a project rule. The memory tool accepts `{ "action": "add", "trigger": "When packaging the desktop app", "lesson": "Include the offline dictionary" }`. The condition (up to 240 characters) is stored in Markdown front matter and the lesson in the body. Ordinary notes need no migration. Manual search covers both fields.
- Automatic recall matches the condition, not the lesson. With local first, full term overlap or three matching stems can select a rule without inference. Weaker matches need at least two stems and classifier approval. Rules are omitted in off mode; shadow shows proposed IDs while retaining ordinary keyword results. A configured classifier receives the condition instead of the lesson, tags or title. Choose specific conditions and do not store secrets.
- `/memory stats` counts notes actually added to the prompt, not successful use. Record explicit feedback with `/memory feedback project/<id> useful` or `/memory feedback global/<id> miss`. Three misses with no positive votes flag a note as possibly stale. Eight recalls without votes mean unverified, not stale. Nothing is archived or deleted automatically. Each scope stores up to 500 counters and hashes in a private `.usage.json` file. Edited notes start with new counters.
- `/memory migrate preview` locally suggests condition/lesson pairs for unambiguous single-line English or Russian notes, showing up to eight examples. It skips existing rules and secret-like text, contacts no provider and writes nothing. Check each suggestion before saving a rule manually.
- Memory ranks all notes locally, evaluates up to 12 summaries and injects at most five notes within 4,000 characters. `/memory review [query]` suggests maintenance without editing notes.
- Session retrieval ranks blocks locally using word rarity, Russian word forms, ordered phrases and exact identifiers. It masks matched identifiers in classifier previews. With the managed local classifier, excerpts also retain the top lexical match unless its preview shows signs of a tentative or outdated decision. In shadow or on failure the answering model still receives the approved branch. In active mode it can request expansion if excerpts are insufficient. The classifier never receives the whole branch.
- Skills are optional hints, not automatic loads. Explicit names bypass suggestions. Manual-only or hidden skills are never suggested. With `local` first, a single strong RU/EN task match can suggest one bundled skill without inference. Ambiguous matches use up to four candidates plus “none”. Only the managed Unix-socket worker receives the first 640 characters of the prompt. A choice below the configured confidence threshold does not add a hint; shadow distinguishes uncertain choices above 0.2. If the worker is absent, an explicitly allowed provider receives only names, descriptions and matching terms from descriptions, never the prompt. Background filtering sees only counts for routine monitor updates. Completion, failures, explicit watches and unknown events bypass filtering.
- `/usage` → 6 shows classifier calls, errors, applied decisions, latency, characters saved and avoided wakeups for this process. Missing provider costs are unknown, not zero. `/classifier compare local,flant` tests 48 fixed synthetic cases per target (24 English and 24 Russian, balanced yes/no; includes the original six). It reports false positives and false negatives at 0.5 and 0.8 on answered cases, with confirmation before external calls. It does not sample private history or change routing. `/classifier validate local,flant` checks 24 separate examples. It additionally compares a three-pass experimental score on managed Julia only; it never applies this score to live requests. Both suites test boolean decisions, not end-to-end agent behavior.
- `/classifier benchmark all` runs the local tasks, output/background rules, context and skills replays. Synthetic fixtures only; no provider fallback, paid chat or changes to notes. The suites have different denominators, not one accuracy score.
- `/classifier benchmark tasks` scores six task kinds, five difficulty levels and advisory delegation on 100 development and 200 validation prompts. The four-step GPT simulation assumes a known stage role and an empty snapshot; it measures agreement with labels, not model quality or savings. A second replay compares four-way intent on the same 200 hints using the managed classifier's intent and blocker questions. Confidence is not calibrated trust. No route changes during replay.
- `/classifier benchmark properties` makes 350 local-only requests (ten Boolean questions per task). It fits four regularized logistic models for the difficulty boundaries on 100 development tasks, then compares local features, predicted properties and both at fixed quantiles on the original 200 tasks and 50 new bilingual cases. The 200-case report compares per-property thresholds, Platt scaling and isotonic regression fitted only on development labels. Properties without both classes are excluded. The 50 new cases also report balanced accuracy at 0.5 and ranking AUC. No external fallback, persisted weights or routing changes.
- `/classifier benchmark julia` searches two local difficulty policies on synthetic tasks. Each of four binary splits has four prompt variants: 256 combinations per family, not 256 independent model calls. The tree varies language and answer order. Pair comparisons swap the task with a fixed reference and average the two probabilities after correcting their direction. Each split chooses a threshold on the 100 development examples by balanced accuracy. Overall selection maximizes exact hits, then minimizes absolute error and missed experts. The frozen winners are scored on 200 validation tasks against local rules. A separate binary control places the task and one medium reference directly in the answer options. This CPU-only replay makes 6,200 local requests, may take several minutes, never calls Jev and does not change settings.
- `/classifier benchmark quantiles [PROVIDER [FIRST]]` compares two difficulty prompts and nine quantiles (0.30–0.95) from one response per synthetic hint. It reports exact, under- and overestimation counts separately for development (100) and validation (200, including the 40 battery cases). No live thresholds change. Defaults to local; a confirmed Jev run sends at most 300 requests.
- `/classifier benchmark battery [PROVIDER [FIRST]]` tests 40 synthetic tasks (four per language and difficulty). Each request shares one public hint across ten questions. Mu rescales a four-level score; Distill maps the winning step and mistake cost. Both are approximations, not upstream policies. Expected and quantile (75th percentile) use the five-way choice distribution, not score confidence. Hybrid combines flags and local rules. Exact and within-one counts use rounded predictions; MAE uses unrounded values. Expert FN and FP count missed and spurious top-level assignments. Same confirmation and continuation rules as below.
- `/classifier benchmark prompts [PROVIDER [FIRST]]` compares the original routing question, Russian wording and the same Russian options in a different order. It also checks five difficulty levels and compares two blocker prompts. These are frozen experiments, not live routing policy. The 200 task hints and 60 blocker hints are synthetic. Local by default; an explicit Jev target and confirmation allow up to 260 requests without retries or fallback. `FIRST` is a one-based start index. If a call times out, skip its index rather than retrying it. External benchmark calls have a timeout of at least 15 seconds. Only complete responses are scored. A missing provider charge is not a zero cost.
- `/classifier benchmark context` replays memory rule ranking and session excerpt selection. Unsupported excerpts come from no-answer queries; full fallback and missing predictions are separate from hits.
- `/classifier benchmark skills` compares boolean questions, a single choice and the local rule/choice policy on 99 synthetic RU/EN requests. Requires the seven bundled model-visible skills and the managed local worker. Only complete queries count. The hybrid result reuses the same choice predictions; its call count is simulated. No cloud calls.
- `/classifier benchmark mu [PROVIDER]` compares putting five candidates in shared state versus appending each to its own question. It reuses 40 synthetic retrieval queries and separately tests 24 coding tasks with applicability triggers and Mu-style wording. The latter changes both the format and the question. Local-only runs also test one choice among five candidates or none (192 requests total). That variant selects at most one candidate regardless of confidence, so it can miss additional correct answers. Only complete queries count. For boolean questions, scores at or above 0.8 select a candidate; scores strictly between 0.2 and 0.8 are uncertain and not selected. Local only unless you specify and confirm a provider (128 synthetic requests, no retries). This never moves real memory or session content into instructions.
- `/classifier benchmark distill PROVIDER` trains two experimental logistic relevance heads in memory on 400 synthetic bilingual queries with five passages each. One uses lexical features alone; the other adds local probabilities. After explicit confirmation the teacher receives 400 training and 40 independent evaluation requests (no labels or private content), one attempt each. Both heads use a fixed 0.5 cutoff, raw classifiers use 0.8. The 200 evaluation decisions share 40 queries; compare F1 and errors against rejecting everything, not just accuracy. Evaluation deliberately changes domains. Weights are reported, never installed. No automatic routing changes.
- `/classifier benchmark direct [PROVIDER]` compares 80 previously evaluated semantic cases (action threshold 0.8) and 40 new three-passage questions (top choice or none). Local-only experiments include calibration on 80 separate examples, the skill filter, agreement across three rotations, and binary memory questions vs. passage choices on 60 correlated pairs from the same 20 ranking queries. The optional provider receives only the 120 original synthetic probes after confirmation, without retries or fallback. Provider-reported billing may be unavailable. No settings change.
- `/classifier benchmark policy` probes the installed local model on 120 additional fixed cases at threshold 0.8, then replays the local-first rules on the same answers. No provider calls outside the local worker. The replay counts model time only, not hook latency. It shows 15 synthetic bypass stress cases separately and reports exact four-way intent before thresholding. This is a decision benchmark, not an end-to-end replay.
- `/classifier benchmark` runs 240 additional synthetic requests locally. Each feature has 20 calibration and 20 validation cases, balanced by expected action. The benchmark selects a local threshold per feature from 0.5–0.9 in steps of 0.1. It keeps 0.8 unless a complete calibration split shows more correct decisions without extra false positives. It never writes these thresholds to settings.
- `/classifier benchmark flant` also asks permission to send only the 120 validation requests to one registered classifier. The report compares baseline, tuned local, remote and a simulated cascade. The cascade uses the remote answer only when local confidence is below 0.8 (boolean: `max(p, 1-p)`; choice: confidence in the selected label). Its latency sums paired timings; its external count is hypothetical. Missing answers reduce coverage, not negative votes. A failed call stops that batch without retry.
- These are single-question probes, not workflow replays. Output uses the count-only cloud question for both models. Relevance probes use one candidate with varied phrasing. Choice probes score action groups, not exact intent: suppress a wakeup or classify as change/verification. The validation report separates 16 counterfactual stress cases normally blocked before classification. No history, source files or real command output are sampled.

When `local` is first for a feature, two count-based decisions use `rules/local` without starting a model or contacting a fallback provider. After the usual output safety checks, a bash category needs at least five eligible interior lines, and the final reduction must still save 512 characters. A monitor batch of up to 40 recognized heartbeat or unfinished percentage lines updates progress or collects heartbeats for the next summary. Unknown, mixed-with-unrecognized, dropped and terminal events still pass through. The normal preview and off modes apply. Cloud-first configurations and automatic LSP reports still use model decisions.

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
