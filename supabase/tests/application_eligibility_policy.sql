-- Run against local SkillPassport as postgres after the application-eligibility-policy
-- migrations (20270412000000_opportunity_eligibility_policy.sql,
-- 20270412000001_application_eligibility_decisions.sql). Every fixture is rolled back;
-- no real learner/opportunity is used.
-- Covers TSD-learner-opportunities-lte-eligibility.yml testing_plan.integration_tests:
--  1. Strict policy blocks a below-level learner.
--  2. Open policy allows the same below-level learner through.
--  3. Purge job does not remove decision history.
BEGIN;
DO $$
DECLARE
 subject uuid:=gen_random_uuid(); learner uuid:=gen_random_uuid(); org uuid:=gen_random_uuid();
 level uuid:=gen_random_uuid(); strict_job uuid:=gen_random_uuid(); open_job uuid:=gen_random_uuid();
 requirement jsonb; decision_id uuid; service_grants text;
BEGIN
 INSERT INTO public.users(id,email,role) VALUES(subject,subject||'@eligibility-test.invalid','learner');
 INSERT INTO public.organizations(id,name) VALUES(org,'Eligibility policy fixture');
 INSERT INTO public.learners(id,user_id,email,school_id) VALUES(learner,subject,subject||'@eligibility-test.invalid',org);
 INSERT INTO public.job_learning_catalog(level_id,capability_id,capability_name,title,level_number,version,fingerprint)
 VALUES(level,gen_random_uuid(),'Fixture capability','Fixture level',2,1,repeat('a',32));
 requirement:=jsonb_build_array(jsonb_build_object('levelId',level,'fingerprint',repeat('a',32),'capabilityName','Fixture capability','title','Fixture level','levelNumber',2,'version',1,'mandatory',true));

 INSERT INTO public.opportunities(id,title,job_title,company_name,employment_type,location,department,status,is_active,deadline,learning_requirements,application_policy)
 VALUES(strict_job,'Fixture strict job','Fixture strict job','Fixture employer','Full-time','Remote','Engineering','open',true,now()+interval '30 days',requirement,'strict');
 INSERT INTO public.opportunities(id,title,job_title,company_name,employment_type,location,department,status,is_active,deadline,learning_requirements,application_policy)
 VALUES(open_job,'Fixture open job','Fixture open job','Fixture employer','Full-time','Remote','Engineering','open',true,now()+interval '30 days',requirement,'open');

 -- TEST 1: strict policy blocks a below-level learner (no verification proof at all).
 BEGIN
  INSERT INTO public.applied_jobs(learner_id,opportunity_id,application_status) VALUES(learner,strict_job,'applied');
  RAISE EXCEPTION 'FAIL: strict policy let a below-level learner apply';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 IF EXISTS(SELECT 1 FROM public.applied_jobs WHERE learner_id=learner AND opportunity_id=strict_job) THEN
  RAISE EXCEPTION 'FAIL: strict rejection still left an applied_jobs row';
 END IF;

 -- TEST 2: open policy allows the SAME below-level learner through, and records the
 -- policy bypass in learning_snapshot instead of a fabricated pass.
 INSERT INTO public.applied_jobs(learner_id,opportunity_id,application_status) VALUES(learner,open_job,'applied');
 IF NOT EXISTS(
   SELECT 1 FROM public.applied_jobs
   WHERE learner_id=learner AND opportunity_id=open_job
     AND learning_snapshot->>'policyBypass'='open'
     AND learning_snapshot->>'requirementsVersion'='1'
 ) THEN RAISE EXCEPTION 'FAIL: open policy did not record a policy-bypass snapshot'; END IF;

 -- TEST 3: purge_unused_learning_verifications() never touches decision history, even
 -- when the decision row is old and was never linked to an applied_jobs row (the exact
 -- shape a real "blocked" decision has, since a blocked outcome never creates an
 -- applied_jobs row by definition).
 INSERT INTO public.application_eligibility_decisions(opportunity_id,learner_id,requirements_version,outcome,decided_at,decision_inputs)
 VALUES(strict_job,learner,1,'blocked',clock_timestamp()-interval '400 days','{}'::jsonb)
 RETURNING id INTO decision_id;
 PERFORM public.purge_unused_learning_verifications();
 IF NOT EXISTS(SELECT 1 FROM public.application_eligibility_decisions WHERE id=decision_id) THEN
  RAISE EXCEPTION 'FAIL: purge job deleted decision history';
 END IF;

 -- Companion check to TEST 3: service_role can append/read decisions but can never
 -- update or delete one (append-only by grant, not just convention — session 8 fix).
 SELECT string_agg(privilege_type,',' ORDER BY privilege_type) INTO service_grants
 FROM information_schema.role_table_grants
 WHERE table_name='application_eligibility_decisions' AND grantee='service_role';
 IF service_grants IS DISTINCT FROM 'INSERT,REFERENCES,SELECT,TRIGGER' THEN
  RAISE EXCEPTION 'FAIL: service_role has non-append-only grants on application_eligibility_decisions: %',service_grants;
 END IF;

 RAISE NOTICE 'PASS: strict blocks below-level learner, open allows with policy-bypass snapshot, purge job preserves decision history, decisions table stays append-only by grant';
END $$;
ROLLBACK;
