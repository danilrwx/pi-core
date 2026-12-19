# Tool comparison: six starting profiles

[Current benchmark](../README.md#benchmarks) · [All 336 sessions (CSV)](tool-profiles.csv) · [Earlier experiment](benchmarks.md) · [Startup options](reference.md#startup-tools)

**Bash only used 41.0% fewer total tokens than Vanilla Pi** across 56 paired cases. Excluding cache reads, the reduction was 35.5%. Both passed 53 of 56 cases, with different failures.

This experiment tested an earlier development version. **Bash only is not today’s interactive default**, which also includes Tool Search when available.

![Total tokens split into cache reads and all other tokens for six profiles](tool-profiles.svg)

## By model and provider

Each row sums four tasks. **V** is Vanilla Pi. **A** is pi-core with Bash only. Both change columns compare A with V. Negative values mean fewer tokens.

On Sol, total tokens fell by 57.5%, but tokens excluding cache reads **rose by 3.8%**. The last column counts tasks passed out of four.

| Model · provider | CSV key | V total | A total | Total change | Change excluding cache reads | Pass V → A |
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

All totals include failed runs. Compare **V and D** to hold the initial tools constant: D used 35.6% fewer total tokens. Compare **D and A** to see how changing the tool list and its prompt affected usage. Recovery tools could load after filtering.

Two checks show how individual runs affected the totals:

- **Only cases passed by every profile:** across these 47 cases, A used 749,544 tokens versus 1,581,007 for V (−52.6%). Excluding cache reads, the counts were 382,453 and 628,284 (−39.1%). This excludes harder cases.
- **Without the Neon development pair:** Vanilla compacted automatically in this run. Removing the pair still leaves A with 32.3% fewer total tokens.

## How we tested

We ran 14 model/provider combinations × six profiles × four tasks on Pi 1.10.0. Each combination ran **once**. We used print mode, explicit tools and fresh synthetic projects. We disabled live MCP, skills and prior history.

OpenAI used low reasoning effort. Flant used provider defaults. We randomized run order but did not reset provider caches. Runs overlapped, so elapsed times are not directly comparable.

- **audit:** review Go code without editing it. Check the word limit and coverage of the relevant functions, with spot checks.
- **dev / fix:** implement a feature or repair a concurrency bug. Preserve existing tests and the module definition, add tests and run the race detector. Independently run the suite with hidden cases using `go test -race -count=5`.
- **tools:** inspect Git status and test logs without changing files. Run the required commands and return the exact JSON object without Markdown.

A run had to finish within 320 seconds and 16 requests. Each request body was limited to 160,000 bytes and each response to 8,192 output tokens.

Grok A timed out on development even though its code passed the checks. We retried three interrupted Grok connections in clean workspaces. The CSV excludes the interrupted attempts.

## Reading the CSV

The [CSV](tool-profiles.csv) covers **1,827 requests and 11,539,904 tokens**, including reported compaction usage. It contains counters and verdicts, not prompts or tool output.

1. Group rows by `profile`. Sum `total` for the chart.
2. Subtract `cache_read` to get `input + cache_write + output`.
3. Match profiles by `model` and `task` for paired comparisons.

The `estimated_usd` column uses catalog rates, not subscription charges. Models tokenize differently. Large runs contribute more to the totals. One run per case cannot establish equal quality or predict savings on another workload.
