BEGIN;

-- Every child write serializes against publication and rejects published edits.
CREATE OR REPLACE FUNCTION public.guard_school_exam_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE exam_id uuid; exam public.assessments;
BEGIN
  IF TG_TABLE_NAME = 'invigilator_assignments' THEN
    SELECT assessment_id INTO exam_id FROM public.exam_timetable
      WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.exam_timetable_id ELSE NEW.exam_timetable_id END;
  ELSE
    exam_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.assessment_id ELSE NEW.assessment_id END;
  END IF;
  SELECT * INTO exam FROM public.assessments WHERE id = exam_id FOR UPDATE;
  IF exam.school_id IS NOT NULL AND (exam.status = 'published' OR exam.is_locked) THEN
    RAISE EXCEPTION 'Published results are locked.';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_school_exam_marks BEFORE INSERT OR UPDATE OR DELETE ON public.mark_entries
FOR EACH ROW EXECUTE FUNCTION public.guard_school_exam_write();
CREATE TRIGGER guard_school_exam_sessions BEFORE INSERT OR UPDATE OR DELETE ON public.exam_timetable
FOR EACH ROW EXECUTE FUNCTION public.guard_school_exam_write();
CREATE TRIGGER guard_school_exam_assignments BEFORE INSERT OR UPDATE OR DELETE ON public.invigilator_assignments
FOR EACH ROW EXECUTE FUNCTION public.guard_school_exam_write();
CREATE TRIGGER guard_school_exam_moderation BEFORE INSERT OR UPDATE OR DELETE ON public.mark_moderation_log
FOR EACH ROW EXECUTE FUNCTION public.guard_school_exam_write();

CREATE OR REPLACE FUNCTION public.publish_school_exam(p_assessment_id uuid, p_school_id uuid, p_actor_id uuid)
RETURNS public.assessments LANGUAGE plpgsql SET search_path = public AS $$
DECLARE exam public.assessments; exam_subject jsonb;
BEGIN
  SELECT * INTO exam FROM public.assessments WHERE id = p_assessment_id AND school_id = p_school_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exam not found in your school.'; END IF;
  IF exam.status = 'published' THEN RETURN exam; END IF;
  IF jsonb_array_length(COALESCE(exam.syllabus_coverage->'subjects', '[]')) = 0
     OR jsonb_array_length(COALESCE(exam.target_classes->'class_ids', '[]')) = 0 THEN
    RAISE EXCEPTION 'Configure subjects and target classes before publishing.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.zoho_recruiter_learners l WHERE l.school_id = p_school_id
    AND NOT COALESCE(l.is_deleted,false) AND exam.target_classes->'class_ids' ? l.school_class_id::text) THEN
    RAISE EXCEPTION 'There are no learners assigned to this exam.';
  END IF;
  FOR exam_subject IN SELECT value FROM jsonb_array_elements(exam.syllabus_coverage->'subjects') LOOP
    IF NOT EXISTS (SELECT 1 FROM public.exam_timetable t WHERE t.assessment_id = exam.id
      AND (t.subject_id::text = exam_subject->>'id' OR t.course_name = exam_subject->>'name')) THEN
      RAISE EXCEPTION 'Schedule every subject before publishing.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.zoho_recruiter_learners l WHERE l.school_id = p_school_id
      AND NOT COALESCE(l.is_deleted,false) AND exam.target_classes->'class_ids' ? l.school_class_id::text
      AND NOT EXISTS (SELECT 1 FROM public.mark_entries m WHERE m.assessment_id = exam.id
        AND m.subject_id = exam_subject->>'id' AND (m.learner_record_id = l.id OR m.learner_id = l.user_id)
        AND (m.is_absent OR m.is_exempt OR (m.marks_obtained IS NOT NULL
          AND m.marks_obtained >= 0 AND m.marks_obtained <= (exam_subject->>'totalMarks')::numeric)))) THEN
      RAISE EXCEPTION 'Enter marks, absent or exempt status for every learner in every subject.';
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM public.exam_timetable t WHERE t.assessment_id = exam.id
    AND NOT EXISTS (SELECT 1 FROM public.invigilator_assignments a WHERE a.exam_timetable_id = t.id)) THEN
    RAISE EXCEPTION 'Assign an invigilator to every exam session.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.mark_moderation_log WHERE assessment_id = exam.id AND approval_status IS DISTINCT FROM 'approved') THEN
    RAISE EXCEPTION 'Approve all moderation changes before publishing.';
  END IF;
  UPDATE public.mark_entries SET is_locked = true, locked_by = p_actor_id, locked_at = now() WHERE assessment_id = exam.id;
  UPDATE public.assessments SET status = 'published', is_published = true, is_locked = true, updated_at = now()
    WHERE id = exam.id RETURNING * INTO exam;
  RETURN exam;
END;
$$;

CREATE OR REPLACE FUNCTION public.moderate_school_exam_mark(p_mark_id uuid, p_school_id uuid, p_actor_id uuid, p_marks numeric, p_reason text, p_type text)
RETURNS public.mark_entries LANGUAGE plpgsql SET search_path = public AS $$
DECLARE mark public.mark_entries; exam public.assessments;
BEGIN
  SELECT a.* INTO exam FROM public.assessments a JOIN public.mark_entries m ON m.assessment_id = a.id
    WHERE m.id = p_mark_id AND a.school_id = p_school_id FOR UPDATE OF a;
  IF NOT FOUND OR exam.status = 'published' OR exam.is_locked THEN RAISE EXCEPTION 'Exam is missing or published results are locked.'; END IF;
  SELECT * INTO mark FROM public.mark_entries WHERE id = p_mark_id FOR UPDATE;
  IF mark.is_locked OR mark.is_absent OR mark.is_exempt OR mark.marks_obtained IS NULL OR p_marks IS NULL
    OR p_marks < 0 OR p_marks > mark.total_marks OR length(trim(p_reason)) = 0 THEN
    RAISE EXCEPTION 'Enter a valid mark and moderation reason.';
  END IF;
  INSERT INTO public.mark_moderation_log (mark_entry_id, assessment_id, learner_id, subject_id,
    original_marks, moderated_marks, difference, moderation_type, reason, moderated_by, moderator_name, requires_approval, approval_status)
  VALUES(mark.id,mark.assessment_id,mark.learner_id,mark.subject_id,mark.marks_obtained,p_marks,
    p_marks-mark.marks_obtained,p_type,p_reason,p_actor_id,'School administrator',true,'pending');
  UPDATE public.mark_entries SET original_marks = COALESCE(original_marks,marks_obtained), marks_obtained = p_marks,
    moderated_by = p_actor_id, moderation_reason = p_reason, moderation_date = now()
    WHERE id = mark.id RETURNING * INTO mark;
  RETURN mark;
END;
$$;
REVOKE ALL ON FUNCTION public.publish_school_exam(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.publish_school_exam(uuid,uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.moderate_school_exam_mark(uuid,uuid,uuid,numeric,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.moderate_school_exam_mark(uuid,uuid,uuid,numeric,text,text) TO service_role;

COMMIT;
