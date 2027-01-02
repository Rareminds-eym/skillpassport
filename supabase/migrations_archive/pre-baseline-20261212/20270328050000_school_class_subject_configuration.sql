BEGIN;

ALTER TABLE public.curriculum_subjects
  ADD COLUMN IF NOT EXISTS subject_type text NOT NULL DEFAULT 'core',
  ADD COLUMN IF NOT EXISTS class_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.curriculum_subjects'::regclass AND conname='curriculum_subjects_subject_type_check') THEN
    ALTER TABLE public.curriculum_subjects ADD CONSTRAINT curriculum_subjects_subject_type_check CHECK(subject_type IN ('core','elective','skill'));
  END IF;
END $$;
UPDATE public.curriculum_subjects SET subject_type = CASE
  WHEN description = 'elective subject' THEN 'elective' WHEN description = 'skill subject' THEN 'skill' ELSE subject_type END;
UPDATE public.curriculum_subjects s SET class_ids = ARRAY(
  SELECT DISTINCT sc.id FROM public.curriculums c JOIN public.school_classes sc
    ON sc.school_id=c.school_id AND sc.grade=c.class AND sc.academic_year=c.academic_year
  WHERE c.school_id=s.school_id AND c.subject=s.name AND sc.account_status='active'
) WHERE s.school_id IS NOT NULL AND cardinality(s.class_ids)=0;

CREATE OR REPLACE FUNCTION public.save_school_class_configuration(p_school_id uuid, p_id uuid, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  v_old school_classes%ROWTYPE; v_row school_classes%ROWTYPE;
  v_name text := btrim(p_data->>'name'); v_grade text := regexp_replace(btrim(p_data->>'grade'),'^(grade|class)[[:space:]]+','','i');
  v_year text := btrim(p_data->>'academicYear'); v_sections text[];
  v_section text; v_capacity int := (p_data->>'capacity')::int; v_count int;
  v_rows jsonb := '[]';
BEGIN
  PERFORM id FROM organizations WHERE id=p_school_id AND organization_type='school' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'School not found' USING ERRCODE='22023'; END IF;
  SELECT array_agg(DISTINCT upper(btrim(value))) INTO v_sections FROM jsonb_array_elements_text(p_data->'sections');
  IF v_name IS NULL OR length(v_name)<2 OR length(v_name)>100 OR v_grade IS NULL OR length(v_grade)=0 OR length(v_grade)>20
    OR v_year IS NULL OR v_year !~ '^[0-9]{4}-[0-9]{4}$' OR substring(v_year,6,4)::int<>substring(v_year,1,4)::int+1
    OR v_capacity IS NULL OR v_capacity<1 OR v_capacity>100 OR coalesce(cardinality(v_sections),0)=0
  THEN RAISE EXCEPTION 'Enter a class name, grade, consecutive academic year, sections and capacity between 1 and 100' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS(SELECT 1 FROM curriculum_academic_years WHERE (school_id=p_school_id OR school_id IS NULL) AND year=v_year AND is_active)
    AND NOT EXISTS(SELECT 1 FROM school_classes WHERE school_id=p_school_id AND academic_year=v_year AND account_status='active')
  THEN RAISE EXCEPTION 'Configure an active academic year first' USING ERRCODE='22023'; END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO v_old FROM school_classes WHERE id=p_id AND school_id=p_school_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Class not found in your school' USING ERRCODE='22023'; END IF;
    IF cardinality(v_sections)<>1 THEN RAISE EXCEPTION 'Edit one section at a time; add other sections as new classes' USING ERRCODE='22023'; END IF;
    SELECT count(*) INTO v_count FROM learners WHERE school_class_id=p_id AND is_deleted IS NOT TRUE;
    IF v_capacity<v_count THEN RAISE EXCEPTION 'Capacity cannot be smaller than the enrolled learner count (%)',v_count USING ERRCODE='22023'; END IF;
    IF (v_old.grade<>v_grade OR v_old.academic_year<>v_year) AND
      (v_count>0 OR EXISTS(SELECT 1 FROM lesson_plans WHERE class_id=p_id)
        OR EXISTS(SELECT 1 FROM curriculums WHERE school_id=p_school_id AND class=v_old.grade AND academic_year=v_old.academic_year))
    THEN RAISE EXCEPTION 'Grade and academic year cannot change while learners, curricula or lesson plans use this class' USING ERRCODE='22023'; END IF;
  END IF;
  FOREACH v_section IN ARRAY v_sections LOOP
    IF v_section !~ '^[A-Z0-9]{1,5}$' THEN RAISE EXCEPTION 'Sections must contain 1 to 5 letters or numbers' USING ERRCODE='22023'; END IF;
    IF EXISTS(SELECT 1 FROM school_classes WHERE school_id=p_school_id AND lower(grade)=lower(v_grade)
      AND upper(section)=v_section AND academic_year=v_year AND (p_id IS NULL OR id<>p_id))
    THEN RAISE EXCEPTION 'Grade %, section %, academic year % already exists',v_grade,v_section,v_year USING ERRCODE='23505'; END IF;
    IF p_id IS NULL THEN
      INSERT INTO school_classes(school_id,name,grade,section,academic_year,max_learners,account_status,metadata)
      VALUES(p_school_id,v_name||' - '||v_section,v_grade,v_section,v_year,v_capacity,'active',jsonb_build_object('base_name',v_name)) RETURNING * INTO v_row;
    ELSE
      UPDATE school_classes SET name=v_name||' - '||v_section,grade=v_grade,section=v_section,academic_year=v_year,max_learners=v_capacity,
        metadata=coalesce(metadata,'{}')||jsonb_build_object('base_name',v_name),updated_at=now()
      WHERE id=p_id AND school_id=p_school_id RETURNING * INTO v_row;
      UPDATE learners SET section=v_section WHERE school_class_id=p_id AND school_id=p_school_id;
    END IF;
    v_rows := v_rows || to_jsonb(v_row);
  END LOOP;
  RETURN v_rows;
END $$;

CREATE OR REPLACE FUNCTION public.save_school_subject_configuration(p_school_id uuid,p_id uuid,p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
  v_old curriculum_subjects%ROWTYPE; v_row curriculum_subjects%ROWTYPE;
  v_name text:=btrim(p_data->>'name'); v_code text:=upper(btrim(p_data->>'code'));
  v_type text:=p_data->>'type'; v_classes uuid[];
BEGIN
  PERFORM id FROM organizations WHERE id=p_school_id AND organization_type='school' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'School not found' USING ERRCODE='22023'; END IF;
  SELECT array_agg(DISTINCT value::uuid) INTO v_classes FROM jsonb_array_elements_text(p_data->'classes');
  IF v_name IS NULL OR length(v_name)<2 OR length(v_name)>100 OR v_code IS NULL OR v_code !~ '^[A-Z0-9_-]{1,30}$'
    OR v_type IS NULL OR v_type NOT IN ('core','elective','skill') OR coalesce(cardinality(v_classes),0)=0
  THEN RAISE EXCEPTION 'Enter subject name, code, type and at least one class' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM unnest(v_classes) selected(id) WHERE NOT EXISTS(
    SELECT 1 FROM school_classes WHERE id=selected.id AND school_id=p_school_id AND account_status='active'))
  THEN RAISE EXCEPTION 'All selected classes must belong to your school and be active' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM curriculum_subjects WHERE school_id=p_school_id AND (lower(name)=lower(v_name) OR upper(subject_code)=v_code) AND (p_id IS NULL OR id<>p_id))
  THEN RAISE EXCEPTION 'A subject with this name or code already exists; edit or reactivate it instead' USING ERRCODE='23505'; END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO v_old FROM curriculum_subjects WHERE id=p_id AND school_id=p_school_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Subject not found in your school; shared subjects are read-only' USING ERRCODE='22023'; END IF;
    -- A configured subject cannot be detached from classes that already use its curriculum.
    IF EXISTS(SELECT 1 FROM unnest(v_old.class_ids) old_class(id) JOIN school_classes sc ON sc.id=old_class.id
      WHERE NOT(old_class.id=ANY(v_classes)) AND EXISTS(SELECT 1 FROM curriculums c
        WHERE c.school_id=p_school_id AND c.subject=v_old.name AND c.class=sc.grade AND c.academic_year=sc.academic_year))
    THEN RAISE EXCEPTION 'A class with an existing curriculum cannot be removed from this subject' USING ERRCODE='22023'; END IF;
    UPDATE curriculum_subjects SET name=v_name,subject_code=v_code,subject_type=v_type,class_ids=v_classes,updated_at=now()
      WHERE id=p_id AND school_id=p_school_id RETURNING * INTO v_row;
    IF v_old.name<>v_name THEN
      UPDATE curriculums SET subject=v_name WHERE school_id=p_school_id AND subject=v_old.name;
      UPDATE lesson_plans SET subject=v_name WHERE subject=v_old.name AND class_id IN (SELECT id FROM school_classes WHERE school_id=p_school_id);
    END IF;
  ELSE
    INSERT INTO curriculum_subjects(school_id,name,subject_code,subject_type,class_ids,description,is_active)
      VALUES(p_school_id,v_name,v_code,v_type,v_classes,coalesce(p_data->>'description',''),true) RETURNING * INTO v_row;
  END IF;
  RETURN to_jsonb(v_row);
END $$;

CREATE OR REPLACE FUNCTION public.delete_school_class_configuration(p_school_id uuid,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  PERFORM id FROM organizations WHERE id=p_school_id AND organization_type='school' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'School not found' USING ERRCODE='22023'; END IF;
  PERFORM id FROM school_classes WHERE id=p_id AND school_id=p_school_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Class not found in your school' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM learners WHERE school_class_id=p_id AND is_deleted IS NOT TRUE)
    OR EXISTS(SELECT 1 FROM lesson_plans WHERE class_id=p_id)
    OR EXISTS(SELECT 1 FROM timetable_slots WHERE class_id=p_id)
  THEN RAISE EXCEPTION 'This class has learners, lesson plans or timetable entries; move or remove those records before deleting it' USING ERRCODE='22023'; END IF;
  UPDATE curriculum_subjects SET class_ids=array_remove(class_ids,p_id) WHERE school_id=p_school_id AND p_id=ANY(class_ids);
  DELETE FROM school_classes WHERE id=p_id AND school_id=p_school_id;
  RETURN jsonb_build_object('success',true);
END $$;

REVOKE ALL ON FUNCTION public.save_school_class_configuration(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.save_school_subject_configuration(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.delete_school_class_configuration(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_school_class_configuration(uuid,uuid,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_school_subject_configuration(uuid,uuid,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_school_class_configuration(uuid,uuid) TO service_role;
COMMIT;
