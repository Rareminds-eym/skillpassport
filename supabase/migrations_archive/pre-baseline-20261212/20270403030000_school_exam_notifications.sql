BEGIN;
ALTER TABLE public.notifications ADD COLUMN school_assessment_id uuid REFERENCES public.assessments(id) ON DELETE CASCADE;

CREATE FUNCTION public.notify_school_exam_timetable_published()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NEW.school_id IS NULL OR NEW.timetable_published_at IS NULL
     OR NEW.published_timetable IS NULL
     OR jsonb_array_length(NEW.published_timetable)=0
     OR (OLD.timetable_published_at IS NOT NULL
         AND OLD.published_timetable IS NOT DISTINCT FROM NEW.published_timetable) THEN
    RETURN NEW;
  END IF;

  -- Settings > System Config stores the publishing admin's saved switches here.
  -- No saved switch uses the UI default (enabled); an explicit unchecked switch opts out.
  IF EXISTS (
    SELECT 1 FROM public.user_settings us
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(us.notification_preferences->'notificationSettings')='array'
        THEN us.notification_preferences->'notificationSettings' ELSE '[]'::jsonb END
    ) setting
    WHERE us.user_id=NEW.timetable_published_by
      AND setting->>'id'='3' AND setting->'enabled'='false'::jsonb
  ) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.notifications(recipient_id,type,title,message,read,school_assessment_id,action_url)
  SELECT DISTINCT l.user_id,'exam_timetable_published',
    CASE WHEN OLD.timetable_published_at IS NULL THEN 'Your exam timetable is ready' ELSE 'Your exam timetable has changed' END,
    coalesce(NEW.assessment_code,'Your exam') || ': ' ||
      CASE WHEN OLD.timetable_published_at IS NULL THEN 'Your exam schedule is ready to view.' ELSE 'Your exam schedule has changed.' END ||
      ' Go to My Class > Exams to check your exam dates, times and rooms.',
    false,NEW.id,'/learner/my-class?tab=exams'
  FROM public.zoho_recruiter_learners l
  WHERE l.school_id=NEW.school_id AND l.user_id IS NOT NULL
    AND NOT coalesce(l.is_deleted,false)
    AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(NEW.target_classes->'class_ids','[]'::jsonb)) c(id)
                WHERE c.id=l.school_class_id::text);
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.notify_school_exam_timetable_published() FROM PUBLIC,anon,authenticated;

CREATE TRIGGER school_exam_timetable_published_notifications
AFTER UPDATE OF timetable_published_at,published_timetable ON public.assessments
FOR EACH ROW EXECUTE FUNCTION public.notify_school_exam_timetable_published();

CREATE FUNCTION public.notify_school_exam_duty_assigned()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE session public.exam_timetable; exam public.assessments;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF OLD.invigilator_id IS NOT DISTINCT FROM NEW.invigilator_id
      AND OLD.exam_timetable_id IS NOT DISTINCT FROM NEW.exam_timetable_id
      AND OLD.duty_date IS NOT DISTINCT FROM NEW.duty_date
      AND OLD.duty_start_time IS NOT DISTINCT FROM NEW.duty_start_time
      AND OLD.duty_end_time IS NOT DISTINCT FROM NEW.duty_end_time THEN RETURN NEW; END IF;
  END IF;
  SELECT * INTO session FROM public.exam_timetable WHERE id=NEW.exam_timetable_id;
  IF NOT FOUND OR session.school_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO exam FROM public.assessments WHERE id=session.assessment_id AND school_id=session.school_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.school_educators e JOIN public.users u ON u.id=e.user_id
      WHERE e.user_id=NEW.invigilator_id AND e.school_id=exam.school_id AND e.account_status='active') THEN RETURN NEW; END IF;
  IF EXISTS(SELECT 1 FROM public.user_settings us
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(us.notification_preferences->'notificationSettings')='array'
      THEN us.notification_preferences->'notificationSettings' ELSE '[]'::jsonb END) setting
    WHERE us.user_id=NEW.assigned_by AND setting->>'id'='3' AND setting->'enabled'='false'::jsonb) THEN RETURN NEW; END IF;
  INSERT INTO public.notifications(recipient_id,type,title,message,read,school_assessment_id,action_url)
  VALUES(NEW.invigilator_id,'exam_duty_assigned',
    CASE WHEN TG_OP='INSERT' THEN 'New exam duty assigned' ELSE 'Your exam duty has changed' END,
    'Supervise ' || coalesce(session.course_name,'the exam') || ' for ' || coalesce(exam.assessment_code,'your school') ||
    ' on ' || to_char(session.exam_date,'DD Mon YYYY') || ', ' || to_char(session.start_time,'FMHH12:MI AM') ||
    ' - ' || to_char(session.end_time,'FMHH12:MI AM') || ' IST. Room: ' || coalesce(session.room,'Check with your administrator') ||
    '. Open Attendance Management > Exam attendance to view your session.',false,exam.id,'/educator/mark-attendance?tab=exams');
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.notify_school_exam_duty_assigned() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER school_exam_duty_assigned_notification
AFTER INSERT OR UPDATE ON public.invigilator_assignments
FOR EACH ROW EXECUTE FUNCTION public.notify_school_exam_duty_assigned();

CREATE FUNCTION public.notify_school_exam_results_published()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE publisher uuid;
BEGIN
 IF NEW.school_id IS NULL OR NEW.status<>'published' OR OLD.status='published' THEN RETURN NEW; END IF;
 -- publish_school_exam stamps every locked mark with its authenticated actor before this update.
 SELECT locked_by INTO publisher FROM public.mark_entries
 WHERE assessment_id=NEW.id AND is_locked AND locked_by IS NOT NULL
 ORDER BY locked_at DESC NULLS LAST,id LIMIT 1;
 IF publisher IS NULL THEN RAISE EXCEPTION 'Result publisher could not be verified.'; END IF;
 IF EXISTS(SELECT 1 FROM public.user_settings us
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(us.notification_preferences->'notificationSettings')='array'
    THEN us.notification_preferences->'notificationSettings' ELSE '[]'::jsonb END) setting
  WHERE us.user_id=publisher AND setting->>'id'='4' AND setting->'enabled'='false'::jsonb) THEN RETURN NEW; END IF;
 INSERT INTO public.notifications(recipient_id,type,title,message,read,school_assessment_id,action_url)
 SELECT DISTINCT l.user_id,'exam_results_published','Your exam results are ready',
  coalesce(NEW.assessment_code,'Your exam') || ': View your marks and grades in My Class > Results.',
  false,NEW.id,'/learner/my-class?tab=results'
 FROM public.zoho_recruiter_learners l JOIN public.users u ON u.id=l.user_id
 WHERE l.school_id=NEW.school_id AND NOT coalesce(l.is_deleted,false)
  AND NEW.target_classes->'class_ids' ? l.school_class_id::text;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.notify_school_exam_results_published() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER school_exam_results_published_notification AFTER UPDATE OF status ON public.assessments
FOR EACH ROW EXECUTE FUNCTION public.notify_school_exam_results_published();
COMMIT;
