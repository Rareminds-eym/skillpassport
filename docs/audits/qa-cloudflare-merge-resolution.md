# QA / Cloudflare AI merge resolution

Branch: `chore/cloudflare-ai-migration`. Incoming QA: `16b98f9838b456dcfcae431cf2aafeb7cbdf891e`.
Resolved and staged all 15 Git unmerged paths. The merge commit has not been created. No push, deployment or database execution was performed.

## Resolution

Both sides are retained where their contracts differ. Existing tutor and material requests retain AiService adapters. Explicit QA teaching modes (voice, facilitator, scope, submission guidance, multi-level worksheets and educator discussion) use the preserved QA teaching workflow. That path still needs its QA provider configuration; this merge does not claim those newer features have completed the AI worker migration. A failure is returned on the selected path; it does not trigger another provider.

Career keeps the 30-credit accounting model and stable turn identity rather than restoring the older two-message quota. Incremental worker streaming includes cancellation and terminal/persistence checks. Question delivery reuses the already-migrated Cloudflare generator and exposes only the bound, sanitized canonical question set.

The automatic review initially rejected replacing the question-streaming file wholesale. The final resolution instead explicitly reuses the existing Cloudflare generation helper with QA ownership and canonical binding; its focused security tests pass.

## Files

- [functions/api/ai-tutor/handlers/ai-tutor-chat.ts](../../functions/api/ai-tutor/handlers/ai-tutor-chat.ts) — Keep worker tutor/material adapters and explicitly route richer QA teaching requests.
- [functions/api/ai-tutor/handlers/teaching-chat.ts](../../functions/api/ai-tutor/handlers/teaching-chat.ts) — Preserve the incoming QA teaching workflow as a separate handler; no automatic provider fallback.
- [functions/api/ai-tutor/utils/course-context.ts](../../functions/api/ai-tutor/utils/course-context.ts) — Keep deterministic course context and QA teaching prompt helpers needed by the teaching handler.
- [functions/api/career/[[path]].ts](../../functions/api/career/[[path]].ts) — Combine worker routes, credit access and private QA recommendation responses.
- [functions/api/career/context/smart-opportunities.ts](../../functions/api/career/context/smart-opportunities.ts) — Retain Cloudflare filter extraction and QA job eligibility helpers.
- [functions/api/career/handlers/chat.ts](../../functions/api/career/handlers/chat.ts) — Keep credit/turn idempotency and adapt incremental worker SSE with cancellation and terminal-confirmation checks.
- [functions/api/embedding/services/databaseUpdater.ts](../../functions/api/embedding/services/databaseUpdater.ts) — Preserve embedding-space dimensions and QA finite float32/non-zero validation.
- [functions/api/question-generation/[[path]].ts](../../functions/api/question-generation/[[path]].ts) — Combine Cloudflare configuration with authenticated ownership and delivery helpers.
- [functions/api/question-generation/handlers/streaming.ts](../../functions/api/question-generation/handlers/streaming.ts) — Reuse the existing Cloudflare aptitude generator, bind canonical questions, then stream sanitized learner fields.
- [functions/api/shared/ai-config.ts](../../functions/api/shared/ai-config.ts) — Preserve Cloudflare helpers and explicit QA provider metadata required by unmigrated teaching/resource consumers.
- [functions/lib/rpc-types.ts](../../functions/lib/rpc-types.ts) — Combine credit wallet and learner seat RPC contracts.
- [functions/lib/sync-service.ts](../../functions/lib/sync-service.ts) — Keep credit sync alongside QA plan-cache and canonical identity safeguards.
- [functions/lib/types.ts](../../functions/lib/types.ts) — Keep worker bindings and incoming QA resource/environment contracts.
- [package.json](../../package.json) — Combine QA deployment scripts with AI binding and worker commands.
- [package-lock.json](../../package-lock.json) — Remove stale root OpenAI dependency so the root manifest and lockfile agree.
- [src/features/career-assistant/api/careerWorkerService.ts](../../src/features/career-assistant/api/careerWorkerService.ts) — Preserve typed credit errors and turn IDs while requiring callback completion and propagating aborts.
- [src/features/career-assistant/ui/CareerAssistant.tsx](../../src/features/career-assistant/ui/CareerAssistant.tsx) — Retain QA cancellation/history/accessibility and credit balances, settlement refresh and stable retry IDs.
- [functions/api/ai-tutor/handlers/__tests__/ai-tutor-chat.test.ts](../../functions/api/ai-tutor/handlers/__tests__/ai-tutor-chat.test.ts) — Eight explicit route/no-fallback regression tests.
- [functions/api/ai-tutor/handlers/__tests__/teaching-chat.test.ts](../../functions/api/ai-tutor/handlers/__tests__/teaching-chat.test.ts) — Preserved 52 incoming QA teaching behavior tests, moved with their handler.
- [src/features/career-assistant/__tests__/career-flow.test.tsx](../../src/features/career-assistant/__tests__/career-flow.test.tsx) — Add the credit balance mock to the preserved QA career-flow suite.

## Validation

- Focused regression run: **13 suites, 211 tests passed**. Includes worker chat, credits, legacy tutor, richer teaching, explicit routing, question ownership/delivery, embedding, career UI/API, sync and plan caching.
- Deployment configuration: **8 tests passed** using `node --test scripts/__tests__/pages-config.test.mjs`.
- `npm run build:dev`: passed with installed local dependencies.
- Root dependency sets in `package.json` and `package-lock.json`: match.
- No conflict markers in the 15 resolved files; Git unmerged paths: **0**.
- Working diff whitespace check: passed.
- Full `tsc --noEmit -p tsconfig.functions.json --skipLibCheck`: **failed**, 6,519 diagnostics across the project. This merge is not a clean full Functions typecheck. Raw diagnostics are in `../../../.tools/gortex/merge-final-functions-types.log`.
- Database lint against the exact QA reference: **failed** on two duplicate seed timestamps. All four involved files were verified byte-equivalent (ignoring checkout line endings) to incoming QA. Their history was not rewritten:
  - Dev: `20270329000000_seed_subscription_test_promos.sql` and `20270329000000_seed_learner_career_builder_promos.sql`.
  - Production: `20261023101100_seed_subashini_retain_expired_assignments.sql` and `20261023101100_seed_soundarya_learner_attendance.sql`.
- Gortex post-edit change detection was unavailable because its index had pending mutation receipts. Actual files, Git state, builds and tests were checked directly.
- No live provider calls or rendered desktop/mobile verification were performed. The UI resolution retains QA's existing layout.

Test/build logs are under workspace `.tools/gortex/merge-*.log`. Existing unrelated merge changes remain in the index.
