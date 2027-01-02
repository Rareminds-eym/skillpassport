BEGIN;

-- Reuse the existing assignment table and its subject-name contract with other modules.
-- Lock the class so concurrent saves cannot assign two teachers to the same subject.
CREATE OR REPLACE FUNCTION public.save_school_teacher_assignment(
  p_school_id uuid, p_class_id uuid, p_subject_id uuid, p_educator_id uuid,
  p_assigned_by uuid, p_assignment_id uuid DEFAULT NULL, p_is_primary boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  v_class school_classes%ROWTYPE;
  v_subject curriculum_subjects%ROWTYPE;
  v_assignment school_educator_class_assignments%ROWTYPE;
  v_count integer;
BEGIN
  -- Use the same lock order as class/subject configuration saves.
  PERFORM id FROM organizations WHERE id=p_school_id AND organization_type='school' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'School not found' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_class FROM school_classes WHERE id=p_class_id AND school_id=p_school_id AND account_status='active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select an active class in your school' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_subject FROM curriculum_subjects WHERE id=p_subject_id AND school_id=p_school_id
    AND is_active AND p_class_id=ANY(class_ids);
  IF NOT FOUND THEN RAISE EXCEPTION 'Select a subject linked to this class' USING ERRCODE='22023'; END IF;
  PERFORM id FROM school_educators WHERE id=p_educator_id AND school_id=p_school_id AND account_status='active' AND role IN ('subject_teacher','class_teacher');
  IF NOT FOUND THEN RAISE EXCEPTION 'Select an active teacher in your school' USING ERRCODE='22023'; END IF;
  SELECT count(*) INTO v_count FROM school_educator_class_assignments WHERE class_id=p_class_id
    AND academic_year=v_class.academic_year AND lower(btrim(subject))=lower(btrim(v_subject.name));
  IF p_assignment_id IS NULL AND v_count>0 THEN
    RAISE EXCEPTION 'This subject already has a teacher. Reload and choose Change teacher.' USING ERRCODE='40001';
  END IF;
  IF p_assignment_id IS NOT NULL THEN
    SELECT * INTO v_assignment FROM school_educator_class_assignments WHERE id=p_assignment_id AND class_id=p_class_id
      AND academic_year=v_class.academic_year AND lower(btrim(subject))=lower(btrim(v_subject.name)) FOR UPDATE;
    IF NOT FOUND OR v_count<>1 THEN RAISE EXCEPTION 'The assignment changed or has duplicates. Reload and review it before saving.' USING ERRCODE='40001'; END IF;
    UPDATE school_educator_class_assignments SET educator_id=p_educator_id, subject=v_subject.name,
      is_primary=p_is_primary, assigned_by=p_assigned_by, assigned_at=now()
      WHERE id=p_assignment_id RETURNING * INTO v_assignment;
  ELSE
    INSERT INTO school_educator_class_assignments(educator_id,class_id,subject,academic_year,is_primary,assigned_by)
      VALUES(p_educator_id,p_class_id,v_subject.name,v_class.academic_year,p_is_primary,p_assigned_by) RETURNING * INTO v_assignment;
  END IF;
  RETURN to_jsonb(v_assignment);
END $$;
REVOKE ALL ON FUNCTION public.save_school_teacher_assignment(uuid,uuid,uuid,uuid,uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_school_teacher_assignment(uuid,uuid,uuid,uuid,uuid,uuid,boolean) TO service_role;

-- Append a class link atomically without overwriting other class assignments.
CREATE OR REPLACE FUNCTION public.link_school_assignment_subject(p_school_id uuid,p_class_id uuid,p_subject_id uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public AS $$
DECLARE v_subject curriculum_subjects%ROWTYPE;
BEGIN
  PERFORM id FROM organizations WHERE id=p_school_id AND organization_type='school' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'School not found' USING ERRCODE='22023'; END IF;
  PERFORM id FROM school_classes WHERE id=p_class_id AND school_id=p_school_id AND account_status='active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Select an active class in your school' USING ERRCODE='22023'; END IF;
  UPDATE curriculum_subjects SET class_ids=CASE WHEN p_class_id=ANY(class_ids) THEN class_ids ELSE array_append(class_ids,p_class_id) END,
    updated_at=now() WHERE id=p_subject_id AND school_id=p_school_id AND is_active RETURNING * INTO v_subject;
  IF NOT FOUND THEN RAISE EXCEPTION 'Subject not found in your school' USING ERRCODE='22023'; END IF;
  RETURN to_jsonb(v_subject);
END $$;
REVOKE ALL ON FUNCTION public.link_school_assignment_subject(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.link_school_assignment_subject(uuid,uuid,uuid) TO service_role;

-- Existing consumers store subject names. Keep those names in sync and prevent
-- removing a class link or deactivating a subject while it still has teachers.
CREATE OR REPLACE FUNCTION public.sync_school_assignment_subject()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF OLD.school_id IS NULL THEN RETURN NEW; END IF;
  IF EXISTS(SELECT 1 FROM school_educator_class_assignments a JOIN school_classes c ON c.id=a.class_id
    WHERE c.school_id=OLD.school_id AND lower(btrim(a.subject))=lower(btrim(OLD.name))
      AND (NEW.is_active IS NOT TRUE OR NOT(a.class_id=ANY(NEW.class_ids))))
  THEN RAISE EXCEPTION 'Remove teacher assignments before unlinking or deactivating this subject' USING ERRCODE='22023'; END IF;
  IF OLD.name IS DISTINCT FROM NEW.name THEN
    UPDATE school_educator_class_assignments a SET subject=NEW.name FROM school_classes c
      WHERE c.id=a.class_id AND c.school_id=OLD.school_id AND lower(btrim(a.subject))=lower(btrim(OLD.name));
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS sync_school_assignment_subject ON public.curriculum_subjects;
CREATE TRIGGER sync_school_assignment_subject BEFORE UPDATE OF name,class_ids,is_active ON public.curriculum_subjects
FOR EACH ROW EXECUTE FUNCTION public.sync_school_assignment_subject();
REVOKE ALL ON FUNCTION public.sync_school_assignment_subject() FROM PUBLIC,anon,authenticated;

-- Also protect older assignment writers: the existing unique constraint includes
-- educator_id and therefore allows different teachers for the same class subject.
CREATE OR REPLACE FUNCTION public.enforce_single_school_subject_teacher()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE v_class school_classes%ROWTYPE;
BEGIN
  SELECT * INTO v_class FROM school_classes WHERE id=NEW.class_id FOR UPDATE;
  IF NOT FOUND OR NEW.academic_year IS DISTINCT FROM v_class.academic_year THEN
    RAISE EXCEPTION 'Assignment academic year must match its class' USING ERRCODE='22023';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM school_educators WHERE id=NEW.educator_id AND school_id=v_class.school_id AND account_status='active' AND role IN ('subject_teacher','class_teacher')) THEN
    RAISE EXCEPTION 'Select an active subject teacher or class teacher in the same school as the class' USING ERRCODE='22023';
  END IF;
  IF EXISTS(SELECT 1 FROM school_educator_class_assignments WHERE class_id=NEW.class_id
    AND academic_year=NEW.academic_year AND lower(btrim(subject))=lower(btrim(NEW.subject)) AND id<>NEW.id) THEN
    RAISE EXCEPTION 'This subject already has a teacher for this class and academic year' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS enforce_single_school_subject_teacher ON public.school_educator_class_assignments;
CREATE TRIGGER enforce_single_school_subject_teacher BEFORE INSERT OR UPDATE OF educator_id,class_id,subject,academic_year
ON public.school_educator_class_assignments FOR EACH ROW EXECUTE FUNCTION public.enforce_single_school_subject_teacher();
REVOKE ALL ON FUNCTION public.enforce_single_school_subject_teacher() FROM PUBLIC,anon,authenticated;
COMMIT;
