# Taste memory and rules guide

Run `pnpm taste-memory --model <configured Codex model> --out runs/taste-memory` from the evals directory. Add `--case <id>`, `--samples <count>`, or `--baseline <results.json>` to narrow or compare runs. The cases use synthetic conversation fragments and the production instructions. Results distinguish an unavailable provider from an incorrect answer. Running samples uses the selected account's model quota.

For category thresholds, run `pnpm taste-memory --protocol systemone --model <model> --out runs/taste-systemone` or use `--protocol openaiCompatible`. Set `TASTE_JUDGE_URL` to the chosen service's base URL and `TASTE_JUDGE_KEY` to its API key (optional for a keyless OpenAI-compatible endpoint). The runner uses the production judge, question builder and five-second deadline. Its report records all scores, expected and selected categories, and unavailable samples separately. Use separate output directories for each model and protocol.
