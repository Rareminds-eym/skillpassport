-- Correct notification recipient roles without changing attendance validation.
-- Notify school administrators only after a complete, authorized attendance save.
-- Preserve all existing attendance validation and service-role-only RPC grants.
CREATE OR REPLACE FUNCTION "public"."save_school_exam_attendance"("p_session_id" "uuid", "p_school_id" "uuid", "p_actor_id" "uuid", "p_entries" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO 'public'
    AS $$
DECLARE session public.exam_timetable; exam public.assessments; exam_subject jsonb;
BEGIN
 SELECT * INTO session FROM public.exam_timetable WHERE id=p_session_id AND school_id=p_school_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Exam session not found.'; END IF;
 SELECT * INTO exam FROM public.assessments WHERE id=session.assessment_id AND school_id=p_school_id FOR UPDATE;
 IF NOT FOUND OR exam.is_locked OR exam.is_published OR exam.status='published' THEN RAISE EXCEPTION 'Published results are locked.'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.school_educators e JOIN public.organization_members m ON m.user_id=e.user_id AND m.organization_id=e.school_id AND m.status='active'
  WHERE e.user_id=p_actor_id AND e.school_id=p_school_id AND e.account_status='active') OR
 NOT EXISTS(SELECT 1 FROM public.invigilator_assignments WHERE exam_timetable_id=session.id AND invigilator_id=p_actor_id) THEN RAISE EXCEPTION 'Only an assigned invigilator can record attendance.'; END IF;
 IF public.school_exam_attendance_owner(session.id) IS DISTINCT FROM p_actor_id THEN RAISE EXCEPTION 'Only the attendance owner can record attendance. Other invigilators can view it.'; END IF;
 IF exam.timetable_published_at IS NULL OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(exam.published_timetable) t WHERE t->>'id'=session.id::text AND t->>'exam_date'=session.exam_date::text AND (t->>'start_time')::time=session.start_time AND (t->>'end_time')::time=session.end_time AND t->>'room'=session.room)
 THEN RAISE EXCEPTION 'Publish the latest timetable before recording attendance.'; END IF;
 IF (session.exam_date+session.start_time) AT TIME ZONE 'Asia/Kolkata'>now() THEN RAISE EXCEPTION 'Attendance opens when the exam session starts (IST).'; END IF;
 SELECT value INTO exam_subject FROM jsonb_array_elements(exam.syllabus_coverage->'subjects') WHERE value->>'id'=session.subject_id::text OR value->>'name'=session.course_name LIMIT 1;
 IF exam_subject IS NULL THEN RAISE EXCEPTION 'Subject not found in this exam.'; END IF;
 IF EXISTS(SELECT 1 FROM public.mark_entries WHERE assessment_id=exam.id AND subject_id=exam_subject->>'id') THEN
 RAISE EXCEPTION 'Attendance is locked because marks entry has started. Contact your administrator.'; END IF;
 IF jsonb_typeof(p_entries) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Attendance entries are required.'; END IF;
 IF jsonb_array_length(p_entries)=0 OR jsonb_array_length(p_entries)>2000 OR
 (SELECT count(DISTINCT value->>'learner_id') FROM jsonb_array_elements(p_entries))<>jsonb_array_length(p_entries) OR
 EXISTS(SELECT 1 FROM jsonb_array_elements(p_entries) r WHERE coalesce(r->>'status','') NOT IN ('present','absent') OR NOT EXISTS(
 SELECT 1 FROM public.zoho_recruiter_learners l WHERE l.id::text=r->>'learner_id' AND l.school_id=p_school_id AND l.user_id IS NOT NULL
 AND NOT coalesce(l.is_deleted,false) AND exam.target_classes->'class_ids' ? l.school_class_id::text)) OR
 (SELECT count(*) FROM public.zoho_recruiter_learners l WHERE l.school_id=p_school_id AND NOT coalesce(l.is_deleted,false) AND exam.target_classes->'class_ids' ? l.school_class_id::text)<>jsonb_array_length(p_entries)
 THEN RAISE EXCEPTION 'Record attendance for every learner in the exam classes.'; END IF;
 INSERT INTO public.attendance_records(assessment_id,session_id,learner_id,school_id,date,status,marked_by)
 SELECT exam.id,session.id,l.id,p_school_id,session.exam_date,r->>'status',p_actor_id FROM jsonb_array_elements(p_entries) r
 JOIN public.zoho_recruiter_learners l ON l.id::text=r->>'learner_id' AND l.school_id=p_school_id
 ON CONFLICT(session_id,learner_id) DO UPDATE SET status=excluded.status,marked_by=excluded.marked_by,updated_at=now();

 -- One completion notice per session and administrator. Keep this in the attendance
 -- transaction so a failed save cannot notify, and retries cannot duplicate it.
 INSERT INTO public.notifications(
   recipient_id,type,title,message,read,school_assessment_id,action_url,metadata,event_key
 )
 SELECT recipients.user_id,'exam_attendance_completed','Exam attendance completed',
   coalesce(session.course_name,'Exam') || ' attendance for ' ||
   coalesce(exam.assessment_code,'your school exam') || ' on ' ||
   to_char(session.exam_date,'DD Mon YYYY') || ' has been submitted. ' ||
   'Present: ' || (SELECT count(*) FROM jsonb_array_elements(p_entries) r WHERE r->>'status'='present') ||
   '. Absent: ' || (SELECT count(*) FROM jsonb_array_elements(p_entries) r WHERE r->>'status'='absent') || '.',
   false,exam.id,'/school-admin/academics/exams',
   jsonb_build_object('session_id',session.id,'submitted_by',p_actor_id),
   'school-exam-attendance:' || session.id::text || ':' || recipients.user_id::text
 FROM (
   -- Match the school resolution used by the admin API, including legacy email owners.
   SELECT u.id AS user_id
   FROM public.organizations o JOIN public.users u ON u.id=o.admin_id OR u.email=o.email
   WHERE o.id=p_school_id AND o.organization_type='school'
   UNION
   SELECT m.user_id FROM public.organization_members m
   JOIN public.users u ON u.id=m.user_id
   WHERE m.organization_id=p_school_id AND m.status='active'
     AND EXISTS (
       SELECT 1 FROM public.user_roles_shadow notification_role
       WHERE notification_role.user_id=m.user_id
         AND notification_role.organization_id=m.organization_id
         AND notification_role.role_name='school_admin'
     )
 ) recipients
 ON CONFLICT(event_key) WHERE event_key IS NOT NULL DO NOTHING;
END; $$;
