-- Isolated fixture data only. The runner installs the real migration with CLI.
INSERT INTO public.organizations(id) VALUES
  ('10000000-0000-4000-8000-000000000001'), ('10000000-0000-4000-8000-000000000002');
INSERT INTO public.school_educators(id,school_id,account_status) VALUES
  ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','active'),
  ('30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','active');
INSERT INTO public.clubs(club_id,school_id,name,category) VALUES
  ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Own fixture club','science'),
  ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','Foreign fixture club','science');
INSERT INTO public.learners(email,school_id) VALUES
  ('own@example.test','10000000-0000-4000-8000-000000000001'),
  ('second@example.test','10000000-0000-4000-8000-000000000001'),
  ('foreign@example.test','10000000-0000-4000-8000-000000000002');
INSERT INTO public.club_memberships(club_id,learner_email,status,enrolled_by_type) VALUES
  ('20000000-0000-4000-8000-000000000001','own@example.test','active','self'),
  ('20000000-0000-4000-8000-000000000001','second@example.test','active','self'),
  ('20000000-0000-4000-8000-000000000001','foreign@example.test','active','self');

DO $$ DECLARE signature regprocedure := 'public.save_club_attendance(uuid,uuid,date,text,text,uuid,jsonb)'::regprocedure;
BEGIN
  ASSERT NOT has_function_privilege('anon',signature,'EXECUTE');
  ASSERT NOT has_function_privilege('authenticated',signature,'EXECUTE');
  ASSERT has_function_privilege('service_role',signature,'EXECUTE');
  ASSERT NOT (SELECT prosecdef FROM pg_proc WHERE oid=signature);
END; $$;
SET ROLE anon;
DO $$ BEGIN
  BEGIN
    PERFORM public.save_club_attendance(NULL,NULL,NULL,NULL,NULL,NULL,NULL);
    RAISE EXCEPTION 'Anonymous invocation was permitted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END; $$;
RESET ROLE;
SET ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.save_club_attendance(NULL,NULL,NULL,NULL,NULL,NULL,NULL);
    RAISE EXCEPTION 'Authenticated browser invocation was permitted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END; $$;
RESET ROLE;
SET ROLE service_role;

SELECT public.save_club_attendance(
  '10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
  '2099-01-01','Original','admin','10000000-0000-4000-8000-000000000001',
  '[{"learner_email":"own@example.test","status":"present"},{"learner_email":"second@example.test","status":"absent"}]');
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.club_attendance) = 1;
  ASSERT (SELECT count(*) FROM public.club_attendance_records) = 2;
  ASSERT EXISTS(SELECT 1 FROM public.club_attendance WHERE session_topic='Original'
    AND created_by_type='admin' AND created_by_admin_id='10000000-0000-4000-8000-000000000001'
    AND created_by_educator_id IS NULL);
END; $$;

CREATE FUNCTION pg_temp.expect_attendance_failure(
  records jsonb, expected_state text,
  session_date date DEFAULT '2099-01-01',
  school_id uuid DEFAULT '10000000-0000-4000-8000-000000000001',
  club_id uuid DEFAULT '20000000-0000-4000-8000-000000000001',
  actor_type text DEFAULT 'admin', actor_id uuid DEFAULT '10000000-0000-4000-8000-000000000001'
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE before_sessions jsonb; before_records jsonb; failed boolean := false; actual_state text;
BEGIN
  SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attendance_id) INTO before_sessions FROM public.club_attendance AS a;
  SELECT jsonb_agg(to_jsonb(r) ORDER BY r.record_id) INTO before_records FROM public.club_attendance_records AS r;
  BEGIN
    PERFORM public.save_club_attendance(school_id,club_id,session_date,'Must roll back',actor_type,actor_id,records);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS actual_state = RETURNED_SQLSTATE;
    IF actual_state <> expected_state THEN RAISE; END IF;
    failed := true;
  END;
  ASSERT failed, 'Expected attendance operation to fail';
  ASSERT before_sessions IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attendance_id) FROM public.club_attendance AS a), 'Session changes did not roll back';
  ASSERT before_records IS NOT DISTINCT FROM (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.record_id) FROM public.club_attendance_records AS r), 'Attendance records did not roll back';
END; $$;

-- This invalid status reaches the real table CHECK after metadata update and
-- deletion. The error must restore both metadata and the original record set.
SELECT pg_temp.expect_attendance_failure(
  '[{"learner_email":"own@example.test","status":"present"},{"learner_email":"second@example.test","status":"invalid"}]','23514');
-- A failed first save must leave no orphan session either.
SELECT pg_temp.expect_attendance_failure('[{"learner_email":"own@example.test","status":"invalid"}]','23514','2099-01-02');
SELECT pg_temp.expect_attendance_failure('[{"learner_email":"own@example.test","status":"present"},{"learner_email":"own@example.test","status":"late"}]','22023');
SELECT pg_temp.expect_attendance_failure('[{"learner_email":7,"status":"present"}]','22023');
SELECT pg_temp.expect_attendance_failure('[{"learner_email":"own@example.test","status":"present","extra":true}]','22023');
SELECT pg_temp.expect_attendance_failure('null','22023');
SELECT pg_temp.expect_attendance_failure('[{"learner_email":"foreign@example.test","status":"present"}]','42501');
SELECT pg_temp.expect_attendance_failure('[]','42501','2099-01-01','10000000-0000-4000-8000-000000000002');
SELECT pg_temp.expect_attendance_failure('[]','42501','2099-01-01','10000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001','educator','30000000-0000-4000-8000-000000000002');
SELECT pg_temp.expect_attendance_failure('[]','42501','2099-01-01','10000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000001','admin','10000000-0000-4000-8000-000000000002');
UPDATE public.club_memberships SET status='withdrawn' WHERE learner_email='own@example.test';
SELECT pg_temp.expect_attendance_failure('[{"learner_email":"own@example.test","status":"present"}]','42501');
UPDATE public.club_memberships SET status='active' WHERE learner_email='own@example.test';
UPDATE public.learners SET is_deleted=true WHERE email='own@example.test';
SELECT pg_temp.expect_attendance_failure('[{"learner_email":"own@example.test","status":"present"}]','42501');
UPDATE public.learners SET is_deleted=false WHERE email='own@example.test';

-- Positive controls: a real educator replacement removes omitted records,
-- changes the marker, and retains the original session creator and identifier.
SELECT public.save_club_attendance(
  '10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
  '2099-01-01','Educator edit','educator','30000000-0000-4000-8000-000000000001',
  '[{"learner_email":"own@example.test","status":"late"}]');
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.club_attendance) = 1;
  ASSERT EXISTS(SELECT 1 FROM public.club_attendance WHERE session_topic='Educator edit' AND created_by_type='admin');
  ASSERT (SELECT count(*) FROM public.club_attendance_records) = 1;
  ASSERT EXISTS(SELECT 1 FROM public.club_attendance_records WHERE status='late' AND marked_by_type='educator'
    AND marked_by_educator_id='30000000-0000-4000-8000-000000000001' AND marked_by_admin_id IS NULL);
END; $$;
SELECT public.save_club_attendance(
  '10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
  '2099-01-01','Explicit empty set','admin','10000000-0000-4000-8000-000000000001','[]');
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.club_attendance) = 1;
  ASSERT (SELECT count(*) FROM public.club_attendance_records) = 0;
END; $$;
RESET ROLE;
