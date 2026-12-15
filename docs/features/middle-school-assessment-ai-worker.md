# Grades 6–8 assessment migration

15 December 2026. Local implementation; not a deployment or live model-quality acceptance record.

## Plan and implemented boundary

1. Register `assessment.middle.report` under the independent signed `assessment.middle` scope. Use the shared hosted GLM configuration, response mode, 8,000 output tokens, 128,000 execution token budget, 120-second model deadline and ten admitted requests/minute per actor/action.
2. Route the platform-owned report prompt through the shared signed assessment adapter. Pass the authenticated actor and owned attempt ID. Keep existing college input/operation identities compatible.
3. Keep question-bank selection, score formulas, Growth Map construction, adaptive-result linking, prompt composition, domain-output validation and persistence in SkillPassport. No RAG embedding or database migration is needed.
4. Preserve platform-funded usage and durable tracing; no shared/dedicated user-credit debit. Missing configuration, failed inference or invalid final output leaves the AI report optional, as before.
5. Permit one correction only after a received result fails JSON/domain validation. Send the previous answer and corrective feedback with the second request. This is a distinct, input-bound execution. Unknown dispatch or an inference error does not trigger a second generation or direct-provider fallback.
6. Verify platform behavior and Worker policies, Durable Object execution/replay, then compile Pages Functions. Live quality/browser acceptance stays separate.

## Preserved behavior and limitations

The public submission/analysis endpoints and report schema remain unchanged. The eight capability areas, response scales, five-point/percentage scoring, deterministic strengths/gaps and adaptive thinking-style values are not moved into the model. RIASEC is still not computed in this flow.

The report generator returns `null` if the optional AI phase fails; successful objective scoring does not guarantee an available AI report. Existing optional report-storage failure handling remains unchanged. This migration does not redesign report readiness, regeneration, naming/profile lookups or transactional application. Other school grades remain on their existing execution routes.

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

College callers/tests update imports to the shared adapter; their single-message identity, prompts and execution behavior remain unchanged. No new service binding or secret is required: use the existing `AI_SERVICE`, matching `AI_ASSERT_SECRET`, Workers AI and Gateway configuration. Deploy Worker registration before the platform caller through controlled CI. Rollback the paired action/caller change while retaining execution evidence; do not switch providers after an uncertain dispatch.

## Verification

Worker unit suite: 262 passed. Worker TypeScript check and Pages Functions compilation passed. Across the focused platform checks, 36 tests passed, including report generation/repair, college regressions, existing provider seams and owned-attempt grading. The offline Durable Object suite passed 23 tests with the middle-school action included; its four assessment runtime cases were rerun after adding the Career-only scope denial assertion and passed.

No paid inference, balance changes, database writes, push or deployment were performed for this migration. Full signed-in Grades 6–8 submission, saved-report rendering, live GLM report quality and QA rollout remain unverified.
