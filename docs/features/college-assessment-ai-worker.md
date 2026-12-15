# College assessment AI Worker migration

Implemented in local source on 14 December 2026. College aptitude/knowledge questions, profile synthesis, compatibility report analysis, career-cluster narratives and program career-path generation now use signed generic AI Worker response actions. The hosted GLM model is selected centrally in the Worker.

Assessment billing remains platform-funded. This migration does not start deducting from the shared user wallet. Prompts, scoring, canonical questions/private keys, RAG retrieval, access checks and result writes stay in SkillPassport. College RAG embeddings now use `AI_EMBEDDING_SERVICE` (`ai-api#EmbeddingService`); school and other embedding consumers retain their existing routes.

## Changed files

| File | Purpose |
| --- | --- |
| [Shared assessment adapter](../../functions/api/ai/platform/assessment.ts) | Signed grade-specific scope, authenticated actor, bounded generation, stable content/resource identity and no local fallback |
| [Question endpoint](../../functions/api/question-generation/[[path]].ts) | Pass server-authenticated actor after existing stream and attempt checks |
| [Aptitude](../../functions/api/question-generation/handlers/career-aptitude.ts) and [knowledge](../../functions/api/question-generation/handlers/career-knowledge.ts) | Switch college model calls; preserve canonical persistence and school behavior |
| [Aptitude delivery](../../functions/api/question-generation/handlers/streaming.ts) | Carry the same authorized actor through college SSE delivery |
| [College analyzer](../../functions/api/assessment/services/analyzers/analysis-college.ts) | Pass authenticated actor/attempt scope to synthesis and clusters |
| [Synthesis](../../functions/api/assessment/services/generators/synthesis-college.ts) | Execute existing platform-owned prompt through the Worker |
| [Clusters](../../functions/api/assessment/services/core/career-cluster-generator.ts) | Move college narrative inference; retain retrieval, candidate reconciliation and deterministic scoring |
| [Compatibility analysis](../../functions/api/analyze-assessment/handlers/analyze.ts) | Move college report inference and retain the existing 32,000-token allowance and validation |
| [Program paths](../../functions/api/analyze-assessment/handlers/program-career-paths.ts) and [endpoint](../../functions/api/analyze-assessment/[[path]].ts) | Use the signed track action with the authenticated user |
| [Adapter tests](../../functions/api/ai/platform/__tests__/college-assessment.test.ts) | Signed scope, identity isolation, missing configuration, pending/failure behavior and synthesis |
| [Flow tests](../../functions/api/ai/platform/__tests__/college-flows.test.ts) | Actual aptitude/knowledge generation adapters, canonical reuse, school preservation, track scoring and program paths |
| [Generic embedding adapter](../../functions/api/ai/lib/embeddingBinding.ts) and [tests](../../functions/api/ai/lib/__tests__/embeddingBinding.test.ts) | Platform-funded text embedding RPC, vector/model checks and no legacy fallback |
| [Dev configuration](../../wrangler.dev.toml) and [QA configuration](../../wrangler.qa.toml) | Add the missing `AI_SERVICE` binding to the same `ai-api` target already used by Facilitator embeddings |

Worker policy, portable contract, runtime evidence, rollout order and remaining acceptance gates are documented in [the Worker migration record](../../../ai-worker/docs/college-assessment-migration.md).

## Validation

37 focused platform tests passed, including existing ownership, answer-key privacy and grading checks. The Worker passed 262 unit tests, 22 offline Durable Object runtime tests and TypeScript checking. The portable protocol built and passed 8 contract tests. Pages Functions compilation passed.

No paid model calls, database changes or deployments were performed. Full signed-in submission/regeneration, QA model-output quality and latency remain to be verified. Existing report upserts do not become a new asynchronous application workflow through this change.

Follow-up verification found and corrected missing Dev/QA `AI_SERVICE` bindings. The service target follows the existing Facilitator embedding configuration; remote existence, environment isolation and matching assertion secrets must be checked before release. Fresh test/build reruns were blocked before execution by an approval-review authentication failure (revoked session refresh token). The passing counts above refer to the prior implementation run, before this configuration correction.

## College embedding cutover — 15 December 2026

The college branch in `retrieveByEmbedding` now calls the generic AI Worker binding. The model remains Gemini Embedding 2 Preview with 1536 dimensions and `RETRIEVAL_QUERY`. Existing 10,000-character input truncation is preserved. No reindexing or database migration is required. Hybrid search, candidate reconciliation and deterministic scoring remain in SkillPassport; no user-wallet debit was introduced. Missing/failed AI Worker binding never falls back to the old embedding service.

The [Pages configurations](../../wrangler.toml), [Dev configuration](../../wrangler.dev.toml), [QA configuration](../../wrangler.qa.toml), [environment type](../../functions/lib/types.ts) and [local startup scripts](../../package.json) include `AI_EMBEDDING_SERVICE`. These use the same `ai-api` target as the pre-existing Facilitator embedding binding; environment isolation remains a deployment prerequisite.

Passed 19 focused tests, 9 configuration checks and Pages Functions compilation. Compilation exposed an existing `ssexport` typo in [course-index.ts](../../functions/api/ai-tutor/utils/course-index.ts), corrected to `export`. No live embedding calls, data changes or deployment were performed.
