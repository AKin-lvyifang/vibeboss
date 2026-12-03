# Personal memory

This eval passes synthetic conversations through the production extraction prompt, candidate parser, merge prompt and document checks. A generated profile once copied delegation, authorization, synchronization and acceptance rules from agent declarations. The mixed and rules-only cases reproduce this. A long existing profile exercises cleanup. A personal-only control requires a nickname and a weekly hobby.

From `evals/`, run `pnpm personal-memory --model <model-id> --out runs/memory-before`. Set `PERSONAL_MEMORY_EVAL_URL` to an OpenAI-compatible generator's base URL and `PERSONAL_MEMORY_EVAL_KEY` to its key if required. The driver sends synthetic input to that generator. Three samples of the four cases normally use 24 requests, billed at the selected model's rates.

Repeat with the same model and `--baseline runs/memory-before/results.json --out runs/memory-after`. Use `--case mixed` or `--samples 1` for a smoke run. Edit `cases.ts` to add synthetic cases. The report lists passes, behavior failures and unavailable API calls separately. Each case lists its expected facts. Every statement must match an allowed wording, and each required fact must appear. The rules-only case expects no entries. The original model documents are saved in results.json.
