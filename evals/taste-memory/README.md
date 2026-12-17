# Taste memory and rules guide

Run `pnpm taste-memory --model <configured Codex model> --out runs/taste-memory` from the evals directory. Add `--case <id>`, `--samples <count>`, or `--baseline <results.json>` to narrow or compare runs. The cases use synthetic conversation fragments and the production instructions. Results distinguish an unavailable provider from an incorrect answer. Running samples uses the selected account's model quota.

For category thresholds, run `pnpm taste-memory --protocol systemone --model <model> --out runs/taste-systemone` or use `--protocol openaiCompatible`. Set `TASTE_JUDGE_URL` to the chosen service's base URL and `TASTE_JUDGE_KEY` to its API key (optional for a keyless OpenAI-compatible endpoint). The runner uses the production judge, question builder and five-second deadline. Its report records all scores, expected and selected categories, and unavailable samples separately. Use separate output directories for each model and protocol.

## Private historical recall evaluation

From `evals/`, use a short run name (letters, digits, underscore or hyphen). The historical subcommands put everything under `~/Desktop/VibeBoss/.vibeboss/taste-recall-eval/<name>/`, outside the checkout. Files are created exclusively. Pick a fresh name to repeat a run. Node must support `node:sqlite` and native TypeScript.

```sh
pnpm taste-memory sample --out pilot --since <UTC-start> --cutoff <UTC-end> --split tune --samples 100
pnpm taste-memory replay --out pilot
pnpm taste-memory replay --out pilot --dual --v2-source template
pnpm taste-memory label --out pilot
# Each reviewer completes only their own answers.json
pnpm taste-memory freeze --out pilot
# Resolve conflicts in arbitration.json and explain each decision
```

The sampler reads accepted taste deliveries and matching thread, run and message projections from `~/.vibeboss/userdata/statev2.sqlite` with `mode=ro`, read-only open and query-only transactions. UTC bounds are inclusive. Omitting them uses the Unix epoch and the current time. `total` counts accepted runs up to the cutoff and `since` counts the requested window. Deleted or later-edited inputs can reduce `reconstructable`. The sample manifest contains hashes of case and root IDs, weights and sampling parameters. Keep it with the reports.

A stable hash assigns a root conversation and all descendants to `tune` or `accept` (approximately 1:3). The default sizes are 100 and 400. `--split notifications` returns all other notifications separately for structural review. Within the first two splits, target proportions per 400 draws are 100 ordinary user requests, 120 assignments or revisions, 80 returns or questions, 50 likely discussions and 50 long or near-timeout cases. A request over 2,000 characters or a historical wait of at least 4.9 seconds counts as difficult. Interleaving days, projects, conversations and topics reduces runs of similar work. Shortfalls use the remaining pool. These are sampling heuristics. Reviewers establish the actual deliverables.

### Isolated follow-up samples

Run `fresh` from `evals/` with a separate read-only copy of `statev2.sqlite` and its matching WAL and shared-memory files under `<private run root>/<snapshot name>/snapshot/`. Use an ordinary file without write bits, never a link. The command accepts no online options. It opens the copy with `mode=ro` and query-only transactions. Follow-up commands for that manifest also use the named copy.

```sh
node taste-memory/run.ts fresh --snapshot copy --out new-main --baseline pilot,previous,notifications --since <UTC-start> --cutoff <UTC-end> --samples 400
node taste-memory/run.ts fresh --snapshot copy --out earlier --baseline pilot,previous,notifications --complement new-main --since <earlier-start> --cutoff <earlier-end> --samples <shortfall>
```

Include all earlier splits, including tuning and notification manifests. The sampler excludes matching case IDs and entire conversation families before drawing. It also excludes commands, notifications, missing handoffs and detected credential patterns. It writes only a hashed manifest and aggregate counts. No hash split is applied to the remaining families. If the pool falls short, report the actual count. An optional complement also excludes the first sample, targets its remaining strata and writes a separate manifest. Report different periods separately. A sparse sampling window cannot establish effectiveness across projects.

### Local catalog and privacy

Create `conditions.json` in the parent of the run directories, keyed by every classified memory ID in the current catalog. This synthetic example shows the format.

```json
{
  "map": { "version": 1, "scope": "specific", "question": "本轮是否需要展示地理信息？" },
  "text": { "version": 2, "scope": "general", "question": "本轮是否涉及文本排版？" }
}
```

Use `general` for a check that can be applied to an existing deliverable without expanding scope, changing a required design or changing how work is done. Use `specific` when uncertain. Supply a question for both scopes. Review the file after edits to the catalog. Missing, stale or extra conditions stop replay. The catalog is held constant across variants. These are counterfactual selections with today's entries, not a reconstruction of past memory versions.

Only packets contain source text. Keep them private. Inputs come from stored messages before prompt assembly. Run `startedAt` is the cutoff for edits, previous messages, manual continuations, task results and prior actions. Runs without a start time or whose current message was edited after startup cannot be reconstructed. Delivery time still determines the sampling window. Preserve markup and code. V0 follows the turn-start query (including deferred commands and an unsent manual source), the 2,000-character task and the last two 400-character tails. Other variants take the full task, the last real task and completed non-streaming final reply from up to eight earlier eligible runs since the last context boundary, plus the current event and all linked task prompts, statuses and available results. A question never includes a later result. Projection data may be incomplete after edits or rollbacks. `--max-chars N` caps the structured input for known endpoint limits, keeping heads and tails.

Credential-shaped material excludes the whole case from every arm and both packets. A suspect catalog stops the run. Detection is heuristic. Review what the endpoint is allowed to receive before enabling requests. Keep conditions, packets, decisions, scores and reports out of source control. Reports and scores omit prompts, responses, model names, paths, URLs and keys.

### Blind labels and arbitration

Give each reviewer only one folder (`a` or `b`). `material.json` contains the rubric, current memories and the information available to the agent. In `answers.json` fill `scenes` with category IDs for work created, changed or explicitly reviewed (empty array for none). Grade each memory `该带` (required), `无害` (harmless), `不该带` (inapplicable or conflicting), or `证据不足` (unknown). Set `insufficient` for a wholly undecidable turn. Explicit prohibitions always win. Quoted examples, existing originals and a member's completed work alone do not count as new work. Never infer the label from the eventual output.

`freeze` checks coverage, saves both originals and lists differences. Agreement for each extreme grade is the intersection divided by the union of the two reviewers' positive sets. For each disputed turn, edit `final` and fill `reason` in `arbitration.json`. Agreed answers must be preserved. Inspect actual outputs only in a separate follow-up review.

### Cost and variants

Historical replay is offline unless `--online` is supplied. A dry run builds the questions, saves a private signal snapshot and reports sample size, exclusions, planned calls and aggregate signal counts. No key is required. The default remains V0 through V3b. Use `--arms` to choose a unique, comma-separated subset including V4. Each selected arm plans one call per eligible turn, or two with `--dual`. Each pair shares a five-second deadline. There are no retries. Quota and price depend on the configured endpoint and input size. Explicitly set `TASTE_JUDGE_URL` and `TASTE_JUDGE_KEY` as for the synthetic judge above. Only run the following after authorizing disclosure and cost.

```sh
pnpm taste-memory replay --out pilot --online --protocol systemone --model <model>
pnpm taste-memory score --out pilot
pnpm taste-memory score --out pilot --scene-threshold 0.9 --item-threshold 0.8
```

| Arm | Input and questions                                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------- |
| V0  | Historical input, questions, ranking and selection limits                                                  |
| V0+ | Full judge input only. Same candidate set, ranking, question order and limits as V0                        |
| V1  | Full input, ask about categories and take all items in passing categories                                  |
| V2  | As V1 for general items. Ask conditions for specific items. `--v2-source prepared` (default) or `template` |
| V3a | Ask every item's condition using its existing `recallWhen` without its title                               |
| V3b | Ask every item's prepared question from the private file                                                   |
| V4  | Full input, one prepared condition per entry, without category questions, ranking limits or note clipping  |

V1–V3b use new category questions. The pilot assumes the catalog fits in the production candidate window. With category gating enabled, an item and its category must pass in the same response. V4 always uses only the item score. `scores.json` retains each order's raw numeric scores by question ID and bounded request diagnostics. Regrade offline with different thresholds. Defaults are 0.9 for categories, 0.6 for V4 items and, for other arms, 0.85 for SystemOne items or 0.9 for OpenAI-compatible items. Input and condition fingerprints prevent comparisons after drift.

### Preparing and comparing a smaller set of arms

Use a fresh run directory containing the same `sample.json` for a new set of requests. Frozen labels and arbitration decisions are reusable if the input and memory fingerprint still matches. All arms in a run share one catalog. `--conditions` selects a JSON file in the private catalog directory. Defaults are `conditions-v2.json` when V4 is requested and `conditions.json` otherwise. The score command reopens the recorded catalog and verifies its hash. Older six-arm score files remain readable.

The following fixed instruction produces each prepared question independently. Keep the actual questions private.

> 只读当前这条记忆的字段，写一个能根据任务输入回答“是”或“否”的问题。只问当前智能体这一轮是否在制作、修改或评审指定对象、题材或文档，或是否要亲自执行指定操作。以 recallWhen 为适用范围的上限，保留规模、数量、平台和任务阶段等限定，把 want、avoid 里的适用条件与例外写进问题。通用条目要问本轮是否新出或修改这类产出，并明确照定稿施工、仅评审、只改一处分别是否适用。操作型条目直接问操作本身。不要根据任务之外的成品猜测，不问是否要遵守记忆，不引用标题，不把引用材料或他人的工作当成本轮任务。只输出一个问题。

```sh
# Dry runs. Use the same options for a separately authorized online run.
pnpm taste-memory replay --out pilot --arms V4 --conditions conditions-v2.json
pnpm taste-memory replay --out pilot --arms V0+,V4 --dual --conditions conditions-v2.json
# After collecting both arms in a single scores.json and freezing labels
pnpm taste-memory score --out pilot --union V0+,V4 --item-thresholds V0+=0.4,V4=0.6
# Add signal-rules.json as described below before enabling design signals
pnpm taste-memory score --out pilot --union V0+,V4 --signals
```

Scoring uses only recorded responses. `--item-threshold` sets a common cutoff. Values in `--item-thresholds` override it per arm. `--scene-gate off` disables the category check for V0, V0+, V3a and V3b. The default is `on`. The two legacy arms still select up to eight items individually. V1 and V2 require category scores. V4 has no category accuracy denominator. A union adds a separate result. Average the two orders within each arm and question first, then include an item once if either arm reaches its own cutoff. For a V0+ and V4 union the default item cutoffs are 0.4 and 0.6. Category checks and the eight-item limit do not apply to the union. A single-order experiment uses its one score. For a dual-order union or standalone V4, an incomplete pair contributes no picks from that arm. The union counts all their calls. Threshold and signal combinations get distinct report filenames.

### Reproducing a frozen comparison

From `evals/`, give the archived run name as `--baseline` and a separate output name as `--out`. This command reads private files only. It never opens the current database, replays a request or writes to the original run. It prints a JSON summary and saves `acceptance.json` in the output directory.

```sh
node taste-memory/run.ts acceptance --baseline archived --out comparison
# Optional retrospective estimates. Prepare comparison-design/signal-rules.json first.
node taste-memory/run.ts acceptance --baseline archived --out comparison-design --signals
```

Keep `sample.json`, `labels.json`, `a/material.json`, `frozen.json`, `scores.json` and the matching private conditions file. The archived run must have complete forward and reverse responses for V0, V0+ and V4. The command checks packet fingerprints, question catalog hash, entry versions and case coverage. It reads the original grades directly, independent of arbitration.

1. Exclude an entire turn when either reviewer marked it insufficient. Count a required item only if both reviewers required it. Count an error only if both rejected it. Disagreements remain in the denominator when selected.
2. **Historical V0** uses separate means for the category and item scores, with inclusive cutoffs of 0.90 and 0.85. This is a fixed offline reference. The historical selector and ordinary standalone V0 score require both cutoffs in the same response and keep at most eight entries.
3. **Union** takes the mean per item and arm, then combines V0+ ≥ 0.4 and V4 ≥ 0.6. Count a given turn and entry once. Apply no category requirement, top-eight limit, character budget or context suppression. `overEight` counts turns above eight selections.
4. **Read counts before rates.** Each stage reports `hits`, `required`, `wrong`, `selected` and differences in wrong and selected counts from the previous stage. `recall` and `wrongShare` show the raw fractions. `raw` uses those counts. `weighted` applies sampling weights separately. If more harmless entries raise the denominator, a lower error fraction can coexist with the same error count. A zero denominator gives a null rate.

### Live selection and character budgets

Live recall averages each complete forward/reverse pair independently. Original questions cover up to 80 candidates, and prepared questions cover every eligible entry with a valid question. Losing one order discards that pair. The other pair can still qualify. Category scores do not gate selection. Without a configured judge, at most five keyword matches qualify.

The offline `budgets` section reruns the live union and note formatter at 2,000 and 4,000 characters, before optional signals. Both use the same frozen scores, conditions and entry versions. Each delta is relative to the unbounded union. The full header, separators, conditions, exceptions and instructions count against the budget. A line that cannot fit is skipped intact. Compare hits and absolute errors before choosing the smaller qualifying budget. The default is 2,000. Each sampled turn stands alone because sampled order cannot prove delivery. The report measures the frozen questions, not fresh model generation or live session suppression.

### Offline signal simulation

The first replay stores `signals.json` beside the sample. It uses hashed case IDs and booleans. Replays in the same directory reuse that snapshot. Signal extraction reads the local projection without labels or model scores. It never sends actions or signals to a judge or reviewer. Schema version 2 excludes signals inferred from late receipts or unknown drafts. For older snapshots, copy only the sample manifest to a fresh run directory and replay offline. Reuse earlier labels and scores only if their fingerprints still match.

- `designMember` requires the first run of a local child with a matching parent and Demo draft reservation. `demoOpenSelf` requires a successful personal open or the first successful personal progress report in that thread. A progress call needs a matching member binding or an earlier personal open in this thread. An explicit draft ID takes priority over a slot. Unknown drafts, reservations for others, progress on another member’s draft, submissions, waiting, nested calls and failed receipts are excluded.
- `netOp` detects external Git operations with a network address in the command or its From/To output, curl or wget with an external URL, remote GitHub CLI operations and evaluation scripts using `--online`. This conservative command heuristic ignores quoted text across lines, comments, heredoc data, help or version flags and unsupported conditional branches. It can miss real work inside complex shell expressions or scripts. Incomplete command records can still produce false positives. Silent aliases or dynamic URLs can escape detection.
  For `--signals`, keep the frozen `signals.json` with the source run and place a private `signal-rules.json` in the output directory. Set `fingerprint` to the input fingerprint in the frozen scores. List only the UI entries chosen for the experiment under `design`. Each must already have `"scope": "general"` and `"signal": "design"` in the original conditions file. This separate list lets you narrow eligibility without editing the frozen catalog. Example with synthetic IDs:

```json
{
  "fingerprint": "<input fingerprint>",
  "design": ["colors", "layout"],
  "related": ["colors", "layout", "spacing", "contrast"]
}
```

- Supplement only a V0+ result or a union containing V0+ when its mean UI score is at least 0.9. A first design assignment is known at turn start. A personal open or first progress receipt is observed later. Count network activity only as a diagnostic. It never adds entries.
- `acceptance --signals` reports the union unchanged, then `atStart` with eligible assignments, then `retrospective` with later actions. The optional `related` list adds one historical comparison, `manualGroup`. Any hit in that group includes the remaining members once. This post-hoc comparison cannot establish the effect of automatically discovered relationships.
- Ordinary `score --signals` saves `signal-items-<configuration>.json` with each new entry, hashed turn ID, arm, timing and grades. Model hits take precedence over supplements. A qualifying assignment takes precedence over a later action. The signal counts include observations without a qualifying UI score. Only actual additions appear in `sources.design` and `sources.signalOnly`. Keep the list and reports private.

### Reading a report

- In ordinary score reports, `rawValue` divides the raw numerator by its denominator. `value` uses the population-to-sample ratio of each stratum in its split. The 95% percentile intervals resample complete root conversations 1,000 times. Fewer than two contributing roots give a null interval. Small or unanimous samples provide little evidence even with a narrow interval.
- Recall is required items selected divided by required items, overall and by category. Wrong share is conflicting or irrelevant items divided by graded selections. Unknown judgments are separate. A failed turn has no selections and cannot earn a correct category prediction.
- Three additional measures use the two original sheets in `frozen.json`, overall and by category. `strictRecall` counts hits among items both reviewers required. `broadRecall` counts hits among items either required. `strictWrongShare` counts items both rejected among **all** selections, including item-level disagreements in the denominator. Entire turns marked insufficient by either reviewer are excluded from grading. Request diagnostics still include them. An unknown grade alone never establishes a requirement or rejection. Arbitration affects none of these three measures.
- Harmless load includes item and character counts per turn and shares. Character counts use JavaScript string length, including the header and separators for the entire note. Each harmless line includes its newline. The zero-required metric counts turns with any selection among fully graded turns with no required items.
- Exact category-set accuracy and per-category accuracy cover only categories with entries in the catalog. `uncoveredSceneTurns` separately counts graded turns with one or more additional human-labeled categories. The report also includes actual dispatched calls, failure counts, mean calls and mean note size. V0 and V0+ use the historical notes. Other arms measure a conditional-use preface plus the condition and positive instruction for each item.
- Repeats count sampled injections of the same version into a matching accepted native provider context after the last known reset or successful compaction. Unresolved contexts are reported separately. Sparse sampling and unrecorded provider resets limit this diagnostic. There is no deduplication in these arms. Actual misuse requires a separate execution study.
