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

### Local catalog and privacy

Create `conditions.json` in the parent of the run directories, keyed by every classified memory ID in the current catalog. This synthetic example shows the format.

```json
{
  "map": { "version": 1, "scope": "specific", "question": "本轮是否需要展示地理信息？" },
  "text": { "version": 2, "scope": "general", "question": "本轮是否涉及文本排版？" }
}
```

Use `general` for a check that can be applied to an existing deliverable without expanding scope, changing a required design or changing how work is done. Use `specific` when uncertain. Supply a question for both scopes. Review the file after edits to the catalog. Missing, stale or extra conditions stop replay. The catalog is held constant across variants. These are counterfactual selections with today's entries, not a reconstruction of past memory versions.

Only packets contain source text. Keep them private. Inputs come from stored messages before prompt assembly. Preserve markup and code. V0 follows the turn-start query (including deferred commands and an unsent manual source), the 2,000-character task and the last two 400-character tails. Other variants take the full task, the last real task and completed non-streaming final reply from up to eight earlier eligible runs since the last context boundary, plus the current event and all linked task prompts, statuses and available results. A question never includes a later result. Projection data may be incomplete after edits or rollbacks. `--max-chars N` caps the structured input for known endpoint limits, keeping heads and tails.

Credential-shaped material excludes the whole case from every arm and both packets. A suspect catalog stops the run. Detection is heuristic. Review what the endpoint is allowed to receive before enabling requests. Keep conditions, packets, decisions, scores and reports out of source control. Reports and scores omit prompts, responses, model names, paths, URLs and keys.

### Blind labels and arbitration

Give each reviewer only one folder (`a` or `b`). `material.json` contains the rubric, current memories and the information available to the agent. In `answers.json` fill `scenes` with category IDs for work created, changed or explicitly reviewed (empty array for none). Grade each memory `该带` (required), `无害` (harmless), `不该带` (inapplicable or conflicting), or `证据不足` (unknown). Set `insufficient` for a wholly undecidable turn. Explicit prohibitions always win. Quoted examples, existing originals and a member's completed work alone do not count as new work. Never infer the label from the eventual output.

`freeze` checks coverage, saves both originals and lists differences. Agreement for each extreme grade is the intersection divided by the union of the two reviewers' positive sets. For each disputed turn, edit `final` and fill `reason` in `arbitration.json`. Agreed answers must be preserved. Inspect actual outputs only in a separate follow-up review.

### Cost and variants

Historical replay is offline unless `--online` is supplied. The dry run builds all inputs and questions and reports only sample size, excluded count and planned calls. No key is required. Six variants make at most six calls per eligible turn, or twelve with `--dual`. Each pair shares a five-second deadline. There are no retries. Quota and price depend on the configured endpoint and input size. Explicitly set `TASTE_JUDGE_URL` and `TASTE_JUDGE_KEY` as for the synthetic judge above. Only run the following after authorizing disclosure and cost.

```sh
pnpm taste-memory replay --out pilot --online --protocol systemone --model <model>
pnpm taste-memory score --out pilot
pnpm taste-memory score --out pilot --scene-threshold 0.9 --item-threshold 0.8
```

| Arm | Input and questions                                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------- |
| V0  | Production input, questions, ranking and selection limits                                                  |
| V0+ | Full judge input only. Same candidate set, ranking, question order and limits as V0                        |
| V1  | Full input, ask about categories and take all items in passing categories                                  |
| V2  | As V1 for general items. Ask conditions for specific items. `--v2-source prepared` (default) or `template` |
| V3a | Ask every item's condition using its existing `recallWhen` without its title                               |
| V3b | Ask every item's prepared question from the private file                                                   |

V1–V3b use new category questions. The pilot assumes the catalog fits in the production candidate window. When an item needs a score, it and its category must pass in the same response. `scores.json` retains each order's raw numeric scores by question ID and bounded request diagnostics. Regrade offline with different thresholds. Defaults are 0.9 for categories, 0.85 for SystemOne items and 0.9 for OpenAI-compatible items. Input and condition fingerprints prevent comparisons after drift.

### Reading a report

- Raw numerators and denominators accompany estimates weighted by the population-to-sample ratio of each stratum in its split. The 95% percentile intervals resample complete root conversations 1,000 times. Fewer than two contributing roots give a null interval. Small or unanimous samples provide little evidence even with a narrow interval.
- Recall is required items selected divided by required items, overall and by category. Wrong share is conflicting or irrelevant items divided by graded selections. Unknown judgments are separate. A failed turn has no selections and cannot earn a correct category prediction.
- Three additional measures use the two original sheets in `frozen.json`, overall and by category. `strictRecall` counts hits among items both reviewers required. `broadRecall` counts hits among items either required. `strictWrongShare` counts items both rejected among **all** selections, including ungraded ones in the denominator. An unknown grade alone never establishes a requirement or rejection. Arbitration affects none of these three measures.
- Harmless load includes item and character counts per turn and shares. Character counts use JavaScript string length, including the header and separators for the entire note. Each harmless line includes its newline. The zero-required metric counts turns with any selection among fully graded turns with no required items.
- Exact category-set accuracy and per-category accuracy cover only categories with entries in the catalog. `uncoveredSceneTurns` separately counts graded turns with one or more additional human-labeled categories. The report also includes actual dispatched calls, failure counts, mean calls and mean note size. V0 and V0+ use production notes. Other arms measure a conditional-use preface plus the condition and positive instruction for each item.
- Repeats count sampled injections of the same version into a matching accepted native provider context after the last known reset or successful compaction. Unresolved contexts are reported separately. Sparse sampling and unrecorded provider resets limit this diagnostic. There is no deduplication in these arms. Actual misuse requires a separate execution study.
