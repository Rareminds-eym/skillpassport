# Middle school and college assessment fixes

**Read this file first. Do one phase per chat, then stop and wait for approval.**

## Rules
- Do only the current phase. Write any new problem under "Found later"; do not fix it.
- Ask before running any migration or seed, committing, pushing or deploying.
- No RLS. New database functions are for `service_role` only. Create migrations with `supabase migration new`.
- An earlier attempt is in git stash commit `8b7a9d3bbb57adfee201ac24d2370919b756c500`
  ("claude_assessment_fixes_before_brainstorm_2026-12-31"). Read single files from it with
  `git show <commit>:<path>`; new files are in `<commit>^3`. Never apply the whole stash.
- Some test files already fail or cannot load without these changes. Compare before and after.

## Decisions (2026-12-31)
- A program with no college stream uses the `college` stream. No new stream rows, no seed.
- MBA specialisations keep using `mba`.
- One shared AI question set per program: every M.Com learner gets the same M.Com set. AI runs only
  for the first learner of a program.
- Phases 1 and 2 are released together. With phase 1 alone, all programs in `college` share one set.
- "ME" means Mechanical Engineering for UG and Master of Engineering for PG (confirmed by the user).
  Set in `toProgramKey`, `functions/lib/assessment-program.ts`.

## Phases
- [x] **1. Right test for college learners**
  Files: `src/features/assessment/lib/collegeStreams.ts`, `lib/streamUtils.ts`,
  `api/careerAssessmentAIService.ts`, `ui/AssessmentTestPage.tsx`.
  Done when: every program in the local data maps to an active college stream.
- [x] **2. Right questions for each program** (needs a migration)
  - The server saves a program key in the attempt's `learner_context` at start
    (`functions/api/assessment/handlers/start.ts`), built from the real program name.
  - Question sets are found by stream + grade + type + program key. Places: table
    `career_assessment_ai_questions`; functions `get_or_create_shared_questions` and
    `snapshot_generated_assessment_questions`; `career-knowledge.ts`, `career-aptitude.ts`,
    `streaming.ts`, `question-generation/[[path]].ts`; `assessment-repository.ts`, `handlers/questions.ts`.
  - `patch_owned_assessment_context` replaces the whole context, so it must keep the program key.
  - Store the key as `text`, up to 255 characters (longest allowed program name). Never put the name in `stream_id`.
  Done when: M.Com and B.Com learners get different sets, and a second M.Com learner reuses the first set without AI.
- [x] **3. Failed reports**
  "Try again" on the results page works, no blank Growth Map, a failure after submit does not lead to a paid retake.
  Files: `analyze.ts`, `regenerate.ts`, `analysis-college.ts`, `analysis-middle-school.ts`,
  `useAssessmentResults.ts`, `AssessmentTestPage.tsx`, `AssessmentResult.jsx`, `assessmentApiService.ts`.
  Done when: a forced failure can be retried and gives a report; checked on phone and desktop.
- [x] **4. Adaptive test** (needs a migration)
  "Try Again" stays on the same question; a timeout is saved as "not answered", never "A".
  Files: `useAdaptiveAptitude.ts`, `AssessmentTestPage.tsx`, `functions/api/adaptive-session/*`,
  function `commit_owned_adaptive_answer`.
  Done when: both work on phone and desktop.
- [x] **5. Small fixes**
  Fixed section order (`question-loader.ts`, `check-in-progress.ts` for open attempts); learner's name in
  middle school reports, without sending the name to the AI (`analysis-middle-school.ts`).

## Found later
- Two older migrations (20261226051913, 20261226063224, exam attendance) are pending on the local database.
  Not part of this work.

## Progress notes
- Phase 1 (2026-12-31): code done, not committed. All 511 local college learners map to an active college
  stream (342 to `college`). Not checked in a browser. Next: phase 2; do not release phase 1 without it.
- Phase 2 (2026-12-31): code and migration `20261231074940_separate_shared_questions_by_program.sql` done.
  Not committed; migration not run on any real database, only in a temporary one. Real AI generation and
  the browser were not checked. Run the migration BEFORE using or deploying this code. College attempts
  already open keep the old general question set. Next: phase 3.
- Phase 2 migration: run on the local database only (2026-12-31), with approval, and recorded in its history.
- Phase 3 (2026-12-31): code done, not committed. Checked in a browser with fake server replies at 390 and
  1440 px: failed submit -> resubmit; failed report -> results page retry; failed retry shows the reason.
  Not checked: a successful retry with real AI. Next: phase 4.
- Phase 4 (2026-12-31): code and migration `20261231080519_allow_unanswered_adaptive_answer.sql` done, not
  committed. Migration run only in a temporary database; run it BEFORE using or deploying this code, or
  timeouts fail. Checked in a browser with fake server replies at 390 and 1440 px (timeouts at 390 only).
  A timeout is saved as 'X' and counts as wrong. Next: phase 5.
- Phase 4 migration: run on the local database only (2026-12-31), with approval, and recorded in its history.
- Phase 5 (2026-12-31): code done, not committed. Sections follow `order_number`; an open attempt that skipped
  a section resumes at its first unanswered question. The name is added to all middle school report text on
  our server after the AI replies (not to character strengths, which has tags like "Determined Learner").
  Reports saved earlier keep "Learner". Not checked: a real AI report.
- Before any deploy: run both migrations (20261231074940, 20261231080519) first.
