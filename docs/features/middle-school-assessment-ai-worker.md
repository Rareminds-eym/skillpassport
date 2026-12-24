# Grades 6–8 assessment migration

Updated 16 December 2026. Local implementation; not a deployment or full report-quality acceptance record.

## Plan and implemented boundary

1. Register `assessment.middle.report` under the independent signed `assessment.middle` scope. Use the shared hosted GLM configuration, response mode, 8,000 output tokens, 128,000 execution token budget, 120-second model deadline and ten admitted requests/minute per actor/action.
2. Route the platform-owned report prompt through the shared signed assessment adapter. Pass the authenticated actor and owned attempt ID. Keep existing college input/operation identities compatible.
3. Keep question-bank selection, score formulas, Growth Map construction, adaptive-result linking, prompt composition, domain-output validation and persistence in SkillPassport. No RAG embedding or database migration is needed.
4. Preserve platform-funded usage and durable tracing; no shared/dedicated user-credit debit. Missing configuration, failed inference or invalid final output preserves measured scores but returns a retryable incomplete-report failure.
5. Permit one correction only after a received result fails JSON/domain validation. Send the previous answer and corrective feedback with the second request. This is a distinct, input-bound execution. Unknown dispatch or an inference error does not trigger a second generation or direct-provider fallback.
6. Verify platform behavior and Worker policies, Durable Object execution/replay, then compile Pages Functions. Live quality/browser acceptance stays separate.

## Preserved behavior and limitations

The public submission/analysis endpoints and report schema remain unchanged. The eight capability areas, response scales, five-point/percentage scoring, deterministic strengths/gaps and adaptive thinking-style values are not moved into the model. RIASEC is still not computed in this flow.

The generator still returns `null` as its failure signal. The analyzer now returns HTTP 503 when generation or report storage fails, rather than acknowledging an empty report. Saved answers and deterministic scores remain intact. Old score-only middle-school result rows are returned as `hasResult: false` with `analysisRequired: true`, so the UI does not open empty stages. An explicit Try Again invokes the owned analysis endpoint and reloads the report after success. GET never starts inference; confirmed failed executions recover through the shared adapter's signed status check and deterministic replacement identity. Other school grade routes are unchanged.

This does not redesign transactional persistence, learner/profile lookups or automatic provider failover. Upstream outages can still prevent generation; a clear retryable failure is reported rather than fabricated content.

## Files

| File | Purpose |
| --- | --- |
| [Shared adapter](../../functions/api/ai/platform/assessment.ts) | Grade-scoped signed execution and bounded correction context; replaces the college-named adapter while preserving its call contract |
| [Middle-school analyzer](../../functions/api/assessment/services/analyzers/analysis-middle-school.ts) | Supply authenticated actor/attempt; add missing context type import |
| [Report generator](../../functions/api/assessment/services/core/report-generator.ts) | Remove direct provider configuration/calls and send corrective retry messages |
| [Report tests](../../functions/api/ai/platform/__tests__/middle-assessment.test.ts) | Valid report, JSON/domain repair, two-attempt cap, lost acknowledgement and missing configuration |
| [Ownership regression](../../functions/__tests__/assessment-analysis-provenance.test.ts) | Explicit middle/college/school owned-attempt grading checks |
| [Worker limits](../../../ai-worker/src/config/policy.ts) and [registration](../../../ai-worker/src/core/configuration.ts) | Hosted model, separate scope, bounded platform-funded action |
| [Worker policy tests](../../../ai-worker/tests/configuration.test.ts) and [runtime tests](../../../ai-worker/tests/runtime/college-assessment.test.ts) | Funding/model policy, real local storage/replay and denied Career-only scope |

College callers/tests update imports to the shared adapter; their single-message identity, prompts and execution behavior remain unchanged. No new service binding or secret is required: use the existing `AI_SERVICE`, matching `AI_SERVICE_SECRET`, Workers AI and Gateway configuration. Deploy Worker registration before the platform caller through controlled CI. Rollback the paired action/caller change while retaining execution evidence; do not switch providers after an uncertain dispatch.

## Verification

Worker unit suite: 262 passed. Worker TypeScript check and Pages Functions compilation passed. Across the focused platform checks, 36 tests passed, including report generation/repair, college regressions, existing provider seams and owned-attempt grading. The offline Durable Object suite passed 23 tests with the middle-school action included; its four assessment runtime cases were rerun after adding the Career-only scope denial assertion and passed.

No paid inference, balance changes, database writes, push or deployment were performed for this migration. Full signed-in Grades 6–8 submission, saved-report rendering, live GLM report quality and QA rollout remain unverified.


## 16 December recovery verification

- Local attempt `ff569bcd-e435-433b-817c-22aaf5eb7083` was marked completed with 56 saved answers and deterministic scores, but no AI report or stage guidance. No assessment records were changed during diagnosis.
- The failed Worker execution recorded three fast transport errors without provider tokens or Gateway evidence. Exact historical upstream cause is not retained by the existing error normalization.
- One explicitly authorized eight-token live GLM diagnostic through `assessment.middle.report` returned HTTP 200 and `OK` (execution `d68bfd9e-c447-4a6f-9cbf-74bffbb19069`). This establishes current connectivity, not full report quality.
- 37 focused tests passed: report generation and repair, college recovery, analysis ownership/grading, incomplete result reads, required report persistence and explicit UI retry.
- Pages Functions compiled and the frontend production build passed (existing chunk/circular-import warnings remain).
- No full paid report regeneration, browser visual verification, push or deployment was performed for this repair.


## Follow-up: completed correction recovery

The later request reached GLM successfully and returned valid JSON. Seven report checks passed; stage guidance failed because `whatIHaveNeed.parent`, `whatIHaveNeed.action` and `missions.teacher` each had three highlights instead of the required two. The input-bound corrective execution later completed with the correct counts while a platform retry reported pending.

The shared adapter now accepts a completed persisted result observed during signed status reconciliation, checking both the status execution ID and the output execution ID. It never dispatches another model to recover a completed output. Added regressions cover the completion race, mismatched result IDs and the exact stage-guidance correction scenario.

Recovered local attempt `ff569bcd-e435-433b-817c-22aaf5eb7083` by replaying the two existing completed responses through the real analyzer. Replay required exact actor, action and serialized-input hash matches and disabled live inference. The corrected response passed all eight validators and was persisted. All 56 answers were unchanged; the existing owner-checked finalization function completed the local attempt. Objective grading remains `unavailable` where no gradeable objective evidence exists; no scores were invented.

Forty focused tests and the exact-identity local replay check passed. No additional paid generation or deployment was used for this recovery. Browser rendering remains unverified.
