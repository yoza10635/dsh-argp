[中文](README.md) | English

# dsh-argp — pruning-based context compaction for long sessions, with reversible forgetting

[![CI](https://github.com/yoza10635/dsh-argp/actions/workflows/ci.yml/badge.svg)](https://github.com/yoza10635/dsh-argp/actions/workflows/ci.yml)
[![GitHub Release](https://img.shields.io/github/v/release/yoza10635/dsh-argp)](https://github.com/yoza10635/dsh-argp/releases)
[![npm version](https://img.shields.io/npm/v/dsh-argp)](https://www.npmjs.com/package/dsh-argp)
[![npm downloads](https://img.shields.io/npm/dm/dsh-argp)](https://www.npmjs.com/package/dsh-argp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Jump to**: [Who it is for](#who-it-is-for--who-it-is-not-for) · [30-second start](#30-second-start) · [Measured comparison](#measured-comparison) · [Quality benchmark](#quality-benchmark-bench--128k--192-runs) · [How it works](#how-it-works) · [Known limitations](#known-limitations) · [Install & compatibility](#appendix-install-and-host-compatibility)

**Long sessions fill the context window, and LLM summary-style compaction is expensive, slow, and shreds the prefix cache — and what it forgets is gone for good.** This plugin for [DeepSeek Harness](https://github.com/deepseek-ai/dsh) (dsh) compacts in a different direction: only stale, superseded, out-of-focus tool results are pruned deterministically by entity label (**0 LLM; same input, same output, recomputable**), their originals always stay in the append-only log and come back verbatim by label or keyword; conversation prose gets its LLM summary only inside compaction transactions, never between turns.

**Vs competitor W (same 46-turn corpus, paired run on the same face and parameters; this-plugin side = the unreleased 2.3.1 build): cost −25.2% · wall clock −12.5% · hit +2.3pp · long-term recall 7.5 vs 2**

**Vs the host's native compaction: similar price (¥4.18 vs ¥4.36), but forgetting is reversible — long-term recall 8/10 (2.0 series) vs 2/10, everything deterministic and recomputable, and tool-heavy sessions run 0 LLM end to end**. All calibers are bulleted under the [measured-comparison](#measured-comparison) table

```bash
dsh plugin --profile <name> add dsh-argp
```

Works out of the box: the package ships its own bundle patch (disables the stock `compaction-basic` and mounts this plugin); the profile layer only carries config overrides. Host admission range and the minimal-preset caveat live in the appendix below.

![Desktop screenshot: the turn-40 compaction transaction — 113 atoms / ≈155,576 tok booked in one shot](assets/desktop-compaction-t40.png)

Full replay on 2026-11-23: the host's native compaction **never fired once** — 4 ARGP compaction transactions, ≈0.66M tokens shadowed in total; the screenshot above is that very turn.

## Who it is for / who it is not for

**It is for you if —**

- you run **tool-heavy long sessions** (lots of file reads, commands, searches): pruning is judged only on facts that already happened (a newer read of the same file, the file was modified, a current-turn label reference); no model cooperation required, same input same output, recomputable;
- you want **forgetting to be reversible**: pruned originals stay in the log verbatim — `recall_history` fetches by label, `search_history` fetches by literal keyword (including conversation prose already condensed away);
- you need a **controllable bill**: 0 LLM everywhere except prose condensation — ordinary load needs ≈120 turns to reach the condensation criterion, so tool sessions and short sessions cost zero LLM.

**It is not for you if —**

- you expect "compaction at zero cost": every transaction necessarily causes one re-prefill of the retained span (the first request after compaction hits near zero, the next recovers) — this one-off cache tax is a design cost, not a bug (see Known limitations);
- your host is still on the `0.1.x` line (outside the admission range — the plugin is silently skipped) or you run the minimal preset (inactive by default; one profile line enables it);
- your window is <64K or your sessions are attachment-heavy: the barrier/attachment face has no release mechanism at all and must be added on top of the recommended window (see the recommended-window line under Known limitations).

## 30-second start

- Type **`/argp`** in a session: budget, trigger line, prune/recall/cache audit on one card. **`/compact`**: run one manual compaction (full prune + prose condensation).
- Automatic compaction is on by default: before a request is sent, anything at or above the "declared window − output budget − 2%" line triggers a standard compaction transaction first (on by default since 2.2.0); the provider's overflow rejection (400) is demoted to the last-resort net. The single knob is the "Compaction threshold" setting (Settings → Plugins; a 0–1 ratio moves the line earlier, live, no restart); `ARGP_FACTOR_EGRESS=0` is a hard override back to the 400-fallback shape.
- The three recall tools `recall_history` / `search_history` / `list_labels` are automatically available to the model (shared character budget: 5% per call / 10% cumulative of the window; exhaustion is stated explicitly).

```text
ARGP 2.3.0 · engine: factor · preset: standard
world: dispatch=takeover@live egress=on(old-line)@live tiered=flat@boot clip=off@boot qscore=off@boot pressure=off@boot shadow=off@boot peratomDebug=off@live
budget: trigger 209.7k / retain 41.9k · now 88.4k (source=anchored)
prunes: 7 · last 3 ranges / 41 items / 12.8k→3.1k · pruned index 156
recall: 12 calls · 9 hits (75%) [this process]
cache (provider usage; per-request prefix reuse):
  · turn 40 step 1 · prompt 88.4k / cached 2.3k (3%) · refill [tx 7c42e91b]
  · turn 41 step 1 · prompt 90.6k / cached 85.7k (95%)
post-compaction: 1 refill(s) · 0 repeat miss(es) [this process]
```

`source=anchored` means occupancy is anchored to provider-reported usage, and the `cache` block reads the same usage — the `refill` on the first request after compaction is unavoidable, while a `repeat-miss` on a later request of the same transaction means something else is still invalidating the prefix. The `world` line is the fingerprint of what is actually in effect (derived env values + when they apply — look here first when debugging). `ARGP inactive` means the session hit `skipPresets`.

## Measured comparison

Same 46-turn workload (same prompts and materials, fully serial single-arm, same endpoint/model, declared window 262,144), n=1 per column; calibers are bulleted under the table:

| Dimension | Host native | This plugin, 2.0 series | This plugin, default shape (since 2.2.0) | Competitor W | This plugin 2.3.1 (unreleased build) |
|---|---|---|---|---|---|
| Mechanism & trigger | est. pre-clamp + periodic LLM summary | deterministic label-group pruning + double-gated condensation, **wall-trigger** (98.4% of window) | same, **early-trigger** (egress gate ≈ window − output budget − 2%) | chunked LLM summary, vendor threshold 163,608 | same as default, line ≈191K verified |
| Compaction transactions | periodic LLM summaries included | 0-LLM first | 9 tx = 6 summaries + 3 deterministic | 10 tx, all LLM | 16 tx = 6 cache-shaped summaries + 10 deterministic |
| Reference price (DeepSeek off-peak) | ¥4.36 | **¥3.69** ⚠ | ¥4.18 | ¥5.67 | **¥4.24** |
| Wall clock | 61.8 min | **43.3 min** | 40.8 min | 65.4 min | 57.2 min |
| Prefix cache hit rate | 95.6% | **97.8%** | 96.5% | 93.8% | 96.1% |
| Peak utilization | 50.0% | 98.4% | 73.0% | 61.7% | 72.7% |
| Long-term recall (10 Qs, recall turns allowed) | 2/10 | **8/10** | 2.2.1 re-run: see notes | 2/10 | **7.5/10** |
| Forgetting reversible | ✗ | ✓ | ✓ | ✓ | ✓ |
| Measured batch (2026) | 11-14/15 | 11-14/15 | 11-26 | 11-30 | 11-30 |

Notes:

- **Two trigger books.** The 2.0-series column is wall-trigger: transactions fire on the provider's 400 overflow rejection, at 98.4% of the window; the default-shape and 2.3.1 columns are early-trigger via the egress gate (line ≈ window − output budget − 2%). Different trigger strategies are different calibers: the books stand side by side and never substitute for each other; `ARGP_FACTOR_EGRESS=0` returns to the wall-trigger shape.
- **⚠ ¥3.69** is trigger-point pricing, **not an efficiency advantage — do not cite it as "cheaper than the default shape"**: hugging the wall buys the table-best 97.8% hit / lowest miss (1.363M) — a hit token costs 1/50 of a miss token — at the price of zero headroom: if the host's max_tokens clamp line sits below the pressure line the session starves, and the trigger depends on endpoint rejections. The ≈¥0.49 gap over the default shape is the premium on that headroom.
- **Competitor W column.** 2026-11-30 verbatim replay of the same 46 turns (incl. 4 host injection turns), headless-runner face, window locked to 262,144, vendor geometry (threshold 163,608 / retain 31,457 vs this plugin's 209,715 / 41,943); the constraint-retention audit was disabled via the vendor's production escape hatch; all 10 chunked-summary transactions landed — the summary calls themselves missed 934K tokens (chunked summaries re-prefill the prefix), W's main cost item.
- **2.3.1 column.** Unreleased build (`[Unreleased]` line), same face and parameters as W (model params matched field-by-field); egress line ≈191K active (peak prompt 192,210); 16 transactions, 0 failures, 0 dead turns; in-place slimming on by default (working-set exemption + wall-case clip; 3 atoms slimmed on arrival, 4 at the wall).
- **Long-term recall.** 10 questions, recall turns allowed. 8/10 is the 2.0.0 measurement; the 2.2.1 re-run shows a structural out-of-band result on the "verbatim material back" axis (while the honesty axis answers truthfully) — both books are in the appendix, read together. W 2/10 = 2 verbatim quotes + 8 misses (≥2 with material on file); 2.3.1 7.5/10 = same set: 7 verbatim + 2 judged correct + 1 half.
- **Pricing & n.** Prices convert provider-reported usage at DeepSeek off-peak ¥1 / ¥0.02 / ¥4 per million tokens (local endpoint, not a bill); all columns include summary calls; n=1 per column; the default-shape column is the 2.2.0 build (2.2.1 at the same caliber: ¥4.41 / 44.6 min / 96.14% — n=1 spread, ledger in the appendix). The gap vs native is config-sensitive: at smaller output budgets the trigger line returns near 0.8×window and the gap narrows.
- **The 1.x line is not a comparison target.** Per-turn LLM summarization (v1.11.2: ¥11.58 / 114.7 min / 83.3% hit) is a deprecated shape and was demoted from the headline comparison; its full token breakdown stays in the appendix "first-batch full ledger".

## Quality benchmark (bench · 128K · 192 runs)

Controlled four-arm benchmark (2026-11-29, [bench/](bench/)): 16 synthetic evidence-chain tasks × 4 arms × 3 replicas, declared window 131,072, output budget maxTokens 16,384 (task-design v3 caliber), temperature=0, local Qwen3.8-Flash-Next; 192 runs with zero errors, task-level pairing + bootstrap 95% CI:

| Arm | Quality score¹ | P4 self-generated evidence | Reference cost² | Total wall |
|---|---:|---:|---:|---:|
| B naive truncation | 37.1 | 0% | 9.39 | 0.90h |
| C host-native summary | 83.3 | 25% | 30.14 | 2.01h |
| C+ host summary + bare grep | 99.2 | 98% | 30.31 | 2.03h |
| **D this plugin (reversible masking)** | **99.6** | 100% | **17.11** | **1.37h** |

Reference cost decomposition (three token classes at 1 / 0.02 / 4 per M tok; totals):

| Arm | Miss tok (cost · share) | Hit tok (cost · share) | Output tok (cost · share) | Total |
|---|---|---|---|---:|
| B | 6.41M (6.41 · 68%) | 21.33M (0.43 · 5%) | 0.64M (2.55 · 27%) | 9.39 |
| C | 24.86M (24.86 · 82%) | 59.20M (1.18 · 4%) | 1.02M (4.10 · 14%) | 30.14 |
| C+ | 24.82M (24.82 · 82%) | 63.27M (1.27 · 4%) | 1.05M (4.22 · 14%) | 30.31 |
| D | 12.25M (12.25 · 72%) | 76.14M (1.52 · 9%) | 0.83M (3.34 · 19%) | 17.11 |

Reading: C/C+ carry ~82% of their cost in cache-miss input (the direct bill of summary re-fill semantics); D's 44% advantage comes mainly from halved misses; hit volume differs 3.6× across arms but costs ≤9% everywhere — **hit-rate differences land in the wall-time column, not the cost column**; summarizer arms have the highest output cost (summary generations priced at 4× too), while B's low total comes from seeing less (truncation), not efficiency.

Three verdicts: **① the retrieval channel alone is worth a P4** — with the same summarizer, adding bare grep (C+−C) lifts the read-then-delete self-generated-evidence probes by **+0.729 [0.521, 0.917]** (C's 25% is summarizer luck — the value-visibility audit shows the same 25% on-surface); **② D and C+ tie on the three evidence-probe forms in small-scale retrieval scenarios** (composite quality scores 99.6 vs 99.2, the gap coming from constraint compliance 100% vs 98%; D−C+ P4 = +0.021 [0.000, 0.063] — the suite can't tell them apart, which is not mechanism equivalence; the suite's retrieval demand is small — 1-2 calls per probe suffice; the advanced retrieval mechanisms' value needs a scale gradient to manifest, untested), with **reference cost ~44% lower and wall time ~33% lower** — mechanism: deterministic pruning issues zero LLM summary transactions (C/C+ median summary ratio ~17.8:1) plus roughly half the cache-miss input (12.3M vs ~24.8M tok); **③ naive truncation is unusable** (0% on all four probe forms; its 85% constraint compliance is a scale artifact of lighter payloads keeping the initial instruction on-surface — the first batch measured 35%).

¹ Quality score = equal-weight mean of five pre-registered primary indicators × 100 (indicator definitions: bench/README.md, "Metrics and statistics"); efficiency is excluded and shown as separate columns. Arm-differentiating signal comes from the probes and constraint compliance — the quality reading is an evidence-accessibility comparison. In this batch the task term is a near-constant floor across arms (B/C/C+ 1.00, D 0.98) — empirical evidence that the task objective is decoupled from the arm comparison.
² Reference price 1 / 0.02 / 4 per M tok (miss / hit / output), relative units, not a bill; comparisons use totals.

Method, full results and reproduction: [bench/README.md](bench/README.md). Relation to the "Measured comparison" table above: that one is a single-workload full ledger (n=1), this one is a controlled multi-arm multi-replica comparison — different calibers, the two books never substitute for each other.

## How it works

**Governing principle: tool results may be pruned; conversation prose is only touched inside compaction transactions.**

- **Eviction (0 LLM)**: tool results get entity labels (`document:<path>` / `command:<family>` / `errorcode:<CODE>` / `scope:<dir>`, plus a `tool:<registered-name>` fallback address); judged evictable, a result becomes a one-line labeled stub; undecided candidates queue by recency and size. Prose is never evicted; focal atoms are protected.
- **Prose condensation (the only LLM path)**: transaction-only, and issued only when the approval criteria are met ("prose ≥ 50% of the declared window" is one of them; ordinary load needs ≈120 turns to reach the line). The summary request shares the live conversation's prefix byte-for-byte (measured 98.8% hit); empty output or failure keeps the original — the failure direction is always "condense less".
- **Overflow fallback (last line of defense)**: when a request is rejected by the provider for overflow (400), a standard compaction transaction runs automatically and the request is retried — the net is never removed.
- **Recall**: stubs carry labels; originals come back verbatim by label; content with no label — especially condensed-away conversation prose — is found and fetched verbatim by literal keyword via `search_history`. At transaction commit the plugin injects the session's vocabulary snapshot, visible to the model every turn.

Fixed strategy values (trigger line, retention target, estimation caliber) are in the appendix "Tuning and measurement caliber"; the transaction protocol, host-compat surface and invariants live in [ARCHITECTURE.md](ARCHITECTURE.md).

## Model requirements

- **Eviction does not depend on the model**: identical behavior on any model (0 LLM determinism).
- **Prose condensation** needs an LLM route for the compaction purpose; by default it follows the host's `agent.options`. If the route is unavailable, condensation is disabled, zero network, originals kept. Condensation quality scales with instruction-following, but the failure direction is always "condense less".
- Labels come from tool arguments and outputs; the model is not required to emit any citation protocol.

## Known limitations

The three that matter most for choosing:

- **The first request after compaction always re-prefills once (unavoidable cache tax)**: compaction rewrites early context, so the retained span cannot reuse the prefix on that request — measured: a 239.5K prompt hit only ~0.2K (47s first token ≈ full prefill), and the next request was back at 94%+. The `cache` block in `/argp` reads provider usage and separates "first request after compaction = refill" from "later request of the same transaction = repeat-miss": the former is the design cost, the latter means something else is still invalidating the prefix (directory/system head). The lever is fewer transactions, not a higher per-compaction ratio.
- **Recommended window (W_min, since 2.2.1)**: the healthy-session floor is ≈ measured fixed face (system / tool schemas / resident files) + focus-quota budget (min(20 groups, 0.3×effective window converted to groups by average group bytes)) + fresh prose (~5K tokens typically) + checkpoint/stub face (~3K) + output budget (mct) + headroom. The **barrier/attachment face is the one component no mechanism can release** (image/file blocks are not text-recallable; neither group-prune nor summarization touches them) and is excluded from the above — recommended line: **window ≥ 64K** (excluding attachment face and oversized pastes; attachment-heavy sessions should add their measured attachment volume). The hard-face F on the status card is an approximation (focal/sticky/recall-pair hard slots are not counted); treat both its display and any derivation as approximate.
- **Window approach and blind-spot diagnostics**: un-prunable live nodes (no label, outside the prune vocabulary) form a diagnostic blind spot as occupancy approaches the declared window; the `/argp` status card surfaces an explicit risk line once un-prunable live reaches 80% of the window (approximate diagnostic). Measured (2026-11-19, 40K-window probe): the current host does **not** silently truncate oversized requests — it sends them in full and returns an explicit `CONTEXT_WINDOW_EXCEEDED`, and session archives stay complete; evicted content is therefore never lost and can be fetched verbatim via `search_history(keyword=...)` (2.1.0). Mitigation: the pre-send egress check (compact first, then send) is on by default under compaction takeover (since 2.2.0); the trigger point can be moved earlier via the "Compaction threshold" ratio setting.

<details>
<summary>The other five known limitations (full text)</summary>

- **The egress gate is on by default under compaction takeover** (since 2.2.0): the pre-step prunes first once a request projects at or above the "window − output budget − 2%" line, preventing two things — ① on endpoints whose real wall far exceeds the declared window (gateway auto-escalation, multi-tier models) 400 never fires while the host clamps `max_tokens` to "window − prompt": sessions with a large fixed face (huge AGENTS.md, many tool schemas) fall into the "clamp line < pressure line (0.8×window)" dead zone and turns get clamped into starvation (observed both on the bench and on a real DeepSeek endpoint with the gate off; both ran cleanly with it on); ② the 400→retry→full-replay waste of requests doomed to overflow. The control/eval arm `ARGP_FACTOR_EGRESS=0` is a hard override (closes even the ratio line; behavior falls back to the 400-fallback net, whose precondition is real wall ≈ declared window); setting "Compaction threshold" > 0 installs a custom ratio line. The compressor's legacy worlds (`ARGP_FACTOR_DISPATCH=0/1`) stay off by default — production behavior unchanged.
- **The summary call is billed and cache-aware too**: manual `/compact` and automatic compaction now share the same **host-style context assembly** (system head + routed history + tail instruction), byte-identical to the live conversation prefix — measured 116,736/118,135 hit (98.8%, 14.0s) for the manual summary request, versus 0 hit / 33.3s when it rebuilt a `U:/A:` transcript. Under takeover the summary reuses the host's hot prefix (measured 93–98% hit), so most of the input tax rides the cache price. Summary output remains bounded by the "prose ≥ 50%" criterion and the output budget; extremely prose-heavy sessions may still not pay off.
- **Post-prune address coverage**: every tool result carries at least one `tool:<registered-name>` address (orphan results with a missing tool name excluded); post-prune vocabulary and interaction rows always list addresses and previews — the old "no entity label, no recall" caveat was retired with the tool factor key. Pure chat prose never enters tool pruning and gets no guessed identity (fail-closed), so it has **no label address** — but since 2.1.0 it is recoverable verbatim by literal keyword through `search_history` (including text already condensed away). Labels are addresses; keyword is the content channel.
- **Oversized results vs. global pre-prune**: under ARGP takeover the host's autonomously triggered global pre-prune is stripped from the presets by this package; the live pre-prune is the *same host service borrowed by this package inside each compaction transaction* (threshold ≈8192 chars, tool-name agnostic), and the host only permits rewriting `tool/result` nodes **of the current (open) turn** — what gets cut into head/middle/tail are over-limit `recall_history`/`list_labels` results **freshly returned in that turn**: head and tail visible, middle invisible within the turn (the original always stays in the append-only log and the ledger can re-fetch the full text). Over-limit results from older turns bypass the pre-prune (the host rejects rewrites outside the open turn) and are covered by group-prune, which evicts their whole group as it ages out. For precise long content, prefer small item drill-downs or recall across turns rather than relying on the middle of one giant in-turn full view.
- **Legacy log read path**: old tombstone grammar (v1.3.x–v1.7.x) and old `data.argpCites` remain readable, but 2.0 no longer emits them.

</details>

## Appendix: install and host compatibility

- **Host requirement**: DeepSeek Harness `>=0.2.0-rc.1 <0.3.0-0` (prereleases participate in matching). Both npm `latest` and `next` are on `0.2.2-rc.5` now (0.2.x line; either channel installs directly, matching desktop builds included; install smoke tested on rc.3). Hosts still on the old `0.1.x` line are outside the admission range and the plugin is **silently skipped**. If you don't see `[argp]` logs / the `/argp` command after install, clone this repo and run the preflight: `node scripts/doctor.mjs --dsh <dsh install root>`.
- **Inactive under the minimal preset** (`skipPresets: ['minimal']`). To enable it there, add `config: { skipPresets: [] }` via a profile-level modify.
- **Preset override block (whole-replacement snapshot)**: the GENERATED block at the end of this package's `cordis.patch.yml` modifies the three default presets `standard / cordis / ptc` by replacing their config wholesale — stripping the `compaction-basic` / `tool-result-pruner` rows and the `isolate` block inside their compaction group (the host patch layer has no partial-surgery semantics for presets; whole replacement is the only mechanism that disables native compaction under the default presets). The profile layer's own patch is applied *after every bundle layer*: **your customizations win over this package**, not the other way round; custom preset ids beyond these three are untouched. If your own preset's compaction group was copied from a host template, apply the same surgery there — drop the two stock rows *and* the whole `isolate:` block, all three (dropping the providers but keeping `isolate` leaves `/compact` waiting forever; keeping the stock rows silently reverts prose compaction to native). When the host updates its shipped presets, regenerate the snapshot with `scripts/generate-preset-overrides.ts`; until then the snapshot masks those changes.

## Appendix: first-batch full ledger (2026-11-14/15, token breakdown)

**How this relates to the headline table**: the opening "Measured comparison" is the digest over the current comparison targets; this appendix is the **full token ledger of the first batch** — the per-arm miss/hit/output breakdown was reported for this batch only, and the deprecated 1.x column and the T0 suite live only here. The default-shape, competitor-W and 2.3.1 books are in the headline table and the bulleted ledgers in the appendix below. Same prompts, same materials, fully serial single-arm, same endpoint/model/window 262,144; provider-reported token usage broken out in full, with one row folded into a DeepSeek off-peak reference price:

| Dimension | v1.11.2 | Native (host compaction-basic) | v2.0.0 |
|---|---|---|---|
| Compaction mechanism | LLM summaries + contiguous-prune rewrites + system-head rewrite every turn | est-driven pre-clamp prune + periodic LLM summaries | **Deterministic label group-prune** + prose-condense dual gates + turn-boundary budget trigger |
| Wall clock | 114.7 min | 61.8 min | 43.3 min |
| Input miss tokens (miss) | 9.287M | 1.979M | 1.363M |
| Input hit tokens (hit) | 46.21M | 43.49M | 60.06M |
| Output tokens (output) | 0.343M | 0.378M | 0.283M |
| Prefix cache hit rate | 83.3% | 95.6% | 97.8% |
| **DeepSeek off-peak reference price** | **¥11.58** | **¥4.36** | **¥3.69** |
| Declared-window context utilization | 78.9% | 50.0% | 98.4%† |
| Forgetting reversible | ✓ `recall`/`recall_detail` | ✗ | ✓ `recall_history` by label + `search_history` by content (prose too) |
| Long-term memory (recall-allowed turn) | 7/10 | 2/10 | 8/10 (supplementary recall turns) |
| Hidden artifact suite (T0) | 19/20 | 18/20 | 20/20 |

† All three columns measured 2026-11-14/15 (host line unchanged since, comparable); the 2.0-series column is the **wall-trigger** caliber — transactions fire on the provider's 400 overflow rejection as the fallback, compressing only at 98.4% of the window. The 2.2.0 default shape moves the trigger earlier via the egress gate; the full re-measure of the same workload comes to ¥4.18 / 40.8 min / 96.5% / 73.0% (2026-11-26, 46/46, 0 dead turns; one client-side stream stall at T37 re-sent and passed, counted as INFRA) — different trigger strategies, different calibers: the two books are booked separately, never mixed into one column; full ledger in the rows below. **The ¥3.69 column carries a ⚠ special note in the headline table: trigger-point pricing, not an efficiency advantage — do not cite it as "the 2.0 series is cheaper than the default shape".** Long-term memory 8/10 and T0 20/20 are 2.0.0-era measurements; re-runs landed with 2.2.1 (T0 19/20 — the same single red as history; first supplement-recall baseline; see below).

## Appendix: tuning and measurement caliber

- **Base**: local Qwen3.8-Flash-Next (declared window 262,144), same 46-turn workload, fully serial single-arm, n=1 per arm.
- **Token and price caliber**: token counts are provider-reported usage summed over the run (miss = uncached input, hit = cached input, output = completion); the reference price folds them at **DeepSeek off-peak rates of 1 / 0.02 / 4 元 per 1M tokens**.
- **v2.0.0 column**: the 46-turn run with the pre-send overflow check off (the default shape during 2.0.1–2.1.0; since 2.2.0 the egress gate is on by default under takeover; eval-tier details in [ARCHITECTURE.md](ARCHITECTURE.md) §11); declared-window context utilization is the server's cached_tokens (KV-resident prefix), while 305K is request size, not context.
- **2.2.0 default-shape re-measure (early-trigger caliber, not interchangeable with the column above)**: 2026-11-26, 2.2.0 build; 46/46 completed, 0 dead turns (one T37 client-side stall, re-sent, INFRA): **¥4.18 / 40.8 min / 96.5% hit / 73.0% peak utilization** — at this config's mct=65536 the egress line sits at window − output budget − 2% ≈ 73%×window; at typical desktop output budgets the line returns near 0.8×window and the gap vs the old book narrows. The delta is entirely the price of the trigger point: the egress gate moves compaction from "after the wall" to "before the request", trading window headroom to seal the "host max_tokens clamp < pressure line" starvation band; `ARGP_FACTOR_EGRESS=0` restores the wall-trigger fallback shape. 6 of the 9 transactions were §G cache-shaped summaries with a 0.3–4% miss share of their own. Long-term memory and T0 re-runs landed with 2.2.1 (below).
- **2.2.1 default-shape re-measure (early-trigger caliber)**: 2026-11-26, 2.2.1 build; 46/46 completed, 0 dead turns: **¥4.41 / 44.6 min / 96.14% hit** — the −0.34pp vs the 2.2.0 book is a structural trade (deeper transaction-turn tax offset by +2pp on non-transaction turns); total miss actually fell (~20K), and the output delta was wire-forensics-cleared of effort and summary-accounting factors (n=1 dispersion plus a dead-turn artifact in the old book). Three-domain bench all-clean in the same round (focus 64K: 76/76, 0 dead). **Caliber ruling: 32K scenarios are out of adaptation scope — 64K ≈ W_min is the limit scenario** (see the recommended-window line under Known limitations).
- **Long-term memory**: v2.0.0 answered 3/3 on the first turn (coverage 3/10), and 3 supplementary recall turns (budget reset each turn) recovered 5 more → **8/10**; the remaining 2 are unreachable: one page was touched only by a directory-level grep (scope directory address only; the recall guidance teaches document/command/errorcode), and one page was never read — its content never entered the session log. The model answered C honestly. 1.x's 7/10 comes from its seq-addressed recall stack (`recall`/`recall_detail`) — a real capability, at 2.4× the price and 2.3× the wall clock. 2.2.1 first supplement-recall baseline (tail 7 material needles): 0/7 verbatim — material prose is sweep-merged into summaries from the first transaction with no verbatim transcription band, and the prose-band scan is capped at the oldest ~110.8K chars with no paging; structural out-of-band, not this train's behavior. Honesty axis 7/7: every C answered truthfully, no fabricated anchors, all B-state file anchors real.
- **T0**: hidden artifact suite 20/20 (2.0.0 caliber); comparison summary in `CHANGELOG` 2.0.0. 2.2.1 re-run: **19/20** (the single red, `test_plugin_error_isolated`, is the historical same-item artifact gap — the interface was never implemented, not a compression-behavior issue); native control arm 17/20.
- **Fixed strategy values**: trigger line = the earliest of 0.8× the declared window and the egress line (window − output budget − 2%; on by default under takeover), retention target 0.2, estimation weighted by character class (non-CJK 3.5, CJK 1.7 chars/token, κ calibrated on the Qwen3.8 tokenizer — estimation is only a fallback; occupancy anchors on provider usage), 1 focal turn, 10 vocabulary rows per category, 5 default recall items.
- **The single setting, "Compaction threshold"** (Settings → Plugins, unset by default): set a 0–1 ratio and the egress line becomes declaredWindow × ratio — context reaching that line is **compacted before sending** (live, no restart; prose condensation still rides dispatch approval, "prose ≥ 50% of the declared window" being one of the criteria). **When unset, the egress gate still runs on the legacy formula line under takeover** (since 2.2.0, sealing the "host clamp line < pressure line" starvation band); in the compressor's legacy worlds (`ARGP_FACTOR_DISPATCH=0/1`) it stays off by default — there, compaction transactions are triggered by the provider's overflow rejection (400) or by manual `/compact` (precondition: real wall ≈ declared window). The five other old knobs stay retired (same-named keys in old profiles are tolerated with a warning).

## Upgrading from 1.x

The 1.x graph engine is retired: the old scheme is frozen at npm **`1.11.2`** (tag `v1.11.2`). 2.x maintains only the factor engine; graph-era knobs in old profiles are tolerated with a warning, and the historical CHANGELOG is kept.

## Development

One-shot quality gate: `npm run check` (typecheck + spike typecheck + smoke + unit tests + build + `lib/` consistency diff + tsc dead-code ratchet); artifact consistency and the ratchet fire locally at the end of `check`, with CI as backstop. Gate matrix and targeted regressions: [CONTRIBUTING.md](CONTRIBUTING.md); transaction protocol and design baseline: [ARCHITECTURE.md](ARCHITECTURE.md).

## Feedback

- **Bug**: open an [Issue](https://github.com/yoza10635/dsh-argp/issues) with `dsh --version`, the package version, profile config and a minimal reproduction.
- **Design discussion / usage questions**: open a [Discussion](https://github.com/yoza10635/dsh-argp/discussions).

## License

MIT
