import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// Runs the actual migration in an isolated PostgreSQL database; never uses QA data.
const container = process.argv[2] || 'supabase_db_skillpassport';
if (!/^[a-zA-Z0-9_-]+$/.test(container)) throw new Error('Invalid container');
const database = `exam_attendance_test_${process.pid}_${Date.now()}`;
function docker(args, input) {
  const result = spawnSync('docker', ['exec', ...(input ? ['-i'] : []), container, ...args], {
    input, encoding: 'utf8', timeout: 30000, maxBuffer: 1000000,
  });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr);
  return result.stdout;
}
const migration = readFileSync(new URL('../../supabase/migrations/20261226051913_school_exam_attendance_completion_notification.sql', import.meta.url), 'utf8');
const repairMigration = readFileSync(new URL('../../supabase/migrations/20261226062058_fix_school_exam_attendance_notification_role_lookup.sql', import.meta.url), 'utf8');
let created = false;
try {
  docker(['createdb', '-U', 'postgres', '--template=template0', database]);
  created = true;
  const sql = `
CREATE TABLE public.exam_timetable(id uuid, school_id uuid, assessment_id uuid, subject_id uuid, course_name text, exam_date date, start_time time, end_time time, room text);
CREATE TABLE public.assessments(id uuid, school_id uuid, is_locked boolean DEFAULT false, is_published boolean DEFAULT false, status text DEFAULT 'draft', timetable_published_at timestamptz, published_timetable jsonb, syllabus_coverage jsonb, target_classes jsonb, assessment_code text);
CREATE TABLE public.users(id uuid PRIMARY KEY, email text);
CREATE TABLE public.user_roles_shadow(user_id uuid, organization_id uuid, role_name text);
CREATE TABLE public.organizations(id uuid, admin_id uuid, email text, organization_type text);
CREATE TABLE public.organization_members(user_id uuid, organization_id uuid, status text, role text);
CREATE TABLE public.school_educators(user_id uuid, school_id uuid, account_status text);
CREATE TABLE public.invigilator_assignments(exam_timetable_id uuid, invigilator_id uuid);
CREATE TABLE public.mark_entries(assessment_id uuid, subject_id text);
CREATE TABLE public.zoho_recruiter_learners(id uuid, school_id uuid, user_id uuid, school_class_id uuid, is_deleted boolean DEFAULT false);
CREATE TABLE public.attendance_records(assessment_id uuid, session_id uuid, learner_id uuid, school_id uuid, date date, status text, marked_by uuid, updated_at timestamptz, UNIQUE(session_id,learner_id));
CREATE TABLE public.notifications(recipient_id uuid REFERENCES public.users(id), type text, title text, message text, read boolean, school_assessment_id uuid, action_url text, metadata jsonb, event_key text);
CREATE UNIQUE INDEX notifications_event_key_unique ON public.notifications(event_key) WHERE event_key IS NOT NULL;
CREATE FUNCTION public.school_exam_attendance_owner(uuid) RETURNS uuid LANGUAGE sql AS $$ SELECT md5('teacher')::uuid $$;
${migration}
${repairMigration}
${repairMigration}
DO $$
DECLARE
 school uuid:=md5('school')::uuid; other_school uuid:=md5('other-school')::uuid;
 exam uuid:=md5('exam')::uuid; session uuid:=md5('session')::uuid;
 teacher uuid:=md5('teacher')::uuid; admin uuid:=md5('admin')::uuid;
 member_admin uuid:=md5('member-admin')::uuid; legacy_admin uuid:=md5('legacy-admin')::uuid;
 learner uuid:=md5('learner')::uuid; class uuid:=md5('class')::uuid;
 subject uuid:=md5('subject')::uuid; entries jsonb;
BEGIN
 INSERT INTO public.users VALUES (teacher,'teacher@test'),(admin,'admin@test'),
 (member_admin,'member@test'),(legacy_admin,'legacy@test'),
 (md5('foreign')::uuid,'foreign@test'),(md5('inactive')::uuid,'inactive@test');
 INSERT INTO public.user_roles_shadow VALUES(member_admin,school,'school_admin'),
 (md5('inactive')::uuid,school,'school_admin'),(md5('foreign')::uuid,other_school,'school_admin'),
 (teacher,other_school,'school_admin');
 INSERT INTO public.organizations VALUES(school,admin,'legacy@test','school'),(other_school,md5('foreign')::uuid,'foreign@test','school');
 INSERT INTO public.organization_members VALUES(teacher,school,'active','member'),(admin,school,'active','owner'),
 (member_admin,school,'active','member'),(md5('inactive')::uuid,school,'inactive','admin'),(md5('foreign')::uuid,other_school,'active','admin');
 INSERT INTO public.school_educators VALUES(teacher,school,'active');
 INSERT INTO public.invigilator_assignments VALUES(session,teacher);
 INSERT INTO public.exam_timetable VALUES(session,school,exam,subject,'Mathematics',current_date-1,'09:00','10:00','A1');
 INSERT INTO public.assessments(id,school_id,timetable_published_at,published_timetable,syllabus_coverage,target_classes,assessment_code)
 SELECT exam,school,now(),jsonb_build_array(to_jsonb(t)),jsonb_build_object('subjects',jsonb_build_array(jsonb_build_object('id',subject,'name','Mathematics'))),jsonb_build_object('class_ids',jsonb_build_array(class)),'UNIT-1' FROM public.exam_timetable t;
 INSERT INTO public.zoho_recruiter_learners(id,school_id,user_id,school_class_id) VALUES(learner,school,md5('learner-user')::uuid,class);
 entries:=jsonb_build_array(jsonb_build_object('learner_id',learner,'status','present'));
 -- Invalid and unauthorized submissions must never create a notice.
 BEGIN
   PERFORM public.save_school_exam_attendance(session,school,teacher,'[]'::jsonb);
   RAISE EXCEPTION 'Accepted incomplete attendance';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM <> 'Record attendance for every learner in the exam classes.' THEN RAISE; END IF;
 END;
 BEGIN
   PERFORM public.save_school_exam_attendance(session,school,admin,entries);
   RAISE EXCEPTION 'Accepted unassigned actor';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM <> 'Only an assigned invigilator can record attendance.' THEN RAISE; END IF;
 END;
 IF EXISTS(SELECT 1 FROM public.notifications) THEN RAISE EXCEPTION 'Invalid submission notified'; END IF;
 PERFORM public.save_school_exam_attendance(session,school,teacher,entries);
 IF (SELECT count(*) FROM public.notifications)<>3 THEN RAISE EXCEPTION 'Expected three distinct school admin recipients'; END IF;
 IF EXISTS(SELECT 1 FROM public.notifications WHERE recipient_id NOT IN(admin,member_admin,legacy_admin)
   OR type<>'exam_attendance_completed' OR read OR school_assessment_id<>exam
   OR action_url<>'/school-admin/academics/exams' OR metadata->>'session_id'<>session::text
   OR message NOT LIKE '%Present: 1. Absent: 0.%') THEN RAISE EXCEPTION 'Incorrect completion notification'; END IF;
 UPDATE public.notifications SET read=true;
 PERFORM public.save_school_exam_attendance(session,school,teacher,entries);
 entries:=jsonb_build_array(jsonb_build_object('learner_id',learner,'status','absent'));
 PERFORM public.save_school_exam_attendance(session,school,teacher,entries);
 IF (SELECT count(*) FROM public.notifications)<>3 OR EXISTS(SELECT 1 FROM public.notifications WHERE NOT read)
 THEN RAISE EXCEPTION 'Retry or correction duplicated/reset notice'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.attendance_records WHERE learner_id=learner AND status='absent')
 THEN RAISE EXCEPTION 'Correction failed'; END IF;
 -- Notification failures must roll back attendance as part of the same transaction.
 DELETE FROM public.notifications;
 ALTER TABLE public.notifications ADD CONSTRAINT simulate_failure CHECK(type<>'exam_attendance_completed');
 BEGIN
   PERFORM public.save_school_exam_attendance(session,school,teacher,jsonb_build_array(jsonb_build_object('learner_id',learner,'status','present')));
   RAISE EXCEPTION 'Expected notification failure';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 IF NOT EXISTS(SELECT 1 FROM public.attendance_records WHERE learner_id=learner AND status='absent')
 THEN RAISE EXCEPTION 'Notification failure did not roll back attendance'; END IF;
END $$;
`;
  docker(['psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1'], sql);
  console.log('Exam attendance completion SQL regression checks passed.');
} finally {
  if (created) docker(['dropdb', '-U', 'postgres', database]);
}
