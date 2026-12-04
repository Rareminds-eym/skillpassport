BEGIN;
ALTER TABLE public.assessments ADD COLUMN timetable_published_at timestamptz,
 ADD COLUMN timetable_published_by uuid, ADD COLUMN published_timetable jsonb;
-- Preserve schedules already released by the previous scheduled-status workflow.
UPDATE public.assessments a SET timetable_published_at=now(), published_timetable=(
 SELECT jsonb_agg(to_jsonb(t) ORDER BY t.exam_date,t.start_time) FROM public.exam_timetable t WHERE t.assessment_id=a.id)
 WHERE a.school_id IS NOT NULL AND a.status IN ('scheduled','ongoing','marks_pending','moderation','completed','published')
 AND EXISTS(SELECT 1 FROM public.exam_timetable t WHERE t.assessment_id=a.id);
CREATE FUNCTION public.publish_school_exam_timetable(p_assessment_id uuid,p_school_id uuid,p_actor_id uuid)
RETURNS public.assessments LANGUAGE plpgsql SET search_path=public AS $$
DECLARE exam public.assessments; snapshot jsonb;
BEGIN
 SELECT * INTO exam FROM public.assessments WHERE id=p_assessment_id AND school_id=p_school_id FOR UPDATE;
 IF NOT FOUND OR exam.is_locked OR exam.status='published' THEN RAISE EXCEPTION 'Exam is missing or locked.'; END IF;
 IF EXISTS(SELECT 1 FROM public.mark_entries WHERE assessment_id=exam.id) THEN RAISE EXCEPTION 'Timetable cannot change after marks entry has started.'; END IF;
 IF jsonb_array_length(coalesce(exam.syllabus_coverage->'subjects','[]'))=0 OR EXISTS(
 SELECT 1 FROM jsonb_array_elements(exam.syllabus_coverage->'subjects') s WHERE NOT EXISTS(
 SELECT 1 FROM public.exam_timetable t WHERE t.assessment_id=exam.id AND (t.subject_id::text=s->>'id' OR t.course_name=s->>'name')))
 THEN RAISE EXCEPTION 'Schedule every subject before publishing the timetable.'; END IF;
 IF EXISTS(SELECT 1 FROM public.exam_timetable t WHERE t.assessment_id=exam.id AND
 (t.exam_date<exam.start_date OR t.exam_date>exam.end_date OR t.start_time>=t.end_time OR coalesce(trim(t.room),'')=''))
 THEN RAISE EXCEPTION 'Every session needs a valid date, time and room.'; END IF;
 IF EXISTS(SELECT 1 FROM public.exam_timetable a JOIN public.exam_timetable b ON a.id<>b.id
 AND a.exam_date=b.exam_date AND a.start_time<b.end_time AND a.end_time>b.start_time
 WHERE a.assessment_id=exam.id AND (b.assessment_id=exam.id OR (b.school_id=p_school_id AND b.room=a.room)))
 THEN RAISE EXCEPTION 'Resolve overlapping learner or room sessions before publishing.'; END IF;
 SELECT jsonb_agg(to_jsonb(t) ORDER BY t.exam_date,t.start_time) INTO snapshot FROM public.exam_timetable t WHERE t.assessment_id=exam.id;
 UPDATE public.assessments SET published_timetable=snapshot,timetable_published_at=now(),timetable_published_by=p_actor_id,
 status=CASE WHEN status='draft' THEN 'scheduled' ELSE status END,updated_at=now() WHERE id=exam.id RETURNING * INTO exam;
 RETURN exam;
END; $$;
REVOKE ALL ON FUNCTION public.publish_school_exam_timetable(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.publish_school_exam_timetable(uuid,uuid,uuid) TO service_role;
CREATE FUNCTION public.guard_school_exam_marks_timing() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE exam public.assessments;
BEGIN
 SELECT * INTO exam FROM public.assessments WHERE id=NEW.assessment_id FOR UPDATE;
 IF exam.school_id IS NOT NULL AND exam.published_timetable IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.exam_date,t.start_time) FROM public.exam_timetable t WHERE t.assessment_id=exam.id) THEN RAISE EXCEPTION 'Publish timetable changes before marks entry.'; END IF;
 IF exam.school_id IS NOT NULL AND (exam.timetable_published_at IS NULL OR coalesce(jsonb_array_length(exam.published_timetable),0)=0 OR
 EXISTS(SELECT 1 FROM jsonb_array_elements(exam.published_timetable) t WHERE
 ((t->>'exam_date')::date+(t->>'end_time')::time) AT TIME ZONE 'Asia/Kolkata'>now()))
 THEN RAISE EXCEPTION 'Marks entry opens after all published exam sessions have ended (IST).'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER guard_school_exam_marks_timing BEFORE INSERT OR UPDATE ON public.mark_entries
FOR EACH ROW EXECUTE FUNCTION public.guard_school_exam_marks_timing();
CREATE FUNCTION public.guard_school_exam_timetable_changes() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE exam public.assessments;
BEGIN
 SELECT * INTO exam FROM public.assessments WHERE id=CASE WHEN TG_OP='DELETE' THEN OLD.assessment_id ELSE NEW.assessment_id END FOR UPDATE;
 IF exam.school_id IS NOT NULL AND (exam.is_locked OR exam.status='published' OR EXISTS(SELECT 1 FROM public.mark_entries WHERE assessment_id=exam.id)) THEN
 RAISE EXCEPTION 'Timetable cannot change after marks entry has started.'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END; $$;
CREATE TRIGGER guard_school_exam_timetable_changes BEFORE INSERT OR UPDATE OR DELETE ON public.exam_timetable
FOR EACH ROW EXECUTE FUNCTION public.guard_school_exam_timetable_changes();
COMMIT;
