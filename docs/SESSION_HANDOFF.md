# Session Handoff — Learner Opportunities + LTE Eligibility/Gap-to-Course (Rareminds PRD v2.1)

**Source PRD:** `Rareminds_Learner_Opportunities_LTE_PRD_v2.1 (1) (1).docx` (was on the user's Downloads folder; full text already extracted and read in the previous session — see §1 below for the summary, re-extract only if the exact wording is needed again).

Use the `resume-skillpassport-session` skill to pick this back up in a new session — it reads this file.

**Status at handoff: Phases 1-4 ALL done and verified. Nothing committed to any repo yet.** Phase 1 (SkillPassport DB migrations) is applied to the local DB and verified (§13). Phase 2 (LTE `readiness`/`gap-path` internal endpoints) is code-complete AND VERIFIED (19/19 tests). Phase 3 (eligibility engine + apply-to-job API) is code-complete AND fully tested, unit + integration (§14). Phase 4 (frontend) is code-complete AND VERIFIED (§16) — this was finished and tested in the session right before this handoff was last updated. **Phase 5 (broader tests) has not been started separately — the integration tests written in §14 already cover its 3 named scenarios; whether more is needed is open.** **Read §16 first** — it is the current checkpoint and supersedes every earlier "next step" note in this file (§15 is now history, kept only for how Phase 4 got built). **The TSD is the source of truth for design** — read it before re-deriving any design decision from this file's earlier sections (§3, §8, §9a are superseded by the TSD where they conflict; this file's narrative/discovery sections are still accurate background).

**→ The very next action, verbatim, is to ask the user:** commit everything now (across both `skillpassport` and `lte` repos) and how to split the commit(s), or scope/do Phase 5 first. This was asked at the end of the last session and not yet answered — don't re-derive this decision, just ask it again if the user hasn't said yet.

**→ TSD location: `C:\Users\anand\OneDrive\Desktop\work\skillpassport\TSD-learner-opportunities-lte-eligibility.yml`** (YAML format, per the `tsd-generator` skill's schema — 14 sections: task_info, problem_statement, scope, current_analysis, proposed_solution, technical_design (architecture/sequence/ER Mermaid diagrams + database_changes + api_contract), impact_analysis, business_logic, edge_cases, security, testing_plan, risks, open_questions, developer_self_review). **Note:** an earlier Markdown twin (`docs/TSD_Learner_Opportunities_LTE.md`) was created and then deleted on the user's explicit instruction — the YAML file above is the only TSD artifact; do not recreate the `.md` version unless the user asks again.

---

## 1. What the PRD actually asks for (one paragraph)

Today, "Apply" on a job only checks access (login, subscription, profile complete, no duplicate application) — it does not check whether the learner is actually capable/ready for the role. The PRD wants application eligibility to be based on the learner's **LTE Role Readiness score**, **verified capability levels**, **accepted evidence**, and any **non-learning qualifications** (education, experience, work authorization), with:
- A per-opportunity **Application Policy**: Open / Advisory / Strict (controls whether a failed check actually blocks Apply).
- A full eligibility outcome vocabulary: Eligible / Partially Eligible / Not Eligible / Blocked / Pending Evaluation / Temporarily Unavailable.
- For every **remediable capability gap**, show the exact current-vs-required level and the approved course/level-transition path that closes it ("gap-to-course").
- Decision history that survives later rule changes (never retroactively rewrite why a past application was allowed/blocked).
- Admin/recruiter requirement builder + publish validation + override/exception workflow.
- The PRD also lists 14 open governance decisions (D-01…D-14, e.g. default rollout policy, attempt-count freeze, Profile Completion weighting) — **user said to ignore all "Pending approval" items for now**, just focus on understanding the code.

---

## 2. Repos involved

| Repo (under `C:\Users\anand\OneDrive\Desktop\work\`) | Role |
|---|---|
| `skillpassport` | The actual app (React/Vite frontend + Cloudflare Pages Functions backend). Learner Opportunities UI + apply flow + recruiter requisition UI live here. |
| `lte` | Separate "Learning & Teaching Environment" service. Owns readiness scoring, capability levels, evidence/artifacts, XP, courses. Talks to `skillpassport` via signed HMAC JSON calls, no shared DB. |
| `sp-dash-2` | Internal ops dashboard (Next.js). Owns the **Zoho Recruit integration** (candidate + job import, human-reviewed approval pipeline) — see §5. |
| `sso-worker` | Identity/auth service. Also brokers the **SkillPassport ↔ LTE SSO handoff** (one-time authorization codes) — see §6. |

---

## 3. Current-state findings — what exists vs. what's missing

### Already fully working, PRD says "Retain" — do not touch
- Discovery/search/filters/pagination (`skillpassport/src/pages/learner/Opportunities.jsx`, `BrowseJobs.jsx`, `functions/lib/opportunity-search.ts`).
- AI similarity/match score — used for ranking only, never blocks apply (`functions/lib/recommendation-ranking.ts`, `job-recommendations.ts`).
- Access checks: auth, subscription (`functions/shared/lib/subscription-access.ts::requireSubscriptionAccess`), duplicate-application check, `active_job_posts` quota.
- Application tracking, recruiter pipeline, interviews, offers.
- LTE's Readiness formula (30% course completion / 25% artifact completion / 25% evaluation score / 10% evidence XP / 10% profile completion, configurable pending governance) — already implemented twice, identically, in `lte/functions/api/v1/readiness/index.ts` and `lte/functions/lib/xp-engine.progress.ts::calculateReadinessInternal`.
- LTE capability-gap tracking tables already exist: `user_capabilities` (current_level/required_level/gap/has_gap/gap_score), `user_capability_level_progress`.
- Grade 6–8 industrial visits — untouched, unrelated flow.

### Already built but needs correcting/extending (NOT greenfield)
- **`skillpassport/functions/lib/learning-eligibility.ts`** — the existing eligibility engine. Today it ONLY checks mandatory LTE capability **levels** (states: `eligible` / `not_yet_eligible` / `unknown` / `requirements_unspecified`). It does **not** read the overall Role Readiness score at all, and has **no concept of Open/Advisory/Strict policy** — confirmed by direct grep, zero matches for "Advisory/Strict/Open" as an application policy (the only "policy" in that file means AI-vs-human *evaluation* policy, unrelated concept, easy to confuse).
- **`functions/api/opportunities/index.ts`** apply-to-job flow (around lines 942–980) — already calls `verifyLearningApplication(...)` as a hard, all-or-nothing gate before creating `applied_jobs`. This is effectively hardcoded "Strict" today; there is no policy switch anywhere in the schema.
- **`src/features/opportunities/ui/LearningEligibilityPanel.tsx`** — exists today, renders a basic badge (`eligible`/`not_yet_eligible`/`unknown`/`subscription_required`) plus two **generic, non-course-specific** links: `"Continue learning"` → `/learner/my-learning` and `"Submit equivalent evidence"` → `/learner/learning-evidence` (lines 12–13). It does NOT currently stop/replace the card's "Apply Now" button — cards always show "Apply Now" regardless of eligibility (confirmed from user's own screenshot). It does NOT deep-link to a specific course for a specific gap.
- **`LearningRequirementsEditor.tsx`** + **`RequisitionDialogs.tsx`** — recruiter requirement picker exists for capability levels only. No readiness threshold field, no policy selector, no qualification fields, no publish-time validation.
- DB tables `opportunity_learning_requirements` / `job_learning_catalog` / `learning_equivalencies` / `job_application_verifications` — structurally reusable but missing columns for policy, readiness threshold, qualifications; `job_application_verifications` stores a snapshot (`evidence jsonb`) but not a full decision/version/override record.
- Note: `opportunities.learning_requirements` (jsonb column) is explicitly marked **legacy** in a migration comment, superseded by the normalized `opportunity_learning_requirements` table — build new work against the normalized table.

### Confirmed NOT to exist yet (genuinely new work)
1. **Gap-to-course recommendation engine** (PRD §8.3): shortest continuous level-transition path (L1→L2→L3, no skipped level), "no approved path" fallback with cross-industry labelling. The data (`role_capability_sequence`, `levels`, `user_capability_level_progress` in `lte`) is there; the algorithm is not.
2. **Role Readiness as an eligibility input** — not wired into `learning-eligibility.ts`.
3. **Application Policy (Open/Advisory/Strict)** per opportunity, partial-application rules, override/exception workflow.
4. **Non-learning qualifications** (education, experience, location, work authorization, certification) — zero trace in schema or code; no owner system for where this learner data would even live.
5. **Full 6-state eligibility outcome vocabulary** (today only has 4, narrower ones).
6. **Decision history** with requirement version + actor/reason/override context.
7. **Admin requirement-builder publish validation** (missing course mapping, unmapped capability, unlawful qualification type, etc.).
8. **Attempt cap** (PRD wants 1 original + 2 resubmissions = 3 total) — LTE currently allows **unlimited** resubmission until a submission is `accepted`/sealed. No `MAX_ATTEMPTS` anywhere (confirmed by grep).
9. **Evidence/capability expiry or revocation** — only **certificate** revocation exists today (`lte/functions/lib/certificates/revocation.ts`); capability-level evidence has no TTL/expiry concept.
10. **Analytics/funnel tracking** (gap view → course start → readiness change → apply) — not found.

---

## 4. Exact files for the two screens the user is personally testing locally

### Learner Apply screen
- Route: `/learner/opportunities` → `skillpassport/src/app/routes/learnerRoutes.jsx:84`
- Page: `skillpassport/src/pages/learner/Opportunities.jsx`
  - `handleApply()` at line 628 → `submitApplication()` at line 633 (client-side pre-checks).
  - Network call: `skillpassport/src/features/opportunities/api/appliedJobsService.ts:21` → `apiPost('/opportunities', { action: 'apply-to-job', ... })`.
- Backend: `skillpassport/functions/api/opportunities/index.ts`, `onRequestPost`, `action==='apply-to-job'` branch, **lines ~942–980**. Order: auth → subscription (line ~512) → own-profile/resume check (~946–949) → opportunity still open (~954) → duplicate check (~958) → `verifyLearningApplication` LTE eligibility gate (~961) → insert `applied_jobs`.
- The eligibility badge shown on the learner's `/learner/opportunities` page ("Learning matches" box) is `LearningEligibilityPanel.tsx` driven by `functions/lib/learning-eligibility.ts`. **Confirmed live in the user's own screenshot showing "Learning evaluation is temporarily unavailable. Please retry."** — this is one of the engine's real fallback states firing because the local `lte` dev server wasn't running (see §7 below — this is a local-dev-environment thing, not a code bug).

### Recruiter job-posting screen
- Route: `/recruitment/requisition` → `skillpassport/src/app/routes/recruiterRoutes.jsx:131`
- Page: `skillpassport/src/pages/recruiter/Requisitions.tsx`
- Post/edit dialog: `skillpassport/src/pages/recruiter/components/RequisitionDialogs.tsx`, embeds `src/features/opportunities/ui/LearningRequirementsEditor.tsx` for attaching LTE skill-level requirements.
- Backend: same `functions/api/opportunities/index.ts`, `action==='create-opportunity'`/`'update-opportunity'` (~lines 619–800).

---

## 5. Zoho Recruit integration (answers "do we need Zoho API access from the PM?")

Lives entirely in **`sp-dash-2`** (separate Next.js ops dashboard), not in `skillpassport`. It's a full, mature, human-reviewed import pipeline, not a simple script:

- Two Zoho modules synced: **Candidates** and **Job_Openings**.
- A background **discovery** process (`lib/zoho/discovery-consumer.js`) pages through Zoho's API and **stages** records — nothing hits the real DB automatically.
- A human (ops/placement team) reviews staged records in `components/pages/ZohoRecruitPage.jsx` and explicitly **approves** them (batch approval UI exists for candidates; jobs go through an equivalent review in `lib/zoho/job-approval.js` / `job-policy.js`).
- Only after approval does a **publisher** (`lib/zoho/job-destination.js`) commit the record into SkillPassport's real database, via a signed receipt (idempotent, can't double-apply).
- Approved Zoho candidates land in table `zoho_recruiter_learners`; applications/pipeline sync through `zoho_recruiter_applied_jobs` / `zoho_recruiter_interviews` (all confirmed via grep in `functions/api/recruiter/actions.ts`).
- **No personal Zoho login needed for engineering work** — OAuth lives in `sp-dash-2`'s own config (`lib/zoho/oauth.js`, `token-vault.js`), owned by whoever administers that dashboard.
- **Important caveat:** every enable flag for this integration is explicitly **off** per `sp-dash-2/lib/zoho/README.md` (checked repeatedly across many audit sections in that file) — the sync is built but, as far as the code shows, not live in production. Worth a direct confirmation with the PM on actual current status.

---

## 6. How "Start Course" navigation to LTE actually works today (and what's missing)

This was being explained live when the session was interrupted — picking up here:

1. **Card click → job detail**: already works today (`Opportunities.jsx` → opens detail/dialog). No new work needed for "open job details."
2. **Gap display ("You have Level 1, you need Level 2")**: the UI piece for this already exists in `LearningEligibilityPanel.tsx` — it maps over `result.criteria` (or `job.learning_requirements`) and can already render current-level-vs-required-level per requirement (see line 10 of that file). What's missing is (a) it isn't wired to replace the Apply button when Strict+gap, and (b) it only links to generic pages, not a specific course.
3. **"Start Course" button mechanism — NOT a new tab, it's an SSO code handoff, same tab:**
   - `navigateToLTE()` (`src/features/auth/lib/navigateToLTE.ts`) calls `generateLteCode()` (`src/features/auth/api/lteSsoApi.ts`) → POSTs `/auth/generate-lte-code`.
   - Backend (`functions/api/auth/generate-lte-code.ts`) asks `env.SSO_SERVICE.generateAuthorizationCode(...)` for a one-time code (OAuth-style handoff between SkillPassport and LTE, no separate LTE login/account).
   - Returns `redirectUrl = ${LTE_APP_URL}/auth/callback?code=...&state=...&next=...`.
   - `navigateToLTE()` does `window.location.href = redirectUrl` — **full-page redirect in the same tab**, not `window.open`/new tab.
4. **Gaps found, confirmed by direct code read:**
   - The endpoint **already accepts a `next` param** meant to carry "where to land after login," but **every current caller passes no `next` value** — so it always lands on LTE's generic dashboard, never a specific course/level. Wiring a real course/level path into `next` is new work (the plumbing exists end-to-end, just unused for this purpose).
   - **No "return to SkillPassport" link found anywhere in the LTE app's UI** (searched `lte/src` for "skillpassport"/"back to"/"returnTo" — only hits were an unrelated subscription-management link and a generic "back to overview" button inside course navigation, not a return-to-SkillPassport flow). Since it's a full-page redirect (not a new tab), a learner who clicks "Start Course" today has no built-in way back except browser back button. If the PRD flow expects "start course → finish/make progress → land back on the opportunity," this return trip needs to be built — most likely LTE redirecting back using `SKILLPASSPORT_INTERNAL_URL`, which the `lte` repo's `wrangler.toml` already has configured for other purposes.

**So, concretely, two new UI/flow pieces beyond the original roadmap, uncovered by this deep-dive:**
- (a) An actual "blocked/gap" card state that swaps out "Apply Now" (doesn't exist — cards always show Apply Now today, confirmed via user's own screenshot of `/learner/opportunities` showing "Apply Now" on every card).
- (b) Passing a specific course/level into the existing `next` param, **plus** adding a real return-to-SkillPassport path on the LTE side (today it's one-way).

---

## 7. Local dev environment note (not a bug, just a setup step)

The user saw "Learning evaluation is temporarily unavailable" live on `localhost:3000/learner/opportunities`. Root cause: `skillpassport/.dev.vars` points `LTE_APP_URL=http://localhost:8080`, but the `lte` repo's dev server wasn't running locally. Fix: run `npm run dev` inside `lte/` (its `package.json` `dev` script is `vite --mode development --port 8080`, matching the configured URL) alongside the `skillpassport` dev server. No LTE login/account needed — it's a server-to-server HMAC call, not a session.

---

## 8. Approved roadmap (from the plan-mode session; plan file also saved at `C:\Users\anand\.claude\plans\this-prd-rareminds-learner-opp-swift-koala-of-ea6b6650-a599-4964-bb55-9c123922f93c.md`)

- **Phase 0 — Policy & governance freeze** (no code): confirm with Product at least D-01 (default rollout policy), D-02 (strict-mode gap behaviour), D-03 (readiness thresholds), D-12 (3-attempt cap), D-13 (no-XP-for-failure) before Phase 2. **User said to ignore "Pending approval" items for now** while just exploring code — but they still gate real implementation of Phase 2 decisions later.
- **Phase 1 — Database**: gap-to-course path index in `lte` (over existing `role_capability_sequence`+`levels`); policy/readiness-threshold columns + new `opportunity_qualification_requirements` table in `skillpassport`; richer decision/version/override record alongside `job_application_verifications`. Keep everything additive/versioned (AC-13/14/19 require never rewriting past decisions).
- **Phase 2 — Backend eligibility rules**: build the gap→course recommendation function in `lte`; extend `functions/lib/learning-eligibility.ts` to pull Readiness + evaluate qualifications + produce the 6-state outcome + apply Open/Advisory/Strict policy + write richer decision history; update the apply-to-job step in `functions/api/opportunities/index.ts` accordingly.
- **Phase 3 — Frontend UI**: `LearningEligibilityPanel.tsx` new states/CTAs per §11.1.1; opportunity card/list widgets; detailed eligibility panel (learner-vs-required table + Recheck Eligibility).
- **Phase 4 — Admin controls**: readiness threshold + policy selector + qualification builder + publish validation in `LearningRequirementsEditor.tsx`/`RequisitionDialogs.tsx`; override/exception workflow; analytics (can trail, it's P1/P2).

### Smallest first task (recommended starting point when implementation begins)
Build the **gap-to-course recommendation function in `lte`** (PRD §8.3): given a learner's current capability level and an opportunity's required level, return the shortest continuous level-transition path, or an explicit "no approved path" result. Pure backend logic in `lte`, zero risk to the live apply flow (doesn't touch `skillpassport` at all), fully testable against existing schema, and required by nearly everything downstream (eligibility panel, card CTA, Strict-mode blocking all need "what course closes this gap" first).

---

## 9a. Database schema plan for eligibility — reuse-vs-new-table analysis (Session 2, analysis only, zero migrations run)

The user is working top-down through "do we really need a new table/column for X, or can the existing schema hold it?" before approving any migration. Ground rule reaffirmed each time: **no files edited, no migrations run** — this whole section is analysis, read from the actual migrations/code, not guesses.

### Tables actually read this session (for reference, so we don't re-grep from scratch)
- `skillpassport/supabase/migrations/20261022110000_learning_job_eligibility.sql` — original `job_learning_catalog`, `job_application_verifications`, `learning_equivalencies` creation.
- `skillpassport/supabase/migrations/20261022132000_normalized_learning_requirements.sql` — added `opportunity_learning_requirements` (normalized, format-2) alongside the legacy `opportunities.learning_requirements` jsonb column; this is the precedent for "ship a jsonb column first, normalize into a table only later if it proves necessary."
- `skillpassport/supabase/migrations/20261022123000_learning_evidence_maintenance.sql` — **key finding**, see below.
- `skillpassport/functions/lib/learning-eligibility.ts:129-140` (`verifyLearningApplication`) — confirmed a `job_application_verifications` row is written **only on a passing decision**; a failing decision throws before the insert ever runs (line 136).
- `skillpassport/functions/api/internal/learning/maintenance.ts` — confirmed `purge_unused_learning_verifications()` is called live from a real, HMAC-signed internal endpoint, not dead code.
- `lte/supabase/migrations/20260729093954_lte_9tables.sql`, `20260716092555_lte_learning_catalog.sql` — `user_capabilities`, `user_capability_level_progress`, `role_capability_sequence`, `levels` on the LTE side; confirmed Role Readiness is **not stored anywhere**, only computed on demand.
- PRD text re-extracted directly from `C:\Users\anand\Downloads\Rareminds_Learner_Opportunities_LTE_PRD_v2.1 (1) (1).docx` (docx XML parsed to plain text, saved at `C:\Users\anand\AppData\Local\Temp\claude\s\141538020586\scratchpad\prd_text_lines.txt` if that scratchpad still exists in a resumed session — re-extract the same way if not, since scratch dirs can be cleared: unzip the docx, strip `word/document.xml` tags, insert a newline after each `</w:p>`). This is where every `OPP-LTE-FR-0xx` ID quoted below comes from — it's a real section of the PRD (§10, "Functional Requirements"), not inferred.

### Decision 1 — `application_policy` (Open/Advisory/Strict) + `min_readiness_score`
- **Reuse check: no existing column works.** `opportunities.learning_requirements` is schema-locked by trigger `guard_job_learning_requirements` to only ever hold an array of per-level requirement objects; `requirements`/`responsibilities`/`benefits` jsonb columns are job-posting *content* shown to candidates, a different concept. No generic/unused column exists to repurpose.
- **Verdict: new column(s) needed on `opportunities`.** Justified by `OPP-LTE-FR-004` (readiness threshold), `OPP-LTE-FR-011` (partial-application policy), `OPP-LTE-FR-031` (CTA depends on configured policy).
- Cost-reduction option offered: both could be merged into one new jsonb column (`eligibility_policy jsonb {policy, minReadinessScore}`) instead of two typed columns, trading away a native CHECK constraint on the enum for one fewer column. Recommendation given: two small typed columns, to match this codebase's existing convention of CHECK-constrained text columns for anything that gates behavior.

### Decision 2 — `opportunity_qualification_requirements`
- **Reuse check: cannot go into `opportunity_learning_requirements`** — that table's PK is `(opportunity_id, level_id)` with `level_id` a `NOT NULL` FK into the LTE capability catalog; a qualification (degree, work authorization, experience) has no `level_id`. `OPP-LTE-FR-021` itself explicitly requires qualifications be stored "separately from capabilities," so merging the tables would violate the requirement, not just be inconvenient.
- **Verdict: new storage needed, but not a new table.** Recommended as **one new jsonb column** on `opportunities` (e.g. `qualification_requirements`), mirroring exactly how `learning_requirements` itself started as jsonb before being normalized later.
- Checked whether recruiters/admins need SQL-level filtering by qualification value (e.g. `WHERE requires_degree = true`): **no** — the PRD explicitly keeps "Opportunity search, filters, pagination" out of scope/unchanged for this feature, and the only qualification-adjacent analytics requirement (`OPP-LTE-FR-018`, §13.3 "blocker analytics") is aggregate reporting on *decision outcomes*, not a job-catalog filter. Jsonb is sufficient for MVP; a GIN index can be added later without a rewrite if a real filtering need appears.

### Decision 3 — decision history (originally proposed as `application_eligibility_decisions`)
- **First instinct (now reversed): tried to reuse `job_application_verifications`.** It already has almost the right shape (`learner_id`, `opportunity_id`, `requirements_version`, `evidence` jsonb, `verified_at`, never explicitly deleted by app code) and only gets a row today on a *passing* decision.
- **Why that reuse is actually unsafe — the key finding this session:** `20261022123000_learning_evidence_maintenance.sql` defines `purge_unused_learning_verifications()`, which **permanently deletes** any row in `job_application_verifications` older than 24 hours that isn't linked via `applied_jobs.learning_verification_id`. It's live — called from `functions/api/internal/learning/maintenance.ts` on a real signed internal endpoint, not dead code. A "Blocked"/"Not Eligible" decision never creates an `applied_jobs` row by definition, so writing those outcomes into this table would mean the purge job deletes them within a day — directly destroying the permanent decision history `OPP-LTE-FR-014`, `FR-020`, and `FR-025` require. **So: `job_application_verifications` must stay untouched; a new table is unavoidable for decision history.**
- **Column design — challenged down from 10 to 7 (possibly 6):**
  - `id` (uuid, PK)
  - `opportunity_id` (uuid, FK → opportunities) — needed for joins/filters, not just a log field.
  - `learner_id` (uuid, FK → learners) — same reason.
  - `requirements_version` (bigint) — **flagged as the one debatable column**: kept for cheap, indexable staleness comparisons needed by `OPP-LTE-FR-013` (re-evaluation triggers); could also move into `decision_inputs` jsonb if the team wants the strict floor, at the cost of losing an indexable equality check.
  - `outcome` (text, `CHECK` in `eligible`/`partially_eligible`/`not_eligible`/`blocked`/`pending_evaluation`/`temporarily_unavailable`) — the busiest column: every analytics/report query and every "what's the learner's latest result" lookup filters or groups on this.
  - `decided_at` (timestamptz) — ordering/time-window queries; every other table in this codebase keeps its timestamp as a real column, never inside jsonb.
  - `decision_inputs` (jsonb) — catch-all for everything else that's descriptive and never joined/indexed on: `policy` (was going to be its own `policy_applied` column — folded in, nothing joins on it), `readinessScoreAtDecision` (was its own column — folded in, same reason), capability pass/gap breakdown, qualification pass/fail breakdown, and override actor/reason if an override applied.
  - **`applied_job_id` was proposed, then dropped from this table entirely.** The existing codebase pattern links evidence the other direction (`applied_jobs.learning_verification_id → job_application_verifications`, not the reverse), so the plan is instead to add one new nullable column to the *existing* `applied_jobs` table — `eligibility_decision_id uuid REFERENCES application_eligibility_decisions(id)` — only populated when an application actually gets created. This adds nothing to the new table.
- **FR IDs this table satisfies:** `OPP-LTE-FR-014` (decision history: decision + requirement version + inputs + reasons), `OPP-LTE-FR-020` (versioning/overrides preserve prior decisions, retain actor/reason context), `OPP-LTE-FR-025` (legacy applications never retroactively reclassified — satisfied automatically since rows are append-only and never updated), `OPP-LTE-FR-029` (decision must be able to identify requirement version + learner-data provenance), `AC-13` (requirement changes cause a new current decision while preserving prior history).
- Example "Blocked" row worked through and agreed in conversation:
  ```json
  {
    "id": "6f1b1c3e-2a4d-4b6a-9e21-7a0e5c9d2b11",
    "opportunity_id": "3cf21a90-...-opportunity",
    "learner_id": "88d4e7f0-...-learner",
    "requirements_version": 4,
    "outcome": "blocked",
    "decided_at": "2026-12-07T10:32:00Z",
    "decision_inputs": {
      "policy": "strict",
      "readinessScoreAtDecision": 58,
      "readinessRequired": 70,
      "capabilities": [
        { "capabilityName": "Data Analysis", "requiredLevel": 2, "currentLevel": 1, "mandatory": true, "status": "gap" }
      ],
      "qualifications": [
        { "type": "work_authorization", "required": "authorized_to_work_in_india", "learnerValue": null, "status": "missing" }
      ]
    }
  }
  ```

### Net schema shape agreed so far (nothing written yet)
1. `opportunities` gets 2-3 new nullable columns: `application_policy` (text, CHECK, default `'strict'` to preserve today's hardcoded behavior for every existing job), `min_readiness_score` (numeric, nullable = "no readiness check," matching every existing job's current behavior), `qualification_requirements` (jsonb, defaults to empty/absent = "no qualification gate," matching today).
2. One brand-new, small, append-only table: `application_eligibility_decisions` (7 columns, see above).
3. One new nullable column on the existing `applied_jobs` table: `eligibility_decision_id`.
4. `job_application_verifications` stays completely untouched — it keeps doing only its original 30-second proof-slip job.
- All of this is still **unimplemented** — no migration file exists for any of it yet.

### FR-ID quick reference (from PRD §10, as actually read this session)
| ID | One-line meaning |
|---|---|
| FR-004 | Readiness threshold — define a minimum readiness score/band per opportunity. |
| FR-011 | Partial-application policy — Open/Advisory/Strict controls whether a failed check blocks apply. |
| FR-013 | Re-evaluation — refresh eligibility after evidence/capability/readiness/requirement changes. |
| FR-014 | Decision history — preserve decision, requirement version, inputs, and reasons at application time. |
| FR-018 | Analytics — track gap views, course starts, readiness improvement, blocker distribution. |
| FR-020 | Versioning and overrides — requirement changes/overrides preserve prior decisions + actor/reason context. |
| FR-021 | Structured qualifications — non-learning requirements, stored separately from capabilities. |
| FR-025 | Legacy application protection — pre-rollout applications never retroactively reclassified. |
| FR-029 | Client/employer criteria sourcing — decision must identify requirement version + learner-data provenance. |
| FR-031 | Application CTA semantics — "Apply Anyway" banned as generic CTA; CTA depends on policy + outcome. |

---

## 9. Open questions / assumptions still unresolved

**Superseded by the TSD's `open_questions` section (Q1–Q4) for anything about the eligibility feature itself — read the TSD first.** Carried forward here only for items the TSD doesn't cover:
- No shared OpenAPI/types contract between `skillpassport` and `lte` — all integration is hand-written HMAC JSON + Zod schemas on each side (`functions/lib/learning-eligibility.ts` ↔ `lte/functions/api/v1/internal/learning/*`). New fields just extend this same ad hoc pattern.
- Confirm with the PM whether the Zoho Recruit integration (§5) is actually live in production or still fully disabled as the code's own README repeatedly states.

**Resolved this session (TSD session):**
- ~~No Application Policy field exists anywhere~~ → TSD designs `application_policy` with default `'strict'` (preserves current hardcoded behaviour exactly); Open/Advisory decision deferred per-job to the recruiter, not a global default change.
- ~~Exact ordering field inside `lte`'s `level_scale` table~~ → confirmed: `level_scale.level_no` (`integer UNIQUE CHECK BETWEEN 1 AND 5`), read directly from `lte/supabase/migrations/20260716092555_lte_learning_catalog.sql:124-135`. Wired into the TSD's gap-to-course design.

**Still unresolved, carried in the TSD as blocking (Q1):**
- Non-learning qualifications (e.g. work authorization) have no data owner in `skillpassport` or `lte` today — needs a product decision on where that learner data will live before the qualification-check part of the eligibility engine can be implemented for real (TSD ships a fail-closed stub without it).

---

## 10. Exactly where this session left off

**Checkpoint A (end of session 1):** We were mid-explanation of the "click card → job details → gap shown → Start Course button" flow (§6 above has the full answer, already written out) when the user asked to stop and hand off to a new session instead.

**Checkpoint B (end of session 2 — current, read this one):** Session 2 was pure database-design analysis, going deep on "can we reuse an existing table/column instead of adding a new one" for every piece the PRD needs, down to the exact column list for the one new table that turned out to be unavoidable. Full detail is in §9a above — **read §9a before doing anything else**, it supersedes the rough sketch in §8's "Phase 1 — Database" bullet. **Still zero code written, zero migrations run** — the user has repeated "do NOT write code/migrations yet" on every single message this session.

**Checkpoint C (end of session 3 — current, read this one):** Session 3 used the `tsd-generator` skill to turn the §9a schema analysis into a complete, verified Technical Solution Design. Key steps, in order:
1. Re-verified every claim against live code before writing (per the skill's reviewer rules) — re-read `learning-eligibility.ts` in full, the `apply-to-job` handler (`index.ts:942-979`), both eligibility migrations, the purge-job SQL, the `lte` readiness formula, and `role_capability_sequence`/`levels`/`user_capabilities` schemas; re-grepped `lte/src` to reconfirm the "return to SkillPassport" link still doesn't exist.
2. Wrote a first TSD as both `docs/TSD_Learner_Opportunities_LTE.md` (Markdown, 14 sections, Mermaid diagrams) and `TSD-learner-opportunities-lte-eligibility.yml` (the skill's native YAML schema) — the user had asked for both formats in two separate requests.
3. User requested 3 fixes against the Markdown file: resolve the then-open "Q3" (exact `level_scale` ordering column), add `Opportunities.jsx` to the Impact Analysis section, and trim the ER diagram to just `opportunities`/`application_eligibility_decisions`/`applied_jobs`. Resolved Q3 by reading `lte/supabase/migrations/20260716092555_lte_learning_catalog.sql:124-135` directly: **`level_scale.level_no` (`integer UNIQUE CHECK BETWEEN 1 AND 5`) is the real ordering column.** Applied all 3 fixes to the Markdown file first.
4. **User then corrected that the Markdown file was the wrong target** — the `.md` file was deleted, and the same 3 fixes were re-applied directly to the YAML file instead. **The YAML file (`TSD-learner-opportunities-lte-eligibility.yml`) is now the sole, final TSD artifact** — confirmed it still parses as valid YAML after the edits.

**Checkpoint D (end of session 4 — current, read this one):** Session 4 was pure Q&A/clarification on the already-final TSD — **no design changed, no file was edited except this handoff.** Covered:
- Confirmed (re-read from the TSD, not re-derived) that all 3 schema changes live exclusively in `skillpassport/supabase/migrations/` and zero schema changes touch `lte` — every `lte` table the gap-to-course function reads (`role_capability_sequence`, `levels`, `level_scale`, `user_capabilities`, `user_capability_level_progress`) is `UNCHANGED`.
- Listed the FR-IDs and read paths tied to `application_eligibility_decisions`: FR-014/FR-020 (decision history itself), FR-025/FR-029 (via the `(learner_id, opportunity_id, decided_at DESC)` index), the upcoming `applied_jobs.eligibility_decision_id` join (in-scope), and the analytics/funnel dashboard (FR-018, explicitly out of scope/deferred, no code reads it yet).
- Re-supplied the TSD's 3 Mermaid blocks (architecture `flowchart LR`, `sequenceDiagram`, `erDiagram`) as raw copy-paste code on request, and explained to the user that mermaid.live renders one diagram per paste — pasting multiple blocks together is what caused their "Syntax error" screenshot, not a problem with the diagrams themselves.
- Explained two `application_eligibility_decisions` columns in plain language: `decided_at` (timestamptz, defaults to `clock_timestamp()`, is what the latest-decision index sorts on) and `decision_inputs` (jsonb catch-all: policy, readiness score/threshold at decision time, per-capability and per-qualification pass/gap breakdown — everything descriptive that isn't its own indexed column).

**Still zero application code or migrations written** — everything through session 4 has been documentation and clarification, not implementation.

**Next step when resumed:** ask the user to confirm before writing any code, since they have not yet said "start coding." The TSD's own `open_questions` lays out exactly what's safe to start immediately vs. what's blocked:
- **Safe to start now, no open question blocks it:** the `opportunities`/`application_eligibility_decisions`/`applied_jobs` schema migrations (TSD `technical_design.database_changes`, 2 migration files named in the TSD), and the gap-to-course function in `lte` (TSD confirms the exact `level_scale.level_no` ordering column needed, so nothing is unverified there anymore).
- **Blocked until Product answers it:** the qualification-check part of `learning-eligibility.ts` (TSD open question Q1 — no data owner yet for non-learning qualifications). The TSD's fail-closed stub design means this can ship without blocking everything else, but don't implement real qualification-matching logic until Q1 is answered.
- Three non-blocking, deferred-by-design items from the TSD's `open_questions`/`out_of_scope`: the admin qualification-builder UI/validation, the override/exception workflow, and the "return to SkillPassport" link inside LTE — none of these are needed to ship the TSD's v1.0 scope.
- If the user wants to follow the TSD's own recommended entry point: `proposed_solution`/`risks` point to building the `lte`-side gap-to-course function first (pure read, zero risk to the live apply flow, now fully unblocked), then the schema migrations, then extending `learning-eligibility.ts`.

---

## 11. Implementation progress (session 5+) — TSD approved, Phase 1 done, Phase 2 code-complete but unverified

**The TSD was approved** (user referred to it as `docs/TSD_Learner_Opportunities_LTE.md`, but per §0/checkpoint C/D above that file was deleted on the user's own earlier instruction — flagged this back to the user; proceeded using `TSD-learner-opportunities-lte-eligibility.yml`, the sole surviving TSD artifact, as the approved design). A 5-phase implementation plan was given and approved:
1. SkillPassport DB migrations
2. LTE internal `readiness` & `gap-path` endpoints
3. SkillPassport `learning-eligibility.ts` + `apply-to-job` API (fail-closed stub for Q1 qualifications)
4. Recruiter requirement builder UI + learner `LearningEligibilityPanel.tsx`/`Opportunities.jsx`/`navigateToLTE` deep-linking
5. Unit & integration tests

A pre-implementation **read-only health check** was also run and passed cleanly before Phase 1 started: no broken imports/dead calls in `functions/api/opportunities/index.ts`, `learning-eligibility.ts`, `LearningEligibilityPanel.tsx`, `Opportunities.jsx`, `generate-lte-code.ts`; the SQL test and component test were both intact and consistent with current code; `LTE_INTERNAL_SECRET`/`LTE_APP_URL` wiring confirmed present on both sides.

### Phase 1 — COMPLETE (files on disk, migrations NOT yet run against any DB)
Created, not yet executed via `supabase db push`/CLI:
- `skillpassport/supabase/migrations/20270412000000_opportunity_eligibility_policy.sql` — adds `opportunities.application_policy` (text, `CHECK IN ('open','advisory','strict')`, `DEFAULT 'strict'`), `min_readiness_score` (numeric, nullable, `CHECK BETWEEN 0 AND 100`), `qualification_requirements` (jsonb, `DEFAULT '[]'`, `CHECK jsonb_typeof(...)='array'`).
- `skillpassport/supabase/migrations/20270412000001_application_eligibility_decisions.sql` — new append-only table `application_eligibility_decisions` (id, opportunity_id, learner_id, requirements_version, outcome [6-state CHECK], decided_at, decision_inputs jsonb), index `(learner_id, opportunity_id, decided_at DESC)`, `applied_jobs.eligibility_decision_id` column, RLS enabled + `GRANT SELECT,INSERT` only to `service_role` (no UPDATE/DELETE grant at all — append-only by grant, not just convention).
- Verified by reading the live trigger bodies (not assumed): `guard_job_learning_requirements` (`20261022132000_normalized_learning_requirements.sql:18-59`) only branches on `learning_requirements`/`learning_requirements_format`, unaffected by the 3 new columns. `purge_unused_learning_verifications()` (`20261022123000_learning_evidence_maintenance.sql:8-18`) only touches `job_application_verifications`/`applied_jobs.learning_verification_id`, never references the new table/column — confirmed untouched.
- **Not yet done:** actually running these migrations against the local/dev Supabase instance. Do this before testing Phase 3's apply-to-job changes against a real DB.

### Phase 2 — CODE COMPLETE AND VERIFIED (session 6, 2026-12-07)
Files created/modified in `lte` repo:
- **NEW** `lte/functions/lib/roleReadiness.ts` — extracted the Role Readiness formula + all its read policies out of `readiness/index.ts` into an exported `buildRoleReadinessDisplay(source, userId)`, verbatim (moved, not rewritten), returning `null` when the user has no active learning path. Reason for extracting rather than touching nothing: the new internal endpoint needed the exact same formula without becoming a *third* hand-copied implementation (the handoff's §3 already flagged it existing twice, in `readiness/index.ts` and `xp-engine.progress.ts::calculateReadinessInternal`).
- **MODIFIED** `lte/functions/api/v1/readiness/index.ts` — now just calls `buildRoleReadinessDisplay` and keeps its exact prior response shape/status codes (404 on no path, 200 with the same `ReadinessDisplay` payload otherwise). Verified against `lte/functions/api/v1/readiness/__tests__/readiness.test.ts`'s mock (it dispatches by table name only, not call order/count, so the refactor doesn't invalidate it) — **but this existing test has not actually been re-run since the refactor; confirm it still passes.**
- **Deliberately did NOT reuse** `xp-engine.progress.ts::calculateReadiness`/`calculateReadinessInternal` for the new internal endpoint: that function has side effects (it evaluates and awards readiness milestones) and is meant for the user-triggered, rate-limited (5/min) `POST /api/v1/readiness/calculate` action. Wiring it into a read path that fires on every opportunity-list render / apply attempt risked duplicate milestone/XP awards with no rate limiting. Flagged this reasoning so it isn't "fixed" by accident later.
- **NEW** `lte/functions/api/v1/internal/learning/readiness.ts` — new signed-HMAC internal endpoint (same `internalEndpoint` wrapper as `qualifications.ts`/`maintenance.ts`). Calls `buildRoleReadinessDisplay(qb, userId)`, returns `{schemaVersion:1, score, computedAt}` on success. Returns 503 `READINESS_UNAVAILABLE` on *both* "no active path" and any thrown error — **never a partial/warning 200**, per TSD.
- **NEW** `lte/functions/api/v1/internal/learning/gap-path.ts` — new signed-HMAC internal endpoint. Resolves current level: `role_capability_sequence` filtered by `capability_id` → gets candidate `role_sequence_id`s → `user_capabilities` filtered by `user_id` + those ids, most-recently-`updated_at` row's `current_level` (defaults to 0 if the learner has no row for this capability yet, i.e. never started it). Fetches `levels` for the capability where `status='published' AND is_active=true`, embedding `level_scale(level_no)`. Builds the contiguous `level_no` run from `currentLevel+1` to `requiredLevel`; any missing `level_no` in that run ⇒ `{hasPath:false, reason:'NO_APPROVED_PATH'}` (a normal 200, not an error — only an actual internal failure is 503 `GAP_PATH_UNAVAILABLE`). If already at/above the required level: `{hasPath:true, path:[]}`.
- **IMPORTANT DEVIATION FROM THE TSD'S LITERAL API CONTRACT TEXT — carry this into Phase 3:** the TSD's `api_contract` section wrote the `gap-path` request body as `{learnerId, capabilityId, requiredLevel}` and `readiness` as `{userId, learnerId}`. But `lte`'s actual tables (`learning_paths`, `user_capabilities`, `user_capability_level_progress`) are keyed **only** by `user_id` — there is no skillpassport `learner_id` column anywhere in `lte`'s schema, confirmed by reading `20260729093954_lte_9tables.sql` and `20260716092555_lte_learning_catalog.sql` directly. Every existing internal learning endpoint (`qualifications.ts`) already takes only `userId`, never `learnerId`, for exactly this reason. **Fix applied:** both new request schemas now require `userId` (the real lookup key) and accept `learnerId` only for the caller's own correlation/logging — it is validated but never used in any query. **When writing Phase 3's `learning-eligibility.ts` calls to these two new endpoints, pass `userId` (skillpassport's `user.id`), not just `learnerId` — matching how `readLearningSnapshot`/`learningServiceRequest` already call the existing `qualifications` endpoint today.**
- **MODIFIED** `lte/functions/schemas/learning.ts` — added `readinessRequestSchema`, `readinessResponseSchema`, `gapPathRequestSchema`, `gapPathStepSchema` (internal), `gapPathResponseSchema`.
- **MODIFIED** `lte/functions/shared/learningConfig.ts` — added 4 `LEARNING_MESSAGES` keys: `invalidReadinessRequest`, `readinessUnavailable`, `invalidGapPathRequest`, `gapPathUnavailable`.
- **NEW** `lte/functions/api/v1/internal/learning/__tests__/readiness.test.ts` — mocks `buildRoleReadinessDisplay` directly (not the raw DB), covers: success shape, no-active-path→503, thrown-error→503 (sanitized, no internals leaked), invalid-body→400, malformed-JSON→400, unsigned→401.
- **NEW** `lte/functions/api/v1/internal/learning/__tests__/gap-path.test.ts` — mocks `createServiceQueryGateway().read` with sequenced `mockResolvedValueOnce` calls, covers: already-at-required-level (short-circuits, no `levels` read), full contiguous path found, learner with no capability record yet (defaults to level 0), missing intermediate level → `NO_APPROVED_PATH`, thrown error → 503 sanitized, invalid body → 400, unsigned → 401.

**✅ RESOLVED (session 6, 2026-12-07):** Re-ran the exact command that was interrupted at end of session 5:
```
cd C:\Users\anand\OneDrive\Desktop\work\lte
npx vitest run functions/api/v1/internal/learning/__tests__/readiness.test.ts functions/api/v1/internal/learning/__tests__/gap-path.test.ts functions/api/v1/readiness/__tests__/readiness.test.ts
```
Result: **3 test files passed, 19 tests passed, 0 failed.** This includes the pre-existing `functions/api/v1/readiness/__tests__/readiness.test.ts`, confirming the `buildRoleReadinessDisplay` extraction in Phase 2 introduced no regression. **Phase 2 is now officially complete.**

**Not done yet / explicitly deferred:**
- Migrations from Phase 1 have not been run against any real database.
- Gap-path's `crossIndustrySuggestion` alt-path detail (TSD marks it optional) was not implemented — `hasPath:false` responses only ever include `reason`.
- Phases 3 (eligibility engine + apply-to-job API, with the userId-not-learnerId fix carried over), 4 (frontend), and 5 (SQL test extension, broader integration tests) have not been started.

**Next step when resumed:** Phase 2 is verified — ask the user to confirm before starting Phase 3 (extending `functions/lib/learning-eligibility.ts` and the `apply-to-job` branch in `functions/api/opportunities/index.ts`, with the fail-closed qualification stub per TSD open question Q1, and remembering the userId/learnerId fix above when wiring the two new `lte` internal endpoints in). Migrations from Phase 1 still need to be run against a real DB at some point before Phase 3's code can be tested end-to-end against live data — worth doing alongside or just before Phase 3.

---

## 12. Phase 3 in progress (session 7+) — current checkpoint, read this first

User approved starting Phase 3. Work this session, **none of it committed to git yet**.

---

## 12. Phase 3 in progress (session 7+) - current checkpoint, read this first

User approved starting Phase 3. Work this session, **none of it committed to git yet**.

### Design gap found and fixed: guard_learning_application trigger was not policy-aware
Before writing any Phase 3 app code, found that the live DB trigger `guard_learning_application` (enforced on every `applied_jobs` insert) unconditionally requires **every mandatory capability level** to be proof-verified eligible, with zero awareness of policy - so Open/Advisory could never actually let a learner with a mandatory capability gap apply, contradicting the TSD's decision matrix (which only works today for the *new* readiness/qualification checks, which have no trigger enforcement). Flagged to the user as a 3-way choice; **user chose: make the trigger policy-aware.**
Fix applied - amended (not re-created; Phase 1 migrations haven't been run yet, so this is a clean edit) `supabase/migrations/20270412000000_opportunity_eligibility_policy.sql`: `CREATE OR REPLACE FUNCTION public.guard_learning_application()` now only enforces the strict all-mandatory-eligible proof requirement when `job.application_policy='strict'`. Under open/advisory, a mandatory capability gap no longer blocks the DB insert; if a proof row was produced anyway, it's still recorded in `learning_snapshot` for audit parity with the strict path; if not, `learning_snapshot` records `{..., policyBypass: job.application_policy}` instead. Verified via direct read of the old trigger body before editing (both the original `20261022110000_learning_job_eligibility.sql` version and the `CREATE OR REPLACE` in `20261022132000_normalized_learning_requirements.sql`) - same logic, same shape, just gated on `application_policy`.

### functions/lib/learning-eligibility.ts - extended (code written, unit tests updated and passing)
- Added `readReadiness(env,userId,learnerId)` -> calls `/api/v1/internal/learning/readiness` with `{userId,learnerId}` (userId is the real key, matching Phase 2's lte schema); throws `LearningError('LEARNING_UNAVAILABLE',...,503)` on any failure, matching the TSD's "never a partial/warning result" rule for readiness.
- Added `readGapPath(env,userId,learnerId,capabilityId,requiredLevel)` -> calls `/api/v1/internal/learning/gap-path`; **never throws** - on any failure returns `{hasPath:false,reason:'GAP_PATH_UNAVAILABLE'}`, since this is purely informational display content (gap-to-course link) and must never block an apply decision.
- Added `evaluateQualifications(requirements)` - fail-closed per open question Q1: every configured `qualification_requirements` entry always evaluates to `status:'missing'`, never silently satisfied.
- Added private `evaluateEligibility(db,env,userId,learnerId,job)` - the core orchestration implementing the TSD's `business_logic.execution_flow`/decision matrix end-to-end: runs the capability snapshot, equivalents, and (if `job.min_readiness_score` is set) readiness reads **in parallel** via `Promise.allSettled` (risk R1 mitigation); maps any upstream failure or an `'unknown'` mandatory-level state to `outcome:'temporarily_unavailable'` (policy-independent, blocks under every policy, exactly mirroring the pre-existing fail-closed throw); otherwise classifies mandatory capability gaps as "missing evidence" vs "pending reviewer evidence" (via each matched snapshot level's `evidence.length`) to distinguish the `blocked`/`not_eligible` family from `pending_evaluation`; attaches gap-to-course links (via `readGapPath`) for every remediable mandatory gap; and resolves one of the 6 outcomes + policy-gated `canApply` + (when blocked) the specific error code (`NOT_ELIGIBLE_BLOCKED` 403 / `QUALIFICATION_NOT_MET` 403 / `READINESS_BELOW_THRESHOLD` 409 / `REQUIRED_LEVEL_NOT_APPROVED` 403 kept only for "legacy mode" - a job with no readiness/qualification configured at all, preserving the exact old error code for the regression test).
- Rewrote `verifyLearningApplication(db,env,userId,learnerId,job)`: early-returns `{learningVerificationId:null,eligibilityDecisionId:null}` immediately (no DB writes at all) when the job has absolutely nothing configured (no `learning_requirements`, no `min_readiness_score`, empty `qualification_requirements`) - preserves today's exact behaviour/signature for the vast majority of existing jobs untouched by this feature. Otherwise calls `evaluateEligibility`, **always** inserts one row into `application_eligibility_decisions` (append-only, correctness-critical per FR-014/020/025 and risk R4 - an insert failure here is a hard 503, never swallowed), then throws if `!canApply`, else writes the existing `job_application_verifications` proof-slip **only** when the outcome is `eligible`/`partially_eligible` **and** the job actually has capability `learning_requirements` (matches the trigger's strict-policy branch exactly; under open/advisory with a mandatory gap, no proof row is written and the trigger's new policy-bypass branch handles that cleanly).
- Changed `verifyLearningApplication`'s return type from `string | null` to a new exported `LearningApplicationVerification { learningVerificationId: string | null; eligibilityDecisionId: string | null }` - needed because `applied_jobs.eligibility_decision_id` (Phase 1 schema) must be populated from the caller.
- Updated `functions/__tests__/lib/learning-eligibility.test.ts` for the new return shape and the fact that a decision row is now written even on a blocked/failing attempt (the old assertion `expect(database.insert).not.toHaveBeenCalled()` was wrong under the new design since the decision insert always fires first). **Ran `npx vitest run functions/__tests__/lib/learning-eligibility.test.ts` - 24/24 passed** (note: this file's first run in a session sometimes throws a spurious "Vitest failed to find the runner" error on Windows - this is a known transient glitch in this environment, not a real failure; a second run always passes cleanly, confirmed 3 times).

### functions/api/opportunities/index.ts - updated
- `apply-to-job`'s `findOpportunityById` select list now includes `application_policy,min_readiness_score,qualification_requirements` (previously missing - Phase 3's eligibility code needs them on the `job` object).
- Updated the `verifyLearningApplication` call site for the new `LearningApplicationVerification` return shape; the `applied_jobs` insert now also sets `eligibility_decision_id` when present, alongside the existing `learning_verification_id`. Import line updated to bring in `type LearningApplicationVerification`.

### Verification run this session
- `functions/__tests__/lib/learning-eligibility.test.ts`: **24/24 pass** (after updating 3 assertions for the new return shape/decision-always-written behaviour).
- `functions/__tests__/api/recommendation-surfaces.test.ts` (touches `apply-to-job` indirectly): **23/23 pass**, no regression.
- `npx tsc --noEmit -p tsconfig.functions.json`: the only errors reported are **pre-existing**, in unrelated code (`getInterviewLearnerUserIds` unused var, 4x implicit-any index errors on an unrelated stats object) - confirmed pre-existing by checking line numbers aren't near anything touched this session.
- `functions/__tests__/application-resume-api.test.ts` **fails 4/4 - confirmed PRE-EXISTING, NOT a Phase 3 regression.** Verified by `git stash`-ing all Phase 3 changes and re-running: identical 4/4 failure with the exact same assertions (expected 400/403/200, got 503) on unmodified `main`. Root cause not yet investigated (not in scope for Phase 3) - likely this test's `lib/supabase` mock is missing something the real `requireSubscriptionAccess` call (added by a prior, unrelated commit `41c2ffc20`) now needs; flag to the user or fix separately, don't assume Phase 3 broke it.

### Not done yet
- **Nothing from this session has been committed to git.** `git status` shows `functions/api/opportunities/index.ts`, `functions/lib/learning-eligibility.ts`, `functions/__tests__/lib/learning-eligibility.test.ts`, and `supabase/migrations/20270412000000_opportunity_eligibility_policy.sql` all modified/untracked.
- Migrations (Phase 1, including this session's trigger fix) still not run against any real DB.
- No integration test written yet for the Strict/Open policy matrix end-to-end (TSD `testing_plan.integration_tests` - "Strict policy blocks a below-level learner", "Open policy allows the same below-level learner through", "Purge job does not remove decision history") - only the pre-existing unit test file was updated, not extended with new scenarios for readiness/qualification/policy branching yet.
- Phase 4 (frontend: `LearningEligibilityPanel.tsx` 6-state UI, card CTA swap, `navigateToLTE` deep link with gap-path info) and Phase 5 (broader tests) not started.

**Next step when resumed (superseded by §13 below - read that instead, kept here for history):**
1. ~~Decide whether to run the Phase 1 migrations...~~ DONE, see §13.
2. Write the TSD's specified new unit tests (full outcome-matrix test, `temporarily_unavailable`-overrides-policy test) and integration tests (strict-blocks / open-allows / purge-job-preserves-history) - these were *not* added this session, only the pre-existing test file's 3 assertions were adjusted to match the new return shape.
3. Once Phase 3 is verified, move to Phase 4 (frontend) per the TSD's `impact_analysis` list, or ask the user if they'd like to commit Phase 3 first.
4. The pre-existing `application-resume-api.test.ts` 4/4 failure is unrelated technical debt - mention it to the user but don't block Phase 3 on fixing it unless asked.

---

## 13. Phase 1 migrations applied locally + manual smoke test + grant-gap fix (session 8) - read this first

**Migrations are now actually applied against the local Supabase DB** (Docker, `supabase_db_skillpassport` container, `postgresql://postgres:postgres@127.0.0.1:54322/postgres`). Confirmed by direct inspection (`docker exec supabase_db_skillpassport psql ...`, not assumed):
- `opportunities.application_policy` (text, CHECK `open/advisory/strict`, default `strict`), `min_readiness_score` (numeric, CHECK 0-100), `qualification_requirements` (jsonb, CHECK array) - all present with correct constraints.
- `application_eligibility_decisions` - present, correct columns, 6-state outcome CHECK, `(learner_id,opportunity_id,decided_at DESC)` index, FKs to `learners`/`opportunities`, RLS enabled.
- `applied_jobs.eligibility_decision_id` - present, FK to the new table.
- The policy-aware `guard_learning_application()` trigger fix (from §12) is live in the DB.
- **Phase 1 is now fully done: written, applied, and verified** - not just written.

**Manual smoke test performed directly against Postgres** (bypassing the app layer - `docker exec ... psql -f`, wrapped in `BEGIN;...ROLLBACK;` so no test data persisted). Cloned "Operations Manager" into 3 throwaway opportunities (strict/open/advisory), each with one mandatory capability requirement (a synthetic `job_learning_catalog` row inserted in the same transaction), then tried applying as a real learner with **no verification proof**:
- **Strict** -> blocked, `LEARNING_VERIFICATION_REQUIRED` exception. Correct, matches pre-existing behavior.
- **Open** -> application succeeded, `applied_jobs.learning_snapshot` recorded `{"policyBypass":"open",...}`. Correct.
- **Advisory** -> application succeeded, `learning_snapshot` recorded `{"policyBypass":"advisory",...}`. Correct.
- **This confirms the §12 trigger fix works correctly against a real database**, not just in the migration file's logic as read.

**Real gap found and fixed by the smoke test - `application_eligibility_decisions` was NOT actually append-only despite the migration's own comment claiming so:**
- The migration only ever had `GRANT SELECT,INSERT ... TO service_role`, no explicit REVOKE of UPDATE/DELETE first.
- Checked live grants (`information_schema.role_table_grants`) after applying: `service_role` actually had `INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER` - full privileges, not append-only at all.
- Root cause (confirmed via `pg_default_acl`): this Supabase instance has `ALTER DEFAULT PRIVILEGES` set so `postgres`/`supabase_admin` auto-grant `service_role` **ALL** privileges on every new table created in `public`, which silently overrides a grant-only statement that never revokes first. This is standard Supabase project behavior, not something specific to this migration - any future `CREATE TABLE` + narrow `GRANT` in this codebase has the same latent gap unless it also explicitly `REVOKE`s.
- **Fix applied:** added `REVOKE UPDATE,DELETE,TRUNCATE ON public.application_eligibility_decisions FROM service_role;` to `supabase/migrations/20270412000001_application_eligibility_decisions.sql`, right after the `GRANT SELECT,INSERT` line, with a comment explaining why it's needed.
- **Re-applied directly against the running local DB** (`docker exec ... psql -c "REVOKE UPDATE,DELETE,TRUNCATE ON public.application_eligibility_decisions FROM service_role;"`) and reconfirmed live grants are now `INSERT,SELECT,REFERENCES,TRIGGER` only - no UPDATE/DELETE/TRUNCATE. The table is genuinely append-only by grant now, not just by convention.
- **Not yet done:** this fix has only been applied as a live `REVOKE` against the local DB and as an edit to the migration file on disk - the migration file edit itself has not been committed to git (still part of the same uncommitted Phase 1/3 changeset).

### Current overall state
- `git status` (skillpassport repo): modified - `functions/api/opportunities/index.ts`, `functions/lib/learning-eligibility.ts`, `functions/__tests__/lib/learning-eligibility.test.ts`; untracked - `supabase/migrations/20270412000000_opportunity_eligibility_policy.sql`, `supabase/migrations/20270412000001_application_eligibility_decisions.sql` (now includes the REVOKE fix), `TSD-learner-opportunities-lte-eligibility.yml`, `docs/SESSION_HANDOFF.md`. **Still nothing committed.**
- Local DB now has both migrations applied, including the REVOKE fix and the §12 trigger amendment.

**Next step when resumed (superseded by §14 below - read that instead, kept here for history):**
1. ~~Write the TSD's specified new unit tests...~~ DONE, see §14.
2. ~~Write the 3 integration tests...~~ DONE, see §14.
3. Once Phase 3 is verified, move to Phase 4 (frontend) per the TSD's `impact_analysis` list, or ask the user if they'd like to commit Phase 3 (+ this session's grant fix) first.
4. The pre-existing `application-resume-api.test.ts` 4/4 failure is unrelated technical debt - mention it to the user but don't block Phase 3 on fixing it unless asked.
5. Worth a one-line codebase-wide note for later: since `ALTER DEFAULT PRIVILEGES` auto-grants `service_role` ALL on new `public` tables, any future migration that wants a narrower grant on a new table must explicitly `REVOKE` first, not just `GRANT` the subset it wants.

---

## 14. Missing Phase 3 tests written and verified (session 9) - read this first

Wrote and verified every test item §13's "Next step" flagged as missing. **Phase 3 is now fully tested, not just code-complete.**

### Unit tests - `functions/__tests__/lib/learning-eligibility.test.ts`
Added a new `describe('full outcome matrix — readiness + qualifications + policy ...')` block (10 new tests, via a small `routedFetch` helper that dispatches the shared `fetch` mock by URL pathname to `/qualifications`, `/readiness`, or `/gap-path` responses, since the 3 scenarios need different upstream responses in the same test run - the pre-existing tests only ever needed one upstream response at a time):
- `eligible` - mandatory level approved, no readiness/qualification gate.
- `partially_eligible` - mandatory level approved, a preferred (non-mandatory) level unmet.
- `not_eligible` - open policy, mandatory gap with zero evidence (lets the learner through, no proof slip written).
- `pending_evaluation` - advisory policy, mandatory gap but reviewer evidence already submitted.
- `blocked` (same pending-evidence gap as above, but strict policy) - `NOT_ELIGIBLE_BLOCKED`/403.
- `blocked` - mandatory level approved, but a configured qualification requirement is unmet (fail-closed Q1 stub) - `QUALIFICATION_NOT_MET`/403.
- `blocked` - mandatory level approved, but Role Readiness (50) is below the job's `min_readiness_score` (70) - `READINESS_BELOW_THRESHOLD`/409.
- `temporarily_unavailable` overrides policy - `it.each(['strict','open','advisory'])`: an upstream capability-snapshot failure (simulated via a thrown error on the `/qualifications` route) always produces `temporarily_unavailable`/503 regardless of policy, proving the TSD's "policy-independent, fails closed before policy is even consulted" rule for real, across all 3 policies in one parametrized test.
- Each case asserts both the thrown/resolved result from `verifyLearningApplication` **and** the actual `outcome` written to the first `application_eligibility_decisions` insert call, so the decision-history row is verified too, not just the thrown error.
- **Verified: `npx vitest run functions/__tests__/lib/learning-eligibility.test.ts` → 34/34 pass** (24 pre-existing + 10 new). Also re-ran `functions/__tests__/api/recommendation-surfaces.test.ts` → still 23/23, no regression from the new tests.

### Integration tests - new file `supabase/tests/application_eligibility_policy.sql`
Modeled directly on the existing `supabase/tests/learning_job_eligibility.sql` pattern (`BEGIN; DO $$ ... fixtures ... RAISE EXCEPTION 'FAIL: ...' on any violated assertion ... RAISE NOTICE 'PASS: ...'; END $$; ROLLBACK;` - nothing ever committed). Creates one fixture learner + two fixture opportunities (one `strict`, one `open`, same mandatory capability requirement, learner has no verification proof for either):
1. **Strict policy blocks a below-level learner** - direct `applied_jobs` insert raises `insufficient_privilege` (`LEARNING_VERIFICATION_REQUIRED`), and confirms no `applied_jobs` row was left behind.
2. **Open policy allows the same below-level learner through** - insert succeeds, and `learning_snapshot->>'policyBypass'='open'` is asserted (not just "didn't throw" - checks the actual bypass marker §12's trigger fix is supposed to write).
3. **Purge job does not remove decision history** - inserts an `application_eligibility_decisions` row dated 400 days old and never linked to any `applied_jobs` row (the exact shape a real `blocked` decision has), runs `purge_unused_learning_verifications()`, and asserts the row still exists.
4. A bonus companion assertion to (3): re-checks `service_role`'s live grants on `application_eligibility_decisions` are exactly `INSERT,REFERENCES,SELECT,TRIGGER` (no UPDATE/DELETE/TRUNCATE) - regression-proofs the §13 grant fix directly in the same integration run, not just as a one-off manual check.
- **Verified by actually running it** against the local DB: `docker cp` the file into the `supabase_db_skillpassport` container, `MSYS_NO_PATHCONV=1 docker exec supabase_db_skillpassport psql -U postgres -d postgres -f /tmp/application_eligibility_policy.sql` → `NOTICE: PASS: ...`, transaction rolled back, no fixture data left behind.
- Note for whoever runs this file again on Windows+Git Bash: `docker cp`/`docker exec` need `MSYS_NO_PATHCONV=1` and a relative source path (`cd` into the file's directory first) - Git Bash's automatic POSIX-path translation otherwise mangles both the `docker cp` source path and the `-f /tmp/...` argument to `psql` inside `docker exec`. Already worked around once in §13's manual smoke test; codified here so it isn't re-discovered from scratch next time.

### Current overall state
- **Phase 3 is now code-complete AND fully tested** (unit + integration), on top of Phase 1 being applied+verified and Phase 2 being code-complete+verified. Nothing from any phase has been committed to git yet.
- `git status` (skillpassport repo) now additionally shows `supabase/tests/application_eligibility_policy.sql` as a new untracked file, alongside everything listed in §13.

**Next step when resumed (superseded by §15 below — read that instead, kept here for history):**
1. ~~Ask the user whether to commit everything now...~~ User said: skip committing, move straight to Phase 4, commit everything together at the end. See §15.
2. Phase 4 (frontend) — IN PROGRESS, see §15 for exact file-by-file state.
3. The pre-existing `application-resume-api.test.ts` 4/4 failure remains unrelated technical debt, still unfixed, still not blocking.

---

## 15. Phase 4 (frontend) — IN PROGRESS, interrupted mid-edit (session 10) — READ THIS FIRST

**Why this checkpoint exists:** the user asked mid-task to write this handoff *right now*, in the middle of one `edit_version`-style tool call that was interrupted (see "exact interruption point" below). Nothing was lost — the interrupted edit actually completed on disk (verified via `git diff` immediately after) — but the next session must pick up from the precise unfinished point described below, not re-derive it. **Nothing from any phase has been committed to git yet** — user explicitly asked to hold all commits until every phase is done and verified end-to-end.

### User's Phase 4 request, verbatim intent
Implement Phase 4 per the TSD (`TSD-learner-opportunities-lte-eligibility.yml`):
1. Recruiter builder (`RequisitionDialogs.tsx`/`LearningRequirementsEditor.tsx`): `application_policy` selector (open/advisory/strict, default strict) + `min_readiness_score` input (0-100, optional), qualification fields hidden/disabled until Q1 resolved.
2. Learner eligibility UI (`LearningEligibilityPanel.tsx` & `Opportunities.jsx`/`OpportunityCard.jsx`/`OpportunityPreview.jsx`): render the 6 outcomes, show specific gap-to-course recommendations, replace "Apply Now" with "Start Course" when `policy='strict'` and `outcome='blocked'`.
3. Deep-linking (`navigateToLTE.ts` & LTE return banner "if scoped"): pass the specific missing course/level id into the `next` SSO param.
User also asked for a summary of frontend files updated and to run the existing frontend/UI tests once done — **neither has happened yet**, tests have not been run at all this session.

### Key design decision made this session (read before touching anything below)
The TSD's `evaluateEligibility()` (full 6-outcome engine: mandatory levels + Role Readiness + qualifications + policy) only ever runs **at actual apply time**, inside `verifyLearningApplication` (Phase 3, already verified) — it is never safe to call per-job on every opportunity-list render, because each call makes LTE HMAC round trips (readiness, gap-path per gap) that would turn a list of N jobs into N extra LTE calls on every page load. There is no dedicated "preview eligibility" endpoint in the TSD for list/card display.
**Decision:** for list/card display only (not the real apply-time decision, which is untouched and still fully authoritative), cheaply **reclassify** the existing 4-state `evaluateLearning()` result into the TSD's 6-state vocabulary using only data already on the job row (`application_policy`) — no new network calls. This means the on-card `blocked` vs `not_eligible` distinction at display time only reflects the **mandatory-capability-gap** signal (today's existing check) plus the job's policy column; it does **not** reflect Role Readiness or qualification gates at display time (those still only become `blocked`/`not_eligible` for real once the learner actually clicks Apply and `verifyLearningApplication` runs the full engine). **This is a deliberate, documented scoping simplification, not an oversight** — flag it to the user explicitly when reporting Phase 4's summary, since it's the one place this implementation diverges from a literal reading of "render the 6 eligibility outcomes" (it renders all 6, but the mandatory-gap ones are display-approximated; readiness/qualification-caused blocks only surface at actual apply time, same as today's `canApply===false` behavior already did).
Implemented as `deriveDisplayOutcome(state, policy)` + `decorateOutcome(job, result)` inside `functions/lib/learning-eligibility.ts`'s `learningDecisions()` (see below) — pure, no extra I/O.

### Files fully done and self-consistent (safe to leave as-is)
- **`functions/lib/learning-eligibility.ts`** — added `deriveDisplayOutcome()` + `decorateOutcome()` helpers; `learningDecisions()` now attaches `outcome` (6-state), `applicationPolicy`, and `firstGapRequirement` (`{levelId, levelNumber, capabilityName, title}` of the first unmet mandatory requirement, or `null`) onto `job.learning_eligibility`, for every learner-facing GET (`decorateLearningForActor`/single-opportunity GET/list GET). The catch-fallback and the no-learner-profile fallback both now also set `outcome:'temporarily_unavailable'` for consistency. **Not yet unit-tested** — no new test added for `deriveDisplayOutcome`/`decorateOutcome` themselves (the existing `learning-eligibility.test.ts` Phase-3 tests don't exercise this path since they call `verifyLearningApplication`/`evaluateLearning` directly, not `learningDecisions`).
- **`functions/lib/job-recommendations.ts`** — added `application_policy` to the `JOB_FIELDS` select-list constant, so the learner-facing GET (list + single) and `recommendableJobs` both include it on every job row (needed so `decorateOutcome` can read `job.application_policy`). No test asserts the exact `JOB_FIELDS` string (confirmed via grep), so this is safe.
- **`src/features/auth/lib/navigateToLTE.ts`** — now takes an optional `next?: string` and forwards it to `generateLteCode(next)` (which already supported a `next` param end-to-end, just never received one). No existing test file for this function (confirmed via grep).
- **`src/features/opportunities/lib/gapToCourse.ts`** (NEW) — `buildLteNextPath(gap)` builds `/courses/:slugified-capability-name/levels/:levelId` from a `firstGapRequirement`-shaped object (slugifies `capabilityName` client-side since skillpassport's learning-requirement snapshot has no lte capability *slug*, only `capabilityName`/`levelId` — confirmed by reading `lte/src/pages/level-modules/ui/LevelModulesPage.tsx:52-60`, whose `LevelModulesPage` self-heals a wrong/placeholder `capabilitySlug` once it resolves the real course from `levelId`, so an approximate slug here is sufficient, not a correctness requirement); `startCourseForGap(gap)` calls `navigateToLTE(buildLteNextPath(gap))`. This is the one shared place both the card/preview "Start Course" button and the detail panel's CTA call into, so there's exactly one implementation of "how do we build the next path," not two.
- **`src/features/opportunities/lib/presentation.ts`** — `applicationState()` now returns an `action` field (`'applied'|'applying'|'disabled'|'start_course'|'apply'`) alongside the existing `disabled`/`label`, and branches on `job.learning_eligibility.outcome`: `temporarily_unavailable` → disabled with a distinct label; `blocked` → **not disabled**, `action:'start_course'`, label `'Start Course'`; anything else falls through to the pre-existing `canApply===false` → disabled("Requirements not met") → default Apply Now chain, unchanged. **Verified by updating/extending `src/features/opportunities/lib/__tests__/opportunity-presentation.test.ts`** (one pre-existing `toEqual` assertion needed an `action` key added since `toEqual` is exact-shape; added 3 new tests for the blocked/not_eligible+pending_evaluation/temporarily_unavailable branches) — **not yet run this session, see "Verification not yet run" below.**
- **`src/features/opportunities/ui/LearningEligibilityPanel.tsx`** — now reads `job.learning_eligibility.outcome` (new) when present, and renders new outcome-specific copy + (for `outcome==='blocked'` with a `firstGapRequirement`) a real "Start [Capability] · Level [N] — [Title]" button calling `startCourseForGap(gap)`, replacing the old always-generic "Continue learning" link for that one case only (other cases still show the existing generic links, since the TSD only requires a *specific* course/level link for the gap-closing case itself). **Critical compatibility point already handled:** when `outcome` is absent (jobs whose `learning_eligibility` was computed by older code, or the existing test's hand-built job props), it falls through to the *exact* original state-based rendering logic unchanged — verified by re-reading the existing `src/features/opportunities/ui/__tests__/learning-ui.test.tsx` test at line 57 (`'keeps AI approval and unavailable verification labels distinct'`), which builds `job.learning_eligibility` by hand with no `outcome` key and must keep passing untouched. **Not yet run this session.**
- **`src/widgets/learner-dashboard/ui/OpportunityPreview.jsx`** — imports `startCourseForGap`; `startApplication()` now branches first on `state.action==='start_course'` (calls `startCourseForGap(opportunity.learning_eligibility?.firstGapRequirement)` and returns immediately, skipping the apply-confirmation-dialog flow entirely) before falling through to the original disabled/profile/access/confirm-dialog logic unchanged; the footer Apply button's label chain gets one new branch so it shows `state.label` ("Start Course") instead of the hardcoded `'Apply Now'` literal when not disabled and `state.action==='start_course'`. **Not yet run against any test** — there is no existing dedicated test file for `OpportunityPreview.jsx`'s apply button beyond whatever `ResumeApplicationFlow.test.tsx` covers (not yet checked this session whether that file exercises this exact code path - **check this before considering Phase 4 UI done**).
- **`src/pages/recruiter/Requisitions.tsx`** — `Opportunity` interface gained `application_policy?: 'open'|'advisory'|'strict'`, `min_readiness_score?: number|null`, `qualification_requirements?: unknown[]`.
- **`src/pages/recruiter/components/RequisitionDialogs.tsx`** — **state/payload wiring done, visible form fields NOT yet added (see "exact interruption point" below).** So far: `initialValues()` seeds `application_policy` (defaults to `'strict'` string, matching the DB default) and `min_readiness_score` (empty string when null, else the stringified number) into the form's `values` state; `submit()` now parses `min_readiness_score` to `number|null`, validates it's within 0-100 (`showError('Minimum readiness score must be between 0 and 100.')` if not), and includes `min_readiness_score` in the payload sent to `onSuccess` (`application_policy` is already included automatically, since it's now a key of `values` and the payload spreads `Object.entries(values).map(...).trim()` over every `values` key). **No backend whitelist exists for `create-opportunity`/`update-opportunity`** (confirmed by reading `functions/api/opportunities/index.ts` — the `opportunity`/`updates` object is inserted/updated as-is; DB `CHECK` constraints on `application_policy`/`min_readiness_score` are the only server-side validation), so once the visible fields exist and are wired into `values`, no backend change is needed to make them actually persist.

### Exact interruption point — resume here first
I was mid-edit of `src/pages/recruiter/components/RequisitionDialogs.tsx`'s `submit()` function (the tool call was interrupted by the user, but **the edit itself did complete and is on disk** — confirmed immediately via `git diff`, shown above in "state/payload wiring done"). What is **still missing** in this same file, not yet started:
1. **No visible form field for `application_policy` or `min_readiness_score` exists yet.** The `field()` helper (used for every other input in `RequisitionForm`, around line 116 of the file) needs two more calls added into the JSX, near the existing `{field('status', ...)}` / `{field('deadline', ...)}` grid (around where `<LearningRequirementsEditor .../>` is rendered, line ~155): one `{field('application_policy', 'Application policy', { choices: [['strict','Strict — blocks Apply until all requirements are met'], ['advisory','Advisory — lets the learner apply with an explicit non-generic notice'], ['open','Open — lets the learner apply, shows the gap as informational']] })}`, and one `{field('min_readiness_score', 'Minimum Role Readiness score (optional)', { type: 'number', placeholder: 'e.g., 70', hint: 'Leave blank for no readiness gate (today\'s default behaviour).' })}`. The generic `field()` renderer already supports both `choices` (select) and `type:'number'` (number input) - no new rendering logic needed, just two more calls.
2. **Qualification fields:** the user explicitly asked these be "hidden/disabled until Q1 is resolved" — **not started at all.** Add a small disabled/greyed-out placeholder section (e.g. a `<div>` with a tooltip/caption like "Non-learning qualifications (education, work authorization, experience) — coming soon, pending a data-ownership decision (TSD open question Q1)") near the policy/readiness fields, with no functional input (or a disabled checkbox/input that does nothing), so the recruiter sees the feature exists but can't configure it yet. This satisfies "hidden/disabled," not "entirely absent," matching the literal request.
3. **Decide where in the JSX these fields go** — natural placement is right before or after `<LearningRequirementsEditor value={learningRequirements} onChange={setLearningRequirements} disabled={busy} onPendingChange={setLearningPending}/>` (line ~155), since they're opportunity-level eligibility settings adjacent to the per-level requirement rows, even though they're rendered via the generic `field()` helper directly in `RequisitionDialogs.tsx` rather than inside `LearningRequirementsEditor.tsx` itself — **this was a deliberate scoping choice already made this session** (policy/readiness are opportunity-level, not per-requirement-row, so adding them to `RequisitionDialogs.tsx` directly avoids changing `LearningRequirementsEditor.tsx`'s prop contract at all; mention this choice when reporting the Phase 4 summary to the user, since their request named both files).
4. **`RequisitionDetails` (read-only view, same file, ~line 176-208)** has not been touched — it shows `job.learning_requirements` today but not `job.application_policy`/`min_readiness_score`. Consider adding a read-only display line for these two fields in the `details` array (~line 181-187) for symmetry, though the user didn't explicitly ask for this — low priority, do the editable form first.

### Not started at all
- **`src/widgets/learner-dashboard/ui/OpportunityCard.jsx`** — the user's request named this file explicitly. No change made yet. The actual *behavior* swap (start_course vs apply) does NOT need changes here, because the card's `onApply` prop is wired by the parent (`Opportunities.jsx`'s `requestApplication()`) to just select the job and set `applicationRequest`, which `OpportunityPreview.jsx`'s own effect picks up and calls `startApplication()` on — so the already-done `OpportunityPreview.jsx` branch handles the actual redirect regardless of whether the click originated from the card or the preview panel. What's still arguably missing in `OpportunityCard.jsx` itself: a **visually distinct icon** for the Start Course state (currently it always renders the generic `ArrowUpRight` icon next to `state.label`, regardless of `state.action`) — cosmetic, not wired yet. Check `state.action==='start_course'` at `OpportunityCard.jsx` line ~176-191 (the `onApply` button block) and consider swapping to a `GraduationCap` icon (already imported elsewhere in this codebase, e.g. `LearningRequirementsEditor.tsx`) for that case.
- **`src/pages/learner/Opportunities.jsx`** — the user named this file explicitly too. No change made, and on inspection this session, **none was actually needed**: `Opportunities.jsx` doesn't render the Apply button itself (it delegates to `OpportunityCard`/`OpportunityListItem`/`OpportunityPreview`, confirmed by reading the file), so the real wiring lives in those three files + `presentation.ts`, already covered above. Flag this to the user as a finding, not an omission: the file was in-scope to *check*, and the check concluded no edit was required there.
- **LTE return-banner/link** — user's request said "if scoped"; the TSD explicitly marks this out of scope (open question Q3, non-blocking, "separate follow-up TSD"). **Correctly not touched**, matches the TSD.
- **Unit test for `deriveDisplayOutcome`/`decorateOutcome`** in `functions/lib/learning-eligibility.ts` — not written. Should probably be added to `functions/__tests__/lib/learning-eligibility.test.ts` alongside the Phase 3 outcome-matrix tests, since this is new logic with real branching (unknown→temporarily_unavailable, eligible/requirements_unspecified→eligible, not_yet_eligible→blocked-if-strict-else-not_eligible).

### Verification NOT yet run this session — do this before reporting Phase 4 done
None of the following has been run yet. Run all of them before telling the user Phase 4 is complete (the user explicitly asked for this as part of the original request):
1. `cd skillpassport && npx vitest run src/features/opportunities/lib/__tests__/opportunity-presentation.test.ts` — exercises the `presentation.ts` changes + the 3 new tests added this session.
2. `npx vitest run src/features/opportunities/ui/__tests__/learning-ui.test.tsx` — exercises `LearningEligibilityPanel.tsx` (must confirm the existing AI/unavailable-label test at line 57 still passes unmodified) and `RequisitionDialogs.tsx`'s `RequisitionForm` (must confirm the existing "blocks requisition save while a multi-capability draft remains unfinished" test at line 46-48 still passes once the new policy/readiness fields exist in the form).
3. Search for and run whatever test(s) cover `OpportunityPreview.jsx`'s apply button / `OpportunityCard.jsx` (check `ResumeApplicationFlow.test.tsx` and any other `*.test.jsx` under `src/widgets/learner-dashboard/` — not yet identified which, if any, actually render these two components directly).
4. `npx tsc --noEmit -p tsconfig.app.json` (or whatever the frontend's TS project config is called — not yet confirmed; Phase 3 used `tsconfig.functions.json` for the backend, the frontend may have a separate one) to catch any type error from the `Opportunity`/`PresentedJob`/`applicationState` interface changes.
5. Any broader opportunities-related test file not listed above that might assert on `applicationState`'s exact return shape via `toEqual` elsewhere (grep for `applicationState(` across `src` beyond the two files already checked, to be safe).

**Next step when resumed, in order:** ~~all 6 original items~~ **DONE — see §16 below.**

---

## 16. Phase 4 (frontend) — COMPLETE AND VERIFIED (session 11) — read this first

Finished every item §15 left open, in order, then verified. **Phase 4 is now code-complete and tested. Nothing from any phase (1-4) has been committed to git yet** — still holding per the user's own instruction to commit everything together at the end.

### Completed this session
1. **`RequisitionDialogs.tsx`** — added the two visible `field()` calls (`application_policy` select with the 3 policy choices + descriptions; `min_readiness_score` number input with hint text) and a disabled/greyed-out qualification placeholder (`<input type="checkbox" disabled>` + explanatory caption referencing TSD open question Q1), all inside a new "Eligibility & application policy" subsection placed right after `<LearningRequirementsEditor/>`, per §15's planned placement. Also added a read-only display of `application_policy`/`min_readiness_score` to `RequisitionDetails`'s `details` array (the low-priority §15 item 4) for symmetry.
2. **`OpportunityCard.jsx`** — imported `GraduationCap` from `lucide-react`; the Apply button's trailing icon now renders `GraduationCap` instead of `ArrowUpRight` when `state.action==='start_course'`.
3. **New unit tests** — added `describe('display-time outcome decoration (learningDecisions -> deriveDisplayOutcome/decorateOutcome)')` to `functions/__tests__/lib/learning-eligibility.test.ts` (5 new tests, via the existing exported `learningDecisions` entry point since the two helpers themselves aren't exported): eligible mandatory level -> `outcome:'eligible'`, `firstGapRequirement:null`; mandatory gap under `strict` -> `outcome:'blocked'` + exact gap object; the same gap under `open` -> `outcome:'not_eligible'`; missing `application_policy` on the job row defaults the decoration to `strict`; an upstream failure decorates as `temporarily_unavailable` regardless of policy (matches the pre-existing catch-fallback, which intentionally has no `applicationPolicy`/`firstGapRequirement` keys).

### Verification run this session (all passing)
- `functions/__tests__/lib/learning-eligibility.test.ts`: **39/39 pass** (34 prior + 5 new).
- `src/features/opportunities/lib/__tests__/opportunity-presentation.test.ts`: **15/15 pass**.
- `src/features/opportunities/ui/__tests__/learning-ui.test.tsx`: **9/9 pass** (confirms the pre-existing no-`outcome`-key fallback rendering path, line 57, still passes unmodified).
- `src/pages/recruiter/components/__tests__/RequisitionDialogs.test.tsx`: **13/13 pass** (confirms the pre-existing multi-capability-draft-blocks-save test, lines 46-48, still passes with the new fields present).
- Broader sweep for anything touching `OpportunityPreview.jsx`/`OpportunityCard.jsx`/`applicationState`: `externalApplication.test.tsx`, `saved-job-application.test.tsx`, `opportunities-ux.test.tsx`, `Opportunities.test.tsx`, `SavedJobs.resume-review.test.tsx`, `ResumeApplicationFlow.test.tsx` — **77/79 pass**; the 2 failures are in `opportunities-ux.test.tsx` (`getByLabelText('Minimum')` for the salary filter — unrelated to this feature) and **confirmed pre-existing via `git stash`**: identical 2/2 failure on unmodified `main`.
- `grep -n "applicationState("` across `src`: only `opportunity-presentation.test.ts` asserts on the exact return shape via `toEqual`/`toMatchObject`, and it's already updated and passing; the other 4 call sites (`Opportunities.jsx`, `OpportunityCard.jsx`, `OpportunityPreview.jsx`, `RecommendedJobs.jsx`) only read `.label`/`.disabled`/`.action`, no shape-locking assertions at risk.
- `npx tsc --noEmit -p tsconfig.app.json` on the **current branch (unmodified, before this session's changes)** produces **108,677 lines** of pre-existing errors, overwhelmingly the same `Property 'className' does not exist on type 'DetailedHTMLProps<...>'` pattern repeated across dozens of files this session never touched (`ProfileSection.tsx`, `CareerPreferencesTab.tsx`, `RecruiterDashboardWidget.tsx`, `OpportunitiesCard.tsx`, `widgets/message-modal`, etc.) plus unrelated `sso-worker` library-target errors — confirmed via `git stash`/`git stash pop` that this is the real baseline, not something this session introduced. **This `tsc --noEmit -p tsconfig.app.json` script is not a clean/passing gate in this repo today, for reasons unrelated to this feature** — flag this to the user as a separate, pre-existing finding, not a Phase 4 regression. The two non-`className` errors that did land in a file this session touched (`presentation.ts` lines 21 and 47 — `replaceAll`/`lib` target, and a `number|null|undefined` argument in `jobSalary`) are on lines this session's `git diff` never changed (confirmed by reading the diff directly) — pre-existing, not new.

### Scoping decisions to flag to the user when reporting Phase 4 done (carried over from §15, still accurate)
- Display-time outcome at list/card render only reflects the mandatory-capability-gap signal + the job's `application_policy` column (no extra LTE round trips per job on every list render); Role Readiness/qualification-caused blocks only become real `blocked`/`not_eligible` once the learner actually clicks Apply and the full `verifyLearningApplication` engine runs. This is deliberate, not an oversight.
- `src/pages/learner/Opportunities.jsx` needed no edit — it delegates the Apply button entirely to `OpportunityCard`/`OpportunityListItem`/`OpportunityPreview` + `presentation.ts`, all already covered. Checked, not missed.
- The LTE "return to SkillPassport" banner was correctly left untouched — out of scope per the TSD's own open questions.
- The policy/readiness fields were added directly in `RequisitionDialogs.tsx` (not inside `LearningRequirementsEditor.tsx`) since they're opportunity-level settings, not per-requirement-row — a deliberate scoping choice, not an oversight of the two files the user named.

### Files touched this session (on top of everything in §15)
`src/pages/recruiter/components/RequisitionDialogs.tsx`, `src/widgets/learner-dashboard/ui/OpportunityCard.jsx`, `functions/__tests__/lib/learning-eligibility.test.ts`, `docs/SESSION_HANDOFF.md`.

### Current overall state
- **Phases 1 (DB, applied+verified), 2 (LTE endpoints, verified), 3 (eligibility engine, verified unit+integration), and now 4 (frontend, verified) are all complete.** Phase 5 (any broader tests beyond what Phase 3's integration suite already covers) has not been separately scoped/started — same open status as noted at the top of this file.
- **Nothing has been committed to git in any repo.** `git status` (skillpassport) shows the same modified/untracked file list as §15 plus `functions/__tests__/lib/learning-eligibility.test.ts` and `docs/SESSION_HANDOFF.md` now also modified for this session's additions.
- A stray garbage file was briefly created in the repo root this session by a shell-escaping mistake during a `tsc` redirect attempt (a mangled literal path, not a real artifact) — it was deleted immediately and does not appear in `git status`; mentioned here only for the record, no action needed.

**Next step when resumed:**
1. Ask the user whether to now commit everything (Phases 1-4, across `skillpassport` and `lte` repos as applicable) together, since that was the stated plan, or whether they want Phase 5 (any additional broader tests) scoped and done first.
2. If committing: remember this spans **two repos** (`skillpassport` for Phases 1/3/4, `lte` for Phase 2) — confirm with the user whether they want one commit per repo, a specific commit message/split, and whether migrations should also actually be pushed/applied anywhere beyond the local dev DB they're already applied to (§13).
3. The pre-existing `application-resume-api.test.ts` 4/4 failure (§12) and the pre-existing, codebase-wide `tsc --noEmit -p tsconfig.app.json` failure (this section) remain unrelated technical debt — mention both, don't block on either unless asked.
