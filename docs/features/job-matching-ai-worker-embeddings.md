# Job matching embedding cutover

Implemented locally on 2026-12-19; deployment and live provider acceptance remain pending.

## Selected callers

| Caller | Destination | Retained application responsibility |
| --- | --- | --- |
| Career semantic matching learner vector | `AI_EMBEDDING_SERVICE` → `ai-api#EmbeddingService` | Authentication, `ai_job_matching`, ownership, readiness, revisions and vector publication |
| Bounded job-index repair | Same generic AI Worker adapter | Source hashes, compatible model and conditional publication |
| Job-index maintenance CLI | AI binding, or explicitly supplied protected AI Worker HTTP endpoint | Database input/publication contracts and vector validation |
| sp-dash background job processor | Existing local binding name `EMBEDDING_SERVICE`, retargeted to `ai-api#EmbeddingService` | Queue leases, capability validation, retries and database writes |

Both learner and job calls explicitly retain `RETRIEVAL_DOCUMENT`, the previous
task type. The model remains `google/gemini-embedding-2-preview`, 1536 dimensions.
No SQL migration, re-embedding, ranking, subscription or user-wallet policy change
is introduced. Generic calls remain platform-funded. The dashboard's deterministic
recommendation endpoint does not gain an embedding call.

The existing SkillPassport generic AI binding is already configured in production,
development and QA manifests and local Pages commands. sp-dash provider targets use
the currently declared AI Worker service name `ai-api`; environment-isolated service
names must be provisioned and aligned before an environment-specific deployment.
No standalone fallback occurs if AI Worker is missing or fails.

## QA integration boundary

No QA pull or merge was performed. Career changes are restricted to the embedding
import and call; QA subscription/router/UI/error handling is untouched. The shared
legacy embedding client and its binding remain for unrelated consumers. sp-dash
keeps the binding name and processor contract to limit configuration churn. A future
merge still requires checking these edits; conflict-free merging cannot be guaranteed.

## Verification and rollback

Focused offline checks cover the real adapter, ownership/cache regression cases,
model/dimension rejection before publication, CLI binding selection, all sp-dash
environment targets, and existing queue/capability failure behavior. No paid provider
call, indexing command or database mutation is part of these checks.

Local verification: 140 distinct SkillPassport matching/adapter tests, 16 Node
transport/Pages configuration checks and 18 sp-dash processor/configuration tests
passed. Pages Functions compilation passed. All six modified, previously tracked
SkillPassport files merged textually with the fetched QA versions in a temporary
three-way check (line endings normalized); no merge or pull was applied. This does
not certify future QA commits or semantic compatibility of a full branch merge.

Rollback restores the selected caller/CLI changes and sp-dash service targets as one
reviewed change. Existing vectors stay compatible; no automatic provider fallback or
database reset is needed. Deploy AI Worker before activating consumers, then verify
read-only capabilities and an authorized end-to-end request in that environment.
