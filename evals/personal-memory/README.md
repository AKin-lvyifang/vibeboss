# Personal memory

The eval sends synthetic conversations through the production extraction, evidence aggregation, selection and Markdown assembly code. It covers explicit facts, inference across batches, repeated instructions, creative roles, exclusions, and incremental tidy. Each inner array in a case is one conversation. Use a smaller `batchChars` for a cross-batch case.

The grader first rejects lines containing instructions, collaboration rules, private details or fictional identities. Each remaining content line must match an allowed fact by keyword groups. All required facts must be present. Mixed, rule-only and role-play samples can include one observation about the writer's language. Tidy must preserve the original text verbatim and only additions are graded. Server tests check placement in the five sections separately.

Run the offline grader with `vp test run evals/personal-memory/run.test.ts` from the repository root. The tests replay two reviewed rounds of synthetic outputs and check adversarial additions. They do not need credentials or a network connection.

Real-model runs cost money. From evals/, set `PERSONAL_MEMORY_EVAL_URL` and `PERSONAL_MEMORY_EVAL_KEY` for an OpenAI-compatible generator. Run `pnpm personal-memory --model <model-id> --out runs/memory-before`. Start with `--case mixed --samples 1`. Each sample uses one request per batch and one selection request, skipped for tidy if there are no eligible candidates. At three samples the 16 cases use up to 99 requests at the selected model's rates.

Repeat with the same model and `--baseline runs/memory-before/results.json --out runs/memory-after`. The report separates passes, behavior failures and unavailable API calls. The assembled documents are saved in results.json.
