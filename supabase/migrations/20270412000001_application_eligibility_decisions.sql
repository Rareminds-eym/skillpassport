-- TSD-learner-opportunities-lte-eligibility.yml, technical_design.database_changes
-- (application_eligibility_decisions, applied_jobs.eligibility_decision_id).
-- Append-only decision history. Deliberately NOT job_application_verifications:
-- purge_unused_learning_verifications() permanently deletes any row in that table
-- older than 1 day that isn't linked via applied_jobs.learning_verification_id, and a
-- blocked/not_eligible decision never creates an applied_jobs row by definition — so
-- writing failing outcomes there would let the purge job destroy the exact decision
-- history FR-014/FR-020/FR-025 require to survive. This table is never a purge target
-- and job_application_verifications/purge_unused_learning_verifications() are both
-- left completely untouched by this migration (verified: neither is referenced below).
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE public.application_eligibility_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 opportunity_id uuid NOT NULL REFERENCES public.opportunities(id) ON DELETE CASCADE,
 learner_id uuid NOT NULL REFERENCES public.learners(id) ON DELETE CASCADE,
 requirements_version bigint NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('eligible','partially_eligible','not_eligible','blocked','pending_evaluation','temporarily_unavailable')),
 decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 decision_inputs jsonb NOT NULL
);
CREATE INDEX application_eligibility_decisions_latest ON public.application_eligibility_decisions(learner_id,opportunity_id,decided_at DESC);
COMMENT ON TABLE public.application_eligibility_decisions IS 'Append-only. A later requirement-version or policy change never rewrites a past row (FR-025) — always INSERT, never UPDATE.';

ALTER TABLE public.applied_jobs
 ADD COLUMN eligibility_decision_id uuid REFERENCES public.application_eligibility_decisions(id);
COMMENT ON COLUMN public.applied_jobs.eligibility_decision_id IS 'Populated only when an application is actually created, mirroring the existing learning_verification_id pattern.';

ALTER TABLE public.application_eligibility_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.application_eligibility_decisions FROM PUBLIC,anon,authenticated;
-- Append-only by grant, not just by convention: service_role may SELECT and INSERT,
-- never UPDATE/DELETE a decision row. The explicit REVOKE below is required because
-- this project's `ALTER DEFAULT PRIVILEGES ... GRANT ALL ... TO service_role` (set up
-- by postgres/supabase_admin at the schema level) otherwise grants service_role ALL
-- privileges (including UPDATE/DELETE/TRUNCATE) on every new table in public by
-- default, silently overriding a GRANT-only statement that never REVOKEs first.
GRANT SELECT,INSERT ON public.application_eligibility_decisions TO service_role;
REVOKE UPDATE,DELETE,TRUNCATE ON public.application_eligibility_decisions FROM service_role;
COMMIT;
