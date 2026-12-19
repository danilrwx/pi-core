# Tool profiles: what changed the token count?

[Overview](../README.md#benchmarks) · [Session data (CSV)](tool-profiles.csv) · [Archived experiment](benchmarks.md) · [Startup options](reference.md#startup-tools)

Across 56 paired cases, Bash only (A) used **1,057,016 fewer tokens** than Vanilla Pi (V). Of those, 731,127 were cache reads and 325,889 were new input, cache writes or output. The distinction matters: on Sol, total tokens fell by 57.5% but tokens excluding cache reads **rose by 3.8%**.

![Total tokens split into cache reads and all other tokens for six profiles](tool-profiles.svg)

## By model and provider

Each row sums four tasks per profile. Negative changes mean A used fewer tokens. The last column counts tasks passed out of four, not individual assertions.

| Model · provider | CSV key | V total | A total | Change | Excl. reads | Pass V → A |
|---|---|---:|---:|---:|---:|---:|
| GPT-6.3 Astra · OpenAI | `astra` | 48,264 | 19,081 | -60.5% | -6.1% | 4 → 4 |
| GPT-6.2 Sol · OpenAI | `sol` | 54,425 | 23,121 | -57.5% | +3.8% | 4 → 4 |
| GPT-6.1 Terra · OpenAI | `terra` | 55,635 | 25,519 | -54.1% | +3.4% | 4 → 4 |
| GPT-6 Luna · OpenAI | `luna` | 76,740 | 35,363 | -53.9% | -59.5% | 3 → 4 |
| GPT-6 Luna · Flant | `fluna` | 93,487 | 49,427 | -47.1% | -50.5% | 4 → 4 |
| Gemini 4 Argon · Flant | `argon` | 138,378 | 54,981 | -60.3% | -48.1% | 4 → 4 |
| Gemini 4 Neon · Flant | `neon` | 467,408 | 149,409 | -68.0% | -60.2% | 4 → 4 |
| Grok 4.7 · Flant | `grok` | 273,779 | 222,790 | -18.6% | -30.7% | 4 → 3 |
| Kimi K3.1 Pro · Flant | `kimi` | 111,370 | 95,848 | -13.9% | -34.0% | 4 → 4 |
| Qwen4 35B A3B · Flant | `qwen` | 102,886 | 42,323 | -58.9% | -18.1% | 4 → 3 |
| DeepSeek V4.1 Flash 1214 · Flant | `dsflash` | 65,946 | 33,383 | -49.4% | -17.3% | 4 → 4 |
| GLM 5.3 Flash · Flant | `glmflash` | 111,724 | 85,061 | -23.9% | -1.9% | 3 → 3 |
| GLM 5.4 · Flant | `glm` | 670,447 | 424,343 | -36.7% | -35.5% | 4 → 4 |
| MiniMax M4 · Flant | `mini` | 305,784 | 258,608 | -15.4% | +2.7% | 3 → 4 |

## All profiles

| Profile | Initial tools | Cache reads | Excluding cache reads | Estimated API cost | Pass |
|---|---|---:|---:|---:|---:|
| V | Vanilla Pi: Read, Bash, Edit, Write | 1,657,950 | 918,323 | $2.7264 | 53/56 |
| A | Bash | 926,823 | 592,434 | $1.8589 | 53/56 |
| B | A + Edit | 1,089,130 | 626,509 | $1.8488 | 53/56 |
| C | B + Write | 1,239,501 | 693,786 | $2.0353 | 54/56 |
| D | C + Read (same tools as V) | 1,003,114 | 656,695 | $1.9186 | 54/56 |
| E | D + CodeMode + Tool Search | 1,414,083 | 721,556 | $2.2333 | 54/56 |

A–E used a local development snapshot of pi-core, not a released package. V → D compares the package with the same initial tools. D → A changes the tools and the prompt that describes them. Recovery tools could load after filtering. **None of these profiles measures the interactive Bash + Tool Search default with live MCP.**

The table includes failures. On the 47 cases that passed under every profile, A used 749,544 tokens against 1,581,007 for V (−52.6%), or 382,453 against 628,284 excluding cache reads (−39.1%). This subset omits difficult cases. One Vanilla Neon development run triggered automatic compaction. Excluding that pair, A still used 32.3% fewer total tokens.

## How we tested

Two batches on Pi 1.10.0 covered 14 model/provider combinations × six profiles × four tasks. Each combination ran **once** in print mode with explicit tools and a fresh synthetic workspace. No live MCP, skills, prior chat history or Codex CLI. OpenAI used low reasoning effort; Flant used provider defaults. We randomized run order but did not reset provider caches. Parallel execution makes timing comparisons unreliable.

- **audit:** review Go code without editing it. Check the word limit and coverage of the relevant functions, with spot checks.
- **dev / fix:** implement a feature or repair a concurrency bug. Preserve existing tests and the module definition, add tests and run the race detector. Independently run the suite with hidden cases using `go test -race -count=5`.
- **tools:** inspect Git status and test logs without changing files. Run the required commands and return the exact JSON object without Markdown.

A pass also required a completed response within the limits: 320 seconds, 16 requests, 160,000 bytes per request body and 8,192 output tokens per response. Grok A timed out on development even though the code passed its checks. Three interrupted Grok connections were retried from clean workspaces; the replaced attempts are excluded.

## Reading the CSV

The 336 rows cover **1,827 requests and 11,539,904 reported tokens**. Group by `profile` and sum `total` for the chart. Subtract `cache_read` to count only `input + cache_write + output`. Reported compaction usage is included. Pair rows by `model` and `task`. The CSV contains counters and verdicts, not conversations or tool output.

The USD column applies catalog prices to each token category. It does not measure subscription usage. Models tokenize differently, and high-volume runs weigh more in these totals. A single sample per case cannot establish equal quality or predict savings on another workload.
