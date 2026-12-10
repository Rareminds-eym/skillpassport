-- TSD-learner-opportunities-lte-eligibility.yml, technical_design.database_changes (opportunities).
-- Default 'strict'/NULL/'[]' preserves every existing job's current hardcoded-strict,
-- no-readiness-gate, no-qualification-gate behaviour exactly; nothing here touches
-- learning_requirements/learning_requirements_format, so guard_job_learning_requirements
-- and record_job_learning_requirements are unaffected (verified: their trigger bodies
-- only branch on those two columns).
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE public.opportunities
 ADD COLUMN application_policy text NOT NULL DEFAULT 'strict' CHECK(application_policy IN ('open','advisory','strict')),
 ADD COLUMN min_readiness_score numeric CHECK(min_readiness_score BETWEEN 0 AND 100),
 ADD COLUMN qualification_requirements jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(qualification_requirements)='array');
COMMENT ON COLUMN public.opportunities.application_policy IS 'Open/Advisory/Strict — controls whether a failing eligibility outcome blocks Apply. Default strict preserves pre-rollout hardcoded behaviour.';
COMMENT ON COLUMN public.opportunities.min_readiness_score IS 'LTE Role Readiness threshold (0-100). NULL = no readiness gate, matching every job before this feature.';
COMMENT ON COLUMN public.opportunities.qualification_requirements IS 'Non-learning requirements (education/experience/work authorization/etc), evaluated fail-closed until a learner-data owner exists (TSD open question Q1). Validated at the application layer before write.';

-- Make guard_learning_application policy-aware. As originally written (and as CREATE OR
-- REPLACEd by 20261022132000_normalized_learning_requirements.sql), this trigger
-- unconditionally requires a verified proof row showing every mandatory capability level
-- eligible before it will allow the applied_jobs insert, with no awareness of policy at
-- all — so Open/Advisory could never actually let a learner with a mandatory capability
-- gap apply, contradicting the TSD's policy decision matrix. Fix: only enforce the
-- proof-slip requirement when application_policy='strict'. Under open/advisory, a
-- mandatory gap no longer blocks the DB insert; if a proof row *was* produced (the
-- learner actually passed, or evaluateLearning decided to attach one anyway), it is
-- still recorded in learning_snapshot for audit parity with the strict path.
CREATE OR REPLACE FUNCTION public.guard_learning_application() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE job public.opportunities; proof public.job_application_verifications; has_mandatory boolean;
BEGIN
 SELECT * INTO STRICT job FROM public.opportunities WHERE id=NEW.opportunity_id FOR SHARE;
 job.learning_requirements:=public.effective_job_learning_requirements(job);
 has_mandatory := EXISTS(SELECT 1 FROM jsonb_array_elements(job.learning_requirements) r WHERE (r->>'mandatory')::boolean);
 IF has_mandatory AND job.application_policy='strict' THEN
  SELECT * INTO proof FROM public.job_application_verifications WHERE id=NEW.learning_verification_id;
  IF NOT FOUND OR proof.learner_id<>NEW.learner_id OR proof.opportunity_id<>job.id
    OR proof.requirements_version<>job.learning_requirements_version
    OR proof.verified_at<clock_timestamp()-interval '30 seconds'
    OR NOT EXISTS(SELECT 1 FROM public.learners WHERE id=proof.learner_id AND user_id=proof.user_id)
    OR job.status<>'open' OR job.is_active IS DISTINCT FROM true OR job.deadline<=clock_timestamp() THEN
   RAISE EXCEPTION 'LEARNING_VERIFICATION_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(job.learning_requirements) r WHERE (r->>'mandatory')::boolean AND NOT EXISTS(
    SELECT 1 FROM jsonb_array_elements(proof.evidence->'criteria') e WHERE e->>'levelId'=r->>'levelId'
    AND e->>'fingerprint'=r->>'fingerprint' AND e->>'status'='eligible')) THEN
   RAISE EXCEPTION 'REQUIRED_LEVEL_NOT_APPROVED' USING ERRCODE='42501';
  END IF;
  NEW.learning_snapshot := jsonb_build_object('requirements',job.learning_requirements,'requirementsVersion',job.learning_requirements_version,
    'evidence',proof.evidence,'verifiedAt',proof.verified_at);
 ELSIF has_mandatory THEN
  SELECT * INTO proof FROM public.job_application_verifications WHERE id=NEW.learning_verification_id;
  IF FOUND AND proof.learner_id=NEW.learner_id AND proof.opportunity_id=job.id AND proof.requirements_version=job.learning_requirements_version THEN
   NEW.learning_snapshot := jsonb_build_object('requirements',job.learning_requirements,'requirementsVersion',job.learning_requirements_version,
     'evidence',proof.evidence,'verifiedAt',proof.verified_at);
  ELSE
   NEW.learning_snapshot := jsonb_build_object('requirements',job.learning_requirements,'requirementsVersion',job.learning_requirements_version,'policyBypass',job.application_policy);
  END IF;
 ELSE NEW.learning_snapshot:=jsonb_build_object('requirements',job.learning_requirements,'requirementsVersion',job.learning_requirements_version);
 END IF;
 RETURN NEW;
END $$;
COMMIT;
