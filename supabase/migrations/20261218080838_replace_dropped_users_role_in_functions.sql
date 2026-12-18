-- Replace reads of the dropped public.users.role column inside database functions.
--
-- 20261209114323_drop_users_role_column removed users.role, but SQL/plpgsql function bodies are not
-- dependency-tracked, so these functions kept compiling and now fail at call time with
-- "column u.role does not exist". The visible symptom: external_teaching_college_admin() errors,
-- the API reads the error as "not an admin" and college admins get "College administration required"
-- (bulk attendance import, session creation, ...). Roles now live in public.user_roles_shadow, scoped
-- per organization; a user's role is matched within that user's own organization, as users.role was.
-- Function bodies below are otherwise unchanged. handle_new_auth_user() only mentions users.role in a
-- comment and is intentionally not touched.

CREATE OR REPLACE FUNCTION public.user_has_role(p_user_id uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    JOIN public.user_roles_shadow r
      ON r.user_id = u.id AND r.organization_id IS NOT DISTINCT FROM u."organizationId"
    WHERE u.id = p_user_id AND r.role_name = ANY (p_roles)
  );
$$;
REVOKE ALL ON FUNCTION public.user_has_role(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.user_has_role(uuid, text[]) TO authenticated, service_role;

-- ai_worksheet_educator_scope(uuid)
CREATE OR REPLACE FUNCTION public.ai_worksheet_educator_scope(p_user_id uuid)
 RETURNS TABLE(organization_id uuid, organization_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE ids uuid[];
BEGIN
 SELECT array_agg(DISTINCT candidate.id) INTO ids FROM (
  SELECT cl."collegeId" id FROM college_lecturers cl WHERE cl.user_id=p_user_id AND cl."accountStatus"='active'
  UNION SELECT se.school_id FROM school_educators se WHERE se.user_id=p_user_id AND se.account_status='active'
  UNION SELECT s.organization_id FROM organization_staff s WHERE s.user_id=p_user_id AND s.account_status='active'
 ) candidate JOIN organization_members m ON m.organization_id=candidate.id AND m.user_id=p_user_id AND m.status='active'
 JOIN users u ON u.id=p_user_id AND public.user_has_role(u.id, ARRAY['educator','college_educator','school_educator']);
 IF COALESCE(cardinality(ids),0)<>1 THEN RAISE EXCEPTION 'A single active educator college or school profile is required'; END IF;
 RETURN QUERY SELECT o.id,o.name::text FROM organizations o WHERE o.id=ids[1];
END $function$

;

-- can_access_course_ai(uuid,uuid)
CREATE OR REPLACE FUNCTION public.can_access_course_ai(p_user_id uuid, p_course_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT EXISTS(SELECT 1 FROM courses c WHERE c.course_id=p_course_id AND c.deleted_at IS NULL AND (
   EXISTS(SELECT 1 FROM course_enrollments e WHERE e.course_id=c.course_id AND (e.learner_id=p_user_id OR EXISTS(SELECT 1 FROM public.learners l WHERE l.id=e.learner_id AND l.user_id=p_user_id)) AND e.status IN ('active','in_progress','completed'))
   OR (c.status='Active' AND EXISTS(SELECT 1 FROM public.demo_course_access a JOIN public.learners l ON l.id=a.learner_id WHERE a.course_id=c.course_id AND a.is_enabled AND l.user_id=p_user_id))
   OR c.educator_id=p_user_id
   OR EXISTS(SELECT 1 FROM school_educators se WHERE se.id=c.educator_id AND se.user_id=p_user_id AND se.account_status='active')
   OR EXISTS(SELECT 1 FROM course_enrollments e WHERE e.course_id=c.course_id AND e.educator_id=p_user_id AND e.status='active')
   OR (c.status='Active' AND EXISTS(SELECT 1 FROM users u JOIN organization_members om ON om.user_id=u.id AND om.status='active'
    WHERE u.id=p_user_id AND public.user_has_role(u.id, ARRAY['educator','school_educator','college_educator']) AND (c.school_id IS NULL OR c.school_id=om.organization_id)
    AND (EXISTS(SELECT 1 FROM school_educators se WHERE se.user_id=u.id AND se.school_id=om.organization_id AND se.account_status='active')
     OR EXISTS(SELECT 1 FROM college_lecturers cl WHERE cl.user_id=u.id AND cl."collegeId"=om.organization_id AND cl."accountStatus"='active')
     OR EXISTS(SELECT 1 FROM organization_staff os WHERE os.user_id=u.id AND os.organization_id=om.organization_id AND os.account_status='active'))))
 ));
$function$

;

-- college_course_workflow(uuid,text,jsonb)
CREATE OR REPLACE FUNCTION public.college_course_workflow(p_actor uuid, p_action text, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  org uuid; admin boolean; lecturer uuid; cid uuid; cur public.college_curriculums;
  req jsonb; remaining jsonb; request_actor uuid; request_entity uuid; existing jsonb; proposed jsonb; row jsonb; unit_row jsonb; outcome_row jsonb;
  course_uuid uuid; unit_uuid uuid; result jsonb := '[]'; mapping public.college_course_mappings;
BEGIN
  SELECT u."organizationId",public.user_has_role(u.id, ARRAY['college_admin']) INTO org,admin FROM public.users u
    WHERE u.id=p_actor AND coalesce(u."isActive",false);
  IF NOT FOUND THEN RAISE EXCEPTION 'Active user required' USING ERRCODE='42501'; END IF;
  SELECT l.id INTO lecturer FROM public.college_lecturers l WHERE l.user_id=p_actor AND l."collegeId"=org LIMIT 1;

  IF p_action='courses' THEN
    RETURN jsonb_build_object('isCollegeEducator',lecturer IS NOT NULL,'courses',coalesce((
      SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT DISTINCT c.id AS id,c.course_name AS title,c.course_code AS code,c.description,'institution'::text AS ownership,
          c.college_id, m.program_id,m.semester,
          EXISTS(SELECT 1 FROM public.college_course_mappings em WHERE em.course_id=c.id AND em.program_id=m.program_id
            AND em.faculty_id IN (lecturer,p_actor) AND em.faculty_access='edit') AS can_propose_edits
        FROM public.college_course_mappings m JOIN public.college_courses c ON c.id=m.course_id
        WHERE m.faculty_id IN (lecturer,p_actor) AND c.college_id=org AND c.is_active
        UNION ALL
        SELECT DISTINCT c.course_id,c.title,c.code,c.description,'rareminds',NULL::uuid,NULL::uuid,NULL::integer,false
        FROM public.courses c WHERE c.deleted_at IS NULL AND (
          c.educator_id=p_actor OR EXISTS(SELECT 1 FROM public.course_co_educators ce WHERE ce.course_id=c.course_id AND ce.educator_id=p_actor)
          OR EXISTS(SELECT 1 FROM public.organization_staff s JOIN public.organization_staff_assignments sa ON sa.staff_id=s.id
            WHERE s.user_id=p_actor AND sa.assigned_courses @> jsonb_build_array(c.course_id::text)
            AND public.external_teaching_mapping_valid(sa.id,s.id,sa.college_id,sa.section_id,c.course_id,(now() AT TIME ZONE 'Asia/Kolkata')::date))
        )
      ) x),'[]'::jsonb));
  END IF;

  IF p_action='admin-overview' THEN
    IF NOT coalesce(admin,false) OR org IS NULL THEN RAISE EXCEPTION 'College admin required' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object(
      'mappings',coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT m.id,m.faculty_access,m.program_id,m.semester,c.course_name,c.course_code,
          concat_ws(' ',l.first_name,l.last_name) AS faculty_name,l.email
        FROM public.college_course_mappings m JOIN public.college_courses c ON c.id=m.course_id
        LEFT JOIN public.college_lecturers l ON (l.id=m.faculty_id OR l.user_id=m.faculty_id) AND l."collegeId"=org
        WHERE c.college_id=org AND m.faculty_id IS NOT NULL ORDER BY c.course_name,m.semester
      ) x),'[]'),
      'requests',coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT r->>'id' AS id,cc.id AS curriculum_id,c.course_name,u.email AS requester_email,
          CASE WHEN r->>'change_type' IN ('unit_edit','unit_add') THEN 'unit' ELSE 'outcome' END AS entity_type,
          r->>'change_type' AS change_type,r->'data'->'before' AS before_data,r->'data'->'after' AS proposed_data,r->>'timestamp' AS created_at
        FROM public.college_curriculums cc
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(cc.pending_changes,'[]')) AS changes(r)
        JOIN public.college_courses c ON c.id=cc.course_id
        JOIN public.users u ON u.id=(r->>'requested_by')::uuid
        WHERE cc.college_id=org AND r->>'source'='faculty_course' AND coalesce(r->>'status','pending')='pending'
        ORDER BY r->>'timestamp'
      ) x),'[]'));

  END IF;

  IF p_action='set-access' THEN
    IF NOT coalesce(admin,false) OR p_payload->>'access' NOT IN ('read','edit') THEN RAISE EXCEPTION 'Invalid permission' USING ERRCODE='42501'; END IF;
    UPDATE public.college_course_mappings m SET faculty_access=p_payload->>'access',updated_by=p_actor,updated_at=now()
      FROM public.college_courses c WHERE m.id=(p_payload->>'mappingId')::uuid AND c.id=m.course_id AND c.college_id=org;
    IF NOT FOUND THEN RAISE EXCEPTION 'Mapping not found' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('updated',true);
  END IF;

  IF p_action='import' THEN
    IF NOT coalesce(admin,false) THEN RAISE EXCEPTION 'College admin required' USING ERRCODE='42501'; END IF;
    PERFORM 1 FROM public.programs p JOIN public.departments d ON d.id=p.department_id
      WHERE p.id=(p_payload->>'programId')::uuid AND d.id=(p_payload->>'departmentId')::uuid AND d.college_id=org;
    IF NOT FOUND THEN RAISE EXCEPTION 'Program does not belong to this department and college' USING ERRCODE='42501'; END IF;
    -- Serialize imports in a program, including creation of previously absent rows.
    PERFORM pg_advisory_xact_lock(hashtextextended(org::text||':'||(p_payload->>'programId'),0));
    FOR row IN SELECT value FROM jsonb_array_elements(p_payload->'courses') LOOP
      course_uuid:=NULL;
      SELECT id INTO course_uuid FROM public.college_courses WHERE college_id=org AND course_code=row->>'code' FOR UPDATE;
      IF course_uuid IS NULL THEN
        INSERT INTO public.college_courses(college_id,course_code,course_name,credits,description,created_by)
          VALUES(org,row->>'code',row->>'title',(row->>'credits')::numeric,coalesce(row->>'description',''),p_actor) RETURNING id INTO course_uuid;
      ELSIF EXISTS(SELECT 1 FROM public.college_courses WHERE id=course_uuid
        AND (course_name IS DISTINCT FROM row->>'title' OR credits IS DISTINCT FROM (row->>'credits')::numeric)) THEN
        RAISE EXCEPTION 'Existing course name or credits differ for %. Match the catalogue before importing.',row->>'code' USING ERRCODE='22023';
      END IF;
      SELECT * INTO mapping FROM public.college_course_mappings WHERE course_id=course_uuid
        AND program_id=(p_payload->>'programId')::uuid AND semester=(p_payload->>'semester')::integer FOR UPDATE;
      IF FOUND AND mapping.is_locked THEN RAISE EXCEPTION 'Course mapping is locked: %',row->>'code' USING ERRCODE='22023'; END IF;
      IF NOT FOUND THEN
        INSERT INTO public.college_course_mappings(course_id,program_id,semester,offering_type,created_by)
          VALUES(course_uuid,(p_payload->>'programId')::uuid,(p_payload->>'semester')::integer,'core',p_actor);
      END IF;
      IF EXISTS(SELECT 1 FROM public.college_curriculums WHERE course_id=course_uuid AND program_id=(p_payload->>'programId')::uuid
        AND academic_year=p_payload->>'academicYear') THEN
        RAISE EXCEPTION 'Curriculum already exists for %. Import cancelled; existing content was preserved.',row->>'code' USING ERRCODE='23505';
      END IF;
      INSERT INTO public.college_curriculums(college_id,department_id,program_id,course_id,academic_year,created_by)
        VALUES(org,(p_payload->>'departmentId')::uuid,(p_payload->>'programId')::uuid,course_uuid,p_payload->>'academicYear',p_actor) RETURNING id INTO cid;
      FOR unit_row IN SELECT value FROM jsonb_array_elements(row->'units') LOOP
        INSERT INTO public.college_curriculum_units(curriculum_id,name,code,description,credits,estimated_duration,duration_unit,order_index,created_by)
          VALUES(cid,unit_row->>'name',unit_row->>'code',unit_row->>'description',(unit_row->>'credits')::numeric,
            (unit_row->>'duration')::integer,'hours',(unit_row->>'order')::integer,p_actor) RETURNING id INTO unit_uuid;
        FOR outcome_row IN SELECT value FROM jsonb_array_elements(unit_row->'outcomes') LOOP
          INSERT INTO public.college_curriculum_outcomes(curriculum_id,unit_id,outcome_text,bloom_level,assessment_mappings)
            VALUES(cid,unit_uuid,outcome_row->>'text',outcome_row->>'bloomLevel',coalesce(outcome_row->'assessments','[]'));
        END LOOP;
      END LOOP;
      result:=result||jsonb_build_array(jsonb_build_object('courseId',course_uuid,'curriculumId',cid));
    END LOOP;
    RETURN result;
  END IF;

  IF p_action='propose-add' THEN
    IF lecturer IS NULL OR NOT EXISTS(SELECT 1 FROM public.college_course_mappings m JOIN public.college_courses c ON c.id=m.course_id
      WHERE m.course_id=(p_payload->>'courseId')::uuid AND m.program_id=(p_payload->>'programId')::uuid
      AND m.faculty_id IN(lecturer,p_actor) AND m.faculty_access='edit' AND NOT m.is_locked AND c.college_id=org AND c.is_active) THEN
      RAISE EXCEPTION 'Edit permission on an unlocked assigned course is required' USING ERRCODE='42501'; END IF;
    IF length(trim(coalesce(p_payload->>'academicYear',''))) NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'Academic year required' USING ERRCODE='22023'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(org::text||':'||(p_payload->>'programId')||':'||(p_payload->>'courseId')||':'||(p_payload->>'academicYear'),0));
    IF p_payload->>'curriculumId' IS NOT NULL THEN
      SELECT * INTO cur FROM public.college_curriculums WHERE id=(p_payload->>'curriculumId')::uuid AND college_id=org
        AND course_id=(p_payload->>'courseId')::uuid AND program_id=(p_payload->>'programId')::uuid AND academic_year=p_payload->>'academicYear' FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Curriculum does not match this course' USING ERRCODE='42501'; END IF;
    ELSE
      SELECT * INTO cur FROM public.college_curriculums WHERE college_id=org AND course_id=(p_payload->>'courseId')::uuid
        AND program_id=(p_payload->>'programId')::uuid AND academic_year=p_payload->>'academicYear' FOR UPDATE;
      IF NOT FOUND THEN
        INSERT INTO public.college_curriculums(college_id,department_id,program_id,course_id,academic_year,created_by)
          SELECT org,p.department_id,p.id,(p_payload->>'courseId')::uuid,p_payload->>'academicYear',p_actor FROM public.programs p
          JOIN public.departments d ON d.id=p.department_id WHERE p.id=(p_payload->>'programId')::uuid AND d.college_id=org RETURNING * INTO cur;
        IF NOT FOUND THEN RAISE EXCEPTION 'Program not found' USING ERRCODE='42501'; END IF;
      END IF;
    END IF;
    IF p_payload->>'entityType'='unit' THEN
      IF length(trim(coalesce(p_payload->>'name',''))) NOT BETWEEN 1 AND 255 OR length(trim(coalesce(p_payload->>'code',''))) NOT BETWEEN 1 AND 50
        OR length(coalesce(p_payload->>'description',''))>10000 OR jsonb_typeof(coalesce(p_payload->'outcomes','[]'))<>'array'
        OR jsonb_array_length(coalesce(p_payload->'outcomes','[]'))>100 THEN RAISE EXCEPTION 'Invalid unit' USING ERRCODE='22023'; END IF;
      FOR outcome_row IN SELECT value FROM jsonb_array_elements(coalesce(p_payload->'outcomes','[]')) LOOP
        IF jsonb_typeof(outcome_row)='string' THEN
          IF length(trim(outcome_row#>>'{}')) NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Invalid learning outcome' USING ERRCODE='22023'; END IF;
        ELSIF jsonb_typeof(outcome_row)='object' THEN
          IF length(trim(coalesce(outcome_row->>'text',''))) NOT BETWEEN 1 AND 10000
            OR coalesce(outcome_row->>'bloomLevel','') NOT IN ('','Remember','Understand','Apply','Analyze','Evaluate','Create')
            OR jsonb_typeof(coalesce(outcome_row->'assessments','[]'))<>'array'
            OR jsonb_array_length(coalesce(outcome_row->'assessments','[]'))>20 THEN RAISE EXCEPTION 'Invalid learning outcome' USING ERRCODE='22023'; END IF;
        ELSE RAISE EXCEPTION 'Invalid learning outcome' USING ERRCODE='22023'; END IF;
      END LOOP;
      IF EXISTS(SELECT 1 FROM public.college_curriculum_units WHERE curriculum_id=cur.id AND lower(code)=lower(trim(p_payload->>'code')))
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(cur.pending_changes,'[]')) r WHERE r->>'change_type'='unit_add' AND lower(r->'data'->'after'->>'code')=lower(trim(p_payload->>'code'))) THEN
        RAISE EXCEPTION 'Unit code already exists or awaits approval' USING ERRCODE='23505'; END IF;
      proposed:=jsonb_build_object('name',trim(p_payload->>'name'),'code',trim(p_payload->>'code'),'description',coalesce(p_payload->>'description',''),'outcomes',coalesce(p_payload->'outcomes','[]'));
    ELSIF p_payload->>'entityType'='outcome' THEN
      IF NOT EXISTS(SELECT 1 FROM public.college_curriculum_units WHERE id=(p_payload->>'unitId')::uuid AND curriculum_id=cur.id)
        OR length(trim(coalesce(p_payload->>'outcome_text',''))) NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Valid unit and learning outcome required' USING ERRCODE='22023'; END IF;
      IF coalesce(p_payload->>'bloom_level','') NOT IN ('','Remember','Understand','Apply','Analyze','Evaluate','Create') THEN RAISE EXCEPTION 'Invalid Bloom level' USING ERRCODE='22023'; END IF;
      IF jsonb_typeof(coalesce(p_payload->'assessment_mappings','[]'))<>'array' OR jsonb_array_length(coalesce(p_payload->'assessment_mappings','[]'))>20 THEN RAISE EXCEPTION 'Invalid assessment mappings' USING ERRCODE='22023'; END IF;
      proposed:=jsonb_build_object('unit_id',p_payload->>'unitId','outcome_text',trim(p_payload->>'outcome_text'),
        'bloom_level',nullif(p_payload->>'bloom_level',''),'assessment_mappings',coalesce(p_payload->'assessment_mappings','[]'));
    ELSE RAISE EXCEPTION 'Invalid addition type' USING ERRCODE='22023'; END IF;
    course_uuid:=gen_random_uuid();
    req:=jsonb_build_object('id',course_uuid,'source','faculty_course','change_type',CASE WHEN p_payload->>'entityType'='unit' THEN 'unit_add' ELSE 'outcome_add' END,
      'entity_id',gen_random_uuid(),'data',jsonb_build_object('before','{}'::jsonb,'after',proposed),'requested_by',p_actor,
      'requester_name',(SELECT email FROM public.users WHERE id=p_actor),'request_message','Faculty curriculum addition','timestamp',now(),'status','pending');
    UPDATE public.college_curriculums SET pending_changes=coalesce(pending_changes,'[]')||jsonb_build_array(req),has_pending_changes=true,updated_at=now() WHERE id=cur.id;
    RETURN jsonb_build_object('requestId',course_uuid,'curriculumId',cur.id,'status','pending');
  END IF;

  IF p_action='review' THEN
    IF NOT coalesce(admin,false) OR p_payload->>'decision' NOT IN ('approved','rejected') THEN RAISE EXCEPTION 'College admin required' USING ERRCODE='42501'; END IF;
    -- Lock the curriculum before reading or changing its pending/history arrays.
    SELECT cc.* INTO cur FROM public.college_curriculums cc WHERE cc.college_id=org
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(cc.pending_changes,'[]')) r
        WHERE r->>'id'=p_payload->>'requestId' AND r->>'source'='faculty_course' AND coalesce(r->>'status','pending')='pending')
      FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Request is no longer pending' USING ERRCODE='22023'; END IF;
    SELECT r INTO req FROM jsonb_array_elements(coalesce(cur.pending_changes,'[]')) r
      WHERE r->>'id'=p_payload->>'requestId' AND r->>'source'='faculty_course' AND coalesce(r->>'status','pending')='pending';
    IF req IS NULL THEN RAISE EXCEPTION 'Request is no longer pending' USING ERRCODE='22023'; END IF;
    request_actor:=(req->>'requested_by')::uuid;
    request_entity:=(req->>'entity_id')::uuid;
    IF request_actor=p_actor THEN RAISE EXCEPTION 'Self approval is not allowed' USING ERRCODE='42501'; END IF;
    IF p_payload->>'decision'='approved' THEN
      IF NOT EXISTS(SELECT 1 FROM public.college_course_mappings m JOIN public.college_lecturers l ON m.faculty_id IN(l.id,l.user_id)
        WHERE l.user_id=request_actor AND l."collegeId"=org AND m.course_id=cur.course_id AND m.program_id=cur.program_id AND m.faculty_access='edit') THEN
        RAISE EXCEPTION 'Educator no longer has edit permission' USING ERRCODE='42501'; END IF;
      proposed:=req->'data'->'after';
      IF req->>'change_type'='unit_add' THEN
        IF EXISTS(SELECT 1 FROM public.college_curriculum_units WHERE curriculum_id=cur.id AND lower(code)=lower(proposed->>'code')) THEN RAISE EXCEPTION 'Unit code already exists' USING ERRCODE='23505'; END IF;
        INSERT INTO public.college_curriculum_units(id,curriculum_id,name,code,description,credits,estimated_duration,duration_unit,order_index,created_by)
          VALUES(request_entity,cur.id,proposed->>'name',proposed->>'code',proposed->>'description',0,0,'hours',
            coalesce((SELECT max(order_index)+1 FROM public.college_curriculum_units WHERE curriculum_id=cur.id),0),request_actor);
        FOR outcome_row IN SELECT value FROM jsonb_array_elements(coalesce(proposed->'outcomes','[]')) LOOP
          INSERT INTO public.college_curriculum_outcomes(curriculum_id,unit_id,outcome_text,bloom_level,assessment_mappings)
            VALUES(cur.id,request_entity,CASE WHEN jsonb_typeof(outcome_row)='string' THEN outcome_row#>>'{}' ELSE outcome_row->>'text' END,
              CASE WHEN jsonb_typeof(outcome_row)='object' THEN nullif(outcome_row->>'bloomLevel','') END,
              CASE WHEN jsonb_typeof(outcome_row)='object' THEN coalesce(outcome_row->'assessments','[]') ELSE '[]'::jsonb END);
        END LOOP;
      ELSIF req->>'change_type'='outcome_add' THEN
        IF NOT EXISTS(SELECT 1 FROM public.college_curriculum_units WHERE id=(proposed->>'unit_id')::uuid AND curriculum_id=cur.id) THEN RAISE EXCEPTION 'Unit no longer exists' USING ERRCODE='40001'; END IF;
        INSERT INTO public.college_curriculum_outcomes(id,curriculum_id,unit_id,outcome_text,bloom_level,assessment_mappings) VALUES(request_entity,cur.id,(proposed->>'unit_id')::uuid,proposed->>'outcome_text',proposed->>'bloom_level',coalesce(proposed->'assessment_mappings','[]'));
      ELSE

      IF req->>'change_type'='unit_edit' THEN
        SELECT to_jsonb(u) INTO existing FROM public.college_curriculum_units u WHERE id=request_entity AND curriculum_id=cur.id FOR UPDATE;
      ELSE
        SELECT to_jsonb(o) INTO existing FROM public.college_curriculum_outcomes o WHERE id=request_entity AND curriculum_id=cur.id FOR UPDATE;
      END IF;
      IF existing IS NULL OR existing IS DISTINCT FROM req->'data'->'before' THEN RAISE EXCEPTION 'Content changed since this proposal. Ask the educator to submit again.' USING ERRCODE='40001'; END IF;
      proposed:=req->'data'->'after';
      IF req->>'change_type'='unit_edit' THEN
        UPDATE public.college_curriculum_units SET name=proposed->>'name',description=proposed->>'description',updated_at=now(),updated_by=p_actor WHERE id=request_entity;
      ELSE
        UPDATE public.college_curriculum_outcomes SET outcome_text=proposed->>'outcome_text',updated_at=now(),updated_by=p_actor WHERE id=request_entity;
      END IF;
      END IF;
    END IF;
    SELECT coalesce(jsonb_agg(r),'[]') INTO remaining FROM jsonb_array_elements(coalesce(cur.pending_changes,'[]')) r WHERE r->>'id' IS DISTINCT FROM p_payload->>'requestId';
    UPDATE public.college_curriculums SET
      pending_changes=remaining,has_pending_changes=jsonb_array_length(remaining)>0,
      change_history=coalesce(change_history,'[]')||jsonb_build_array(jsonb_build_object(
        'id',req->>'id','action',CASE WHEN p_payload->>'decision'='approved' THEN 'change_approved' ELSE 'change_rejected' END,
        'change_type',req->>'change_type','status',p_payload->>'decision','timestamp',now(),'user_id',p_actor,
        'review_notes',coalesce(p_payload->>'note',''),'applied',p_payload->>'decision'='approved','original_change',req)),
      version=coalesce(version,1)+CASE WHEN p_payload->>'decision'='approved' THEN 1 ELSE 0 END,updated_at=now()
      WHERE id=cur.id;
    RETURN jsonb_build_object('reviewed',true);
  END IF;

  cid:=(p_payload->>'curriculumId')::uuid;
  IF p_action='content' THEN
    RETURN coalesce((SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT cc.*,coalesce((SELECT jsonb_agg(to_jsonb(u) ORDER BY u.order_index) FROM public.college_curriculum_units u WHERE u.curriculum_id=cc.id),'[]') AS units,
        coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM public.college_curriculum_outcomes o WHERE o.curriculum_id=cc.id),'[]') AS outcomes
      FROM public.college_curriculums cc WHERE cc.course_id=(p_payload->>'courseId')::uuid AND cc.program_id=(p_payload->>'programId')::uuid
        AND cc.college_id=org AND EXISTS(SELECT 1 FROM public.college_course_mappings m WHERE m.course_id=cc.course_id AND m.program_id=cc.program_id AND m.faculty_id IN(lecturer,p_actor))
      ORDER BY cc.academic_year DESC,cc.version DESC
    ) x),'[]');
  END IF;

  IF p_action='propose' THEN
    SELECT * INTO cur FROM public.college_curriculums WHERE id=cid AND college_id=org FOR UPDATE;
    IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.college_course_mappings m WHERE m.course_id=cur.course_id
      AND m.program_id=cur.program_id AND m.faculty_id IN(lecturer,p_actor) AND m.faculty_access='edit') THEN
      RAISE EXCEPTION 'Edit permission required for this curriculum' USING ERRCODE='42501'; END IF;
    IF p_payload->>'entityType'='unit' THEN
      SELECT to_jsonb(u) INTO existing FROM public.college_curriculum_units u WHERE u.id=(p_payload->>'entityId')::uuid AND curriculum_id=cid;
      proposed:=jsonb_build_object('name',p_payload->'changes'->>'name','description',p_payload->'changes'->>'description');
      IF length(trim(proposed->>'name')) NOT BETWEEN 1 AND 255 OR length(proposed->>'description')>10000 THEN RAISE EXCEPTION 'Invalid unit content' USING ERRCODE='22023'; END IF;
    ELSIF p_payload->>'entityType'='outcome' THEN
      SELECT to_jsonb(o) INTO existing FROM public.college_curriculum_outcomes o WHERE o.id=(p_payload->>'entityId')::uuid AND curriculum_id=cid;
      proposed:=jsonb_build_object('outcome_text',p_payload->'changes'->>'outcome_text');
      IF length(trim(proposed->>'outcome_text')) NOT BETWEEN 1 AND 10000 THEN RAISE EXCEPTION 'Invalid outcome' USING ERRCODE='22023'; END IF;
    ELSE RAISE EXCEPTION 'Invalid entity' USING ERRCODE='22023'; END IF;
    IF existing IS NULL THEN RAISE EXCEPTION 'Content not found' USING ERRCODE='22023'; END IF;
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(cur.pending_changes,'[]')) r
      WHERE r->>'entity_id'=p_payload->>'entityId' AND coalesce(r->>'status','pending')='pending') THEN
      RAISE EXCEPTION 'This content already has a pending change. Review it before submitting another.' USING ERRCODE='23505'; END IF;
    course_uuid:=gen_random_uuid();
    req:=jsonb_build_object('id',course_uuid,'source','faculty_course',
      'change_type',CASE WHEN p_payload->>'entityType'='unit' THEN 'unit_edit' ELSE 'outcome_edit' END,
      'entity_id',p_payload->>'entityId','data',jsonb_build_object('before',existing,'after',proposed),
      'requested_by',p_actor,'requester_name',(SELECT email FROM public.users WHERE id=p_actor),
      'request_message','Faculty course edit','timestamp',now(),'status','pending');
    UPDATE public.college_curriculums SET pending_changes=coalesce(pending_changes,'[]')||jsonb_build_array(req),
      has_pending_changes=true,updated_at=now() WHERE id=cid;
    RETURN jsonb_build_object('requestId',course_uuid,'status','pending');
  END IF;
  RAISE EXCEPTION 'Unknown course action' USING ERRCODE='22023';
END;
$function$

;

-- create_college_assessment_type(uuid,uuid,uuid,text,text)
CREATE OR REPLACE FUNCTION public.create_college_assessment_type(p_actor uuid, p_course uuid, p_program uuid, p_name text, p_description text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE org uuid; actor_role text; item public.assessment_types;
BEGIN
  SELECT u."organizationId",(CASE WHEN public.user_has_role(u.id, ARRAY['college_admin']) THEN 'college_admin' END) INTO org,actor_role FROM public.users u
    WHERE u.id=p_actor AND coalesce(u."isActive",false);
  IF NOT FOUND OR org IS NULL THEN RAISE EXCEPTION 'Active college affiliation required' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.college_course_mappings m JOIN public.college_courses c ON c.id=m.course_id
    WHERE m.course_id=p_course AND m.program_id=p_program AND c.college_id=org AND c.is_active AND NOT m.is_locked
    AND (actor_role = 'college_admin' OR (m.faculty_access='edit' AND (m.faculty_id=p_actor OR EXISTS(
      SELECT 1 FROM public.college_lecturers l WHERE l.id=m.faculty_id AND l.user_id=p_actor AND l."collegeId"=org))))) THEN
    RAISE EXCEPTION 'Edit permission on an assigned college course is required' USING ERRCODE='42501';
  END IF;
  p_name:=trim(p_name);
  IF length(coalesce(p_name,'')) NOT BETWEEN 1 AND 100 OR length(coalesce(p_description,''))>1000 THEN
    RAISE EXCEPTION 'Enter a name up to 100 characters and description up to 1000 characters' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(org::text||':assessment:'||lower(p_name),0));
  SELECT * INTO item FROM public.assessment_types WHERE lower(trim(name))=lower(p_name) AND is_active
    AND (institution_id IS NULL OR (institution_id=org AND institution_type='college')) ORDER BY institution_id NULLS LAST LIMIT 1;
  IF NOT FOUND THEN
    INSERT INTO public.assessment_types(name,description,institution_id,institution_type,is_active)
      VALUES(p_name,trim(coalesce(p_description,'')),org,'college',true) RETURNING * INTO item;
  END IF;
  RETURN jsonb_build_object('id',item.id,'name',item.name,'description',item.description);
END;
$function$

;

-- external_teaching_college_admin(uuid,uuid)
CREATE OR REPLACE FUNCTION public.external_teaching_college_admin(p_actor uuid, p_college uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT public.external_teaching_platform_admin(p_actor) OR EXISTS(
   SELECT 1 FROM public.organizations o WHERE o.id=p_college AND o.organization_type='college' AND o.admin_id=p_actor)
 OR EXISTS(SELECT 1 FROM public.users u WHERE u.id=p_actor AND u."isActive"
   AND u."organizationId"=p_college AND public.user_has_role(u.id, ARRAY['college_admin']));
$function$

;

-- external_teaching_platform_admin(uuid)
CREATE OR REPLACE FUNCTION public.external_teaching_platform_admin(p_actor uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 SELECT EXISTS(SELECT 1 FROM public.users u WHERE u.id=p_actor AND u."isActive"
   AND u."organizationId"='00000000-0000-0000-0000-000000000001'
   AND public.user_has_role(u.id, ARRAY['admin','super_admin','rm_admin','rm_manager']))
 OR EXISTS(SELECT 1 FROM public.organization_staff s WHERE s.user_id=p_actor
   AND s.organization_id='00000000-0000-0000-0000-000000000001' AND s.account_status='active'
   AND s.role IN ('admin','super_admin','rm_admin','rm_manager'));
$function$

;

-- get_university_admins(uuid)
CREATE OR REPLACE FUNCTION public.get_university_admins(p_university_id uuid)
 RETURNS TABLE(id uuid, email text, full_name text)
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
    RETURN QUERY
    SELECT u.id, u.email, CONCAT(u."firstName", ' ', u."lastName") as full_name
    FROM users u
    WHERE u."organizationId" = p_university_id
    AND public.user_has_role(u.id, ARRAY['university_admin'])
    AND u."isActive" = true;
END;
$function$

;

-- is_organization_admin(uuid)
CREATE OR REPLACE FUNCTION public.is_organization_admin(user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM users u 
    WHERE u.id = user_id 
    AND public.user_has_role(u.id, ARRAY['school_admin', 'college_admin', 'university_admin', 'company_admin', 'super_admin'])
  );
$function$

;

-- notify_admin_assessment_completion()
CREATE OR REPLACE FUNCTION public.notify_admin_assessment_completion()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    admin_user_id UUID;
    learner_name TEXT;
    learner_school_id UUID;
    learner_school_name TEXT;
    assessment_name TEXT;
BEGIN
    IF (TG_OP = 'INSERT' AND NEW.status = 'completed') OR 
       (TG_OP = 'UPDATE' AND OLD.status != 'completed' AND NEW.status = 'completed') THEN
        
        -- Get learner details from organizations table
        SELECT s.name, s.school_id, o.name 
        INTO learner_name, learner_school_id, learner_school_name
        FROM learners s 
        LEFT JOIN organizations o ON s.school_id = o.id
        WHERE s.id = NEW.learner_id;
        
        -- Create assessment name
        assessment_name := CASE 
            WHEN NEW.stream_id = 'middle_school' THEN 'Middle School Career Assessment'
            WHEN NEW.stream_id = 'high_school' THEN 'High School Career Assessment'
            WHEN NEW.stream_id = 'science' THEN 'Science Stream Assessment'
            WHEN NEW.stream_id = 'commerce' THEN 'Commerce Stream Assessment'
            WHEN NEW.stream_id = 'arts' THEN 'Arts Stream Assessment'
            WHEN NEW.stream_id = 'cs' THEN 'Computer Science Assessment'
            WHEN NEW.stream_id = 'bca' THEN 'BCA Career Assessment'
            WHEN NEW.stream_id = 'bba' THEN 'BBA Career Assessment'
            WHEN NEW.stream_id = 'engineering' THEN 'Engineering Assessment'
            WHEN NEW.stream_id = 'medical' THEN 'Medical Assessment'
            ELSE COALESCE(UPPER(NEW.stream_id), 'Career Assessment')
        END;
        
        IF NEW.grade_level IS NOT NULL THEN
            assessment_name := assessment_name || ' (' || 
                CASE NEW.grade_level
                    WHEN 'middle' THEN 'Grade 6-8'
                    WHEN 'highschool' THEN 'Grade 9-12'
                    WHEN 'after12' THEN 'After 12th'
                    ELSE NEW.grade_level
                END || ')';
        END IF;
        
        IF learner_school_id IS NOT NULL THEN
            SELECT se.user_id INTO admin_user_id
            FROM school_educators se
            WHERE se.school_id = learner_school_id 
            AND se.role = 'school_admin'
            LIMIT 1;
            
            IF admin_user_id IS NOT NULL THEN
                IF NOT EXISTS (
                    SELECT 1 FROM notifications 
                    WHERE recipient_id = admin_user_id 
                    AND type = 'assessment_completed'
                    AND message LIKE '%' || COALESCE(learner_name, 'Learner') || '%'
                    AND message LIKE '%' || assessment_name || '%'
                    AND created_at > NOW() - INTERVAL '1 hour'
                ) THEN
                    INSERT INTO notifications (recipient_id, type, title, message, read)
                    VALUES (
                        admin_user_id,
                        'assessment_completed',
                        'Learner Assessment Completed',
                        COALESCE(learner_name, 'Learner') || ' completed ' || 
                        assessment_name || ' assessment',
                        false
                    );
                END IF;
            END IF;
        ELSE
            SELECT u.id INTO admin_user_id
            FROM users u
            WHERE public.user_has_role(u.id, ARRAY['super_admin'])
            LIMIT 1;
            
            IF admin_user_id IS NOT NULL THEN
                IF NOT EXISTS (
                    SELECT 1 FROM notifications 
                    WHERE recipient_id = admin_user_id 
                    AND type = 'assessment_completed'
                    AND message LIKE '%' || COALESCE(learner_name, 'Learner') || '%'
                    AND message LIKE '%' || assessment_name || '%'
                    AND created_at > NOW() - INTERVAL '1 hour'
                ) THEN
                    INSERT INTO notifications (recipient_id, type, title, message, read)
                    VALUES (
                        admin_user_id,
                        'assessment_completed',
                        'Assessment Completed',
                        COALESCE(learner_name, 'Learner') || ' completed ' || 
                        assessment_name || ' assessment',
                        false
                    );
                END IF;
            END IF;
        END IF;
    END IF;
    
    RETURN NEW;
END;
$function$

;

-- notify_admin_experience_submission()
CREATE OR REPLACE FUNCTION public.notify_admin_experience_submission()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    admin_user_id UUID;
    learner_name TEXT;
    learner_school_id UUID;
    learner_school_name TEXT;
    is_school_experience BOOLEAN := FALSE;
BEGIN
    -- Handle both INSERT and UPDATE events for pending experiences
    IF (TG_OP = 'INSERT' AND NEW.approval_status = 'pending') OR 
       (TG_OP = 'UPDATE' AND OLD.approval_status != 'pending' AND NEW.approval_status = 'pending') THEN
        
        -- Get learner details including school info from organizations table
        SELECT s.name, s.school_id, o.name 
        INTO learner_name, learner_school_id, learner_school_name
        FROM learners s 
        LEFT JOIN organizations o ON s.school_id = o.id
        WHERE s.user_id = NEW.learner_id;
        
        -- Check if the experience is at the learner's own school
        IF learner_school_name IS NOT NULL AND NEW.organization IS NOT NULL THEN
            is_school_experience := LOWER(TRIM(NEW.organization)) = LOWER(TRIM(learner_school_name));
        END IF;
        
        -- Only notify school admin if learner belongs to a school and experience is at their school
        IF learner_school_id IS NOT NULL AND is_school_experience THEN
            SELECT se.user_id INTO admin_user_id
            FROM school_educators se
            WHERE se.school_id = learner_school_id 
            AND se.role = 'school_admin'
            LIMIT 1;
            
            IF admin_user_id IS NOT NULL THEN
                IF NOT EXISTS (
                    SELECT 1 FROM notifications 
                    WHERE recipient_id = admin_user_id 
                    AND type = 'experience_submitted'
                    AND message LIKE '%' || COALESCE(NEW.role, 'Experience') || '%'
                    AND message LIKE '%' || COALESCE(NEW.organization, 'Organization') || '%'
                    AND created_at > NOW() - INTERVAL '1 hour'
                ) THEN
                    INSERT INTO notifications (recipient_id, type, title, message, read)
                    VALUES (
                        admin_user_id,
                        'experience_submitted',
                        'New School Experience Submitted',
                        COALESCE(learner_name, 'Learner') || ' submitted "' || 
                        COALESCE(NEW.role, 'Experience') || ' at ' || 
                        COALESCE(NEW.organization, 'Organization') || '" for approval',
                        false
                    );
                END IF;
            END IF;
        ELSE
            -- For external experiences, notify super admin
            IF learner_school_id IS NOT NULL AND NOT is_school_experience THEN
                SELECT u.id INTO admin_user_id
                FROM users u
                WHERE public.user_has_role(u.id, ARRAY['super_admin'])
                LIMIT 1;
                
                IF admin_user_id IS NOT NULL THEN
                    IF NOT EXISTS (
                        SELECT 1 FROM notifications 
                        WHERE recipient_id = admin_user_id 
                        AND type = 'experience_submitted'
                        AND message LIKE '%' || COALESCE(NEW.role, 'Experience') || '%'
                        AND message LIKE '%' || COALESCE(NEW.organization, 'Organization') || '%'
                        AND created_at > NOW() - INTERVAL '1 hour'
                    ) THEN
                        INSERT INTO notifications (recipient_id, type, title, message, read)
                        VALUES (
                            admin_user_id,
                            'experience_submitted',
                            'External Experience Submitted',
                            COALESCE(learner_name, 'Learner') || ' from ' || 
                            COALESCE(learner_school_name, 'School') || ' submitted "' || 
                            COALESCE(NEW.role, 'Experience') || ' at ' || 
                            COALESCE(NEW.organization, 'Organization') || '" for approval',
                            false
                        );
                    END IF;
                END IF;
            END IF;
        END IF;
    END IF;
    
    RETURN NEW;
END;
$function$

;

-- notify_admin_on_experience_submission_final()
CREATE OR REPLACE FUNCTION public.notify_admin_on_experience_submission_final()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    learner_record RECORD;
    admin_user_id UUID;
    notification_type TEXT;
    notification_title TEXT;
    notification_message TEXT;
    organization_name TEXT;
BEGIN
    -- Only trigger for records with pending status (both INSERT and UPDATE)
    IF NEW.approval_status = 'pending' THEN
        -- Get learner info
        SELECT s.school_id, s.university_college_id, s.name, s.user_id
        INTO learner_record
        FROM learners s
        WHERE s.id = NEW.learner_id;
        
        IF learner_record IS NOT NULL THEN
            -- Set notification details for experience
            notification_type := 'experience_submitted';
            notification_title := 'New Experience Submitted';
            notification_message := COALESCE(learner_record.name, 'Learner') || ' submitted "' || 
                                  COALESCE(NEW.role, 'Untitled Experience') || '" for approval';
            organization_name := NEW.organization;
            
            RAISE NOTICE '🔔 Creating notification: learner=%, org=%, approval_authority=%', 
                        learner_record.name, organization_name, NEW.approval_authority;
            
            -- Route notification based on approval_authority column
            CASE NEW.approval_authority
                WHEN 'college_admin' THEN
                    -- Find college admin for this learner
                    SELECT o.admin_id INTO admin_user_id
                    FROM organizations o
                    WHERE o.id = learner_record.university_college_id 
                    AND o.organization_type = 'college'
                    AND o.admin_id IS NOT NULL
                    LIMIT 1;
                    
                    IF admin_user_id IS NOT NULL THEN
                        INSERT INTO notifications (recipient_id, type, title, message, read, created_at)
                        VALUES (
                            admin_user_id,
                            notification_type,
                            notification_title,
                            notification_message || ' (College Experience)',
                            false,
                            NOW()
                        );
                        
                        RAISE NOTICE '✅ Notification sent to college admin % for experience by %', 
                                    admin_user_id, learner_record.name;
                    ELSE
                        RAISE NOTICE '❌ No college admin found for learner % (college_id: %)', 
                                    learner_record.name, learner_record.university_college_id;
                    END IF;
                    
                WHEN 'school_admin' THEN
                    -- Find school admin for this learner
                    SELECT o.admin_id INTO admin_user_id
                    FROM organizations o
                    WHERE o.id = learner_record.school_id 
                    AND o.organization_type = 'school'
                    AND o.admin_id IS NOT NULL
                    LIMIT 1;
                    
                    IF admin_user_id IS NOT NULL THEN
                        INSERT INTO notifications (recipient_id, type, title, message, read, created_at)
                        VALUES (
                            admin_user_id,
                            notification_type,
                            notification_title,
                            notification_message || ' (School Experience)',
                            false,
                            NOW()
                        );
                        
                        RAISE NOTICE '✅ Notification sent to school admin % for experience by %', 
                                    admin_user_id, learner_record.name;
                    ELSE
                        RAISE NOTICE '❌ No school admin found for learner % (school_id: %)', 
                                    learner_record.name, learner_record.school_id;
                    END IF;
                    
                WHEN 'rareminds_admin' THEN
                    -- Find RareMinds admin
                    SELECT u.id INTO admin_user_id
                    FROM users u
                    WHERE (public.user_has_role(u.id, ARRAY['admin']) OR public.user_has_role(u.id, ARRAY['rareminds_admin']) OR public.user_has_role(u.id, ARRAY['super_admin']) OR LOWER(u.email) LIKE '%rareminds%')
                    AND u.is_active = true
                    ORDER BY 
                        CASE 
                            WHEN public.user_has_role(u.id, ARRAY['rareminds_admin']) THEN 1
                            WHEN public.user_has_role(u.id, ARRAY['admin']) THEN 2
                            WHEN public.user_has_role(u.id, ARRAY['super_admin']) THEN 3
                            WHEN LOWER(u.email) LIKE '%rareminds%' THEN 4
                            ELSE 5
                        END,
                        u.created_at ASC
                    LIMIT 1;
                    
                    IF admin_user_id IS NOT NULL THEN
                        INSERT INTO notifications (recipient_id, type, title, message, read, created_at)
                        VALUES (
                            admin_user_id,
                            notification_type,
                            notification_title,
                            notification_message || ' (RareMinds Admin Review)',
                            false,
                            NOW()
                        );
                        
                        RAISE NOTICE '✅ Notification sent to RareMinds admin % for experience by %', 
                                    admin_user_id, learner_record.name;
                    ELSE
                        RAISE NOTICE '❌ No RareMinds admin found for experience by %', 
                                    learner_record.name;
                    END IF;
                    
                ELSE
                    RAISE NOTICE '❌ Unknown approval_authority: % for experience by %', 
                                NEW.approval_authority, learner_record.name;
            END CASE;
            
        ELSE
            RAISE NOTICE '❌ Learner record not found for learner_id: %', NEW.learner_id;
        END IF;
    ELSE
        RAISE NOTICE '⏭️  Skipping notification - approval_status is not pending: %', NEW.approval_status;
    END IF;
    
    RETURN NEW;
END;
$function$

;

-- notify_admin_on_experience_submission()
CREATE OR REPLACE FUNCTION public.notify_admin_on_experience_submission()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    learner_record RECORD;
    admin_user_id UUID;
    notification_type TEXT;
    notification_title TEXT;
    notification_message TEXT;
    organization_name TEXT;
BEGIN
    -- Only trigger for new records with pending status
    IF TG_OP = 'INSERT' AND NEW.approval_status = 'pending' THEN
        -- Get learner info
        SELECT s.school_id, s.university_college_id, s.name, s.user_id
        INTO learner_record
        FROM learners s
        WHERE s.id = NEW.learner_id;
        
        IF learner_record IS NOT NULL THEN
            -- Set notification details for experience
            notification_type := 'experience_submitted';
            notification_title := 'New Experience Submitted';
            notification_message := COALESCE(learner_record.name, 'Learner') || ' submitted "' || 
                                  COALESCE(NEW.role, NEW.title, 'Untitled Experience') || '" for approval';
            organization_name := NEW.organization;
            
            RAISE NOTICE 'Processing NEW experience submission: learner=%, org=%, approval_authority=%', 
                        learner_record.name, organization_name, NEW.approval_authority;
            
            -- Route notification based on approval_authority column
            CASE NEW.approval_authority
                WHEN 'college_admin' THEN
                    -- Find college admin for this learner
                    SELECT o.admin_id INTO admin_user_id
                    FROM organizations o
                    WHERE o.id = learner_record.university_college_id 
                    AND o.organization_type = 'college'
                    AND o.admin_id IS NOT NULL
                    LIMIT 1;
                    
                    IF admin_user_id IS NOT NULL THEN
                        INSERT INTO notifications (recipient_id, type, title, message, read, created_at)
                        VALUES (
                            admin_user_id,
                            notification_type,
                            notification_title,
                            notification_message || ' (College Experience)',
                            false,
                            NOW()
                        );
                        
                        RAISE NOTICE '✅ Created notification for college admin % about NEW experience submission by %', 
                                    admin_user_id, learner_record.name;
                    ELSE
                        RAISE NOTICE '❌ No college admin found for learner % (college_id: %)', 
                                    learner_record.name, learner_record.university_college_id;
                    END IF;
                    
                WHEN 'school_admin' THEN
                    -- Find school admin for this learner
                    SELECT o.admin_id INTO admin_user_id
                    FROM organizations o
                    WHERE o.id = learner_record.school_id 
                    AND o.organization_type = 'school'
                    AND o.admin_id IS NOT NULL
                    LIMIT 1;
                    
                    IF admin_user_id IS NOT NULL THEN
                        INSERT INTO notifications (recipient_id, type, title, message, read, created_at)
                        VALUES (
                            admin_user_id,
                            notification_type,
                            notification_title,
                            notification_message || ' (School Experience)',
                            false,
                            NOW()
                        );
                        
                        RAISE NOTICE '✅ Created notification for school admin % about NEW experience submission by %', 
                                    admin_user_id, learner_record.name;
                    ELSE
                        RAISE NOTICE '❌ No school admin found for learner % (school_id: %)', 
                                    learner_record.name, learner_record.school_id;
                    END IF;
                    
                WHEN 'rareminds_admin' THEN
                    -- Find RareMinds admin
                    SELECT u.id INTO admin_user_id
                    FROM users u
                    WHERE (public.user_has_role(u.id, ARRAY['admin']) OR public.user_has_role(u.id, ARRAY['rareminds_admin']) OR public.user_has_role(u.id, ARRAY['super_admin']) OR LOWER(u.email) LIKE '%rareminds%')
                    AND u.is_active = true
                    ORDER BY 
                        CASE 
                            WHEN public.user_has_role(u.id, ARRAY['rareminds_admin']) THEN 1
                            WHEN public.user_has_role(u.id, ARRAY['admin']) THEN 2
                            WHEN public.user_has_role(u.id, ARRAY['super_admin']) THEN 3
                            WHEN LOWER(u.email) LIKE '%rareminds%' THEN 4
                            ELSE 5
                        END,
                        u.created_at ASC
                    LIMIT 1;
                    
                    IF admin_user_id IS NOT NULL THEN
                        INSERT INTO notifications (recipient_id, type, title, message, read, created_at)
                        VALUES (
                            admin_user_id,
                            notification_type,
                            notification_title,
                            notification_message || ' (RareMinds Admin Review)',
                            false,
                            NOW()
                        );
                        
                        RAISE NOTICE '✅ Created notification for RareMinds admin % about NEW experience submission by %', 
                                    admin_user_id, learner_record.name;
                    ELSE
                        RAISE NOTICE '❌ No RareMinds admin found for NEW experience submission by %', 
                                    learner_record.name;
                    END IF;
                    
                ELSE
                    RAISE NOTICE '❌ Unknown approval_authority: % for NEW experience by %', 
                                NEW.approval_authority, learner_record.name;
            END CASE;
            
        ELSE
            RAISE NOTICE '❌ Learner record not found for learner_id: %', NEW.learner_id;
        END IF;
    ELSE
        RAISE NOTICE 'Trigger condition not met: TG_OP=%, approval_status=%', TG_OP, NEW.approval_status;
    END IF;
    
    RETURN NEW;
END;
$function$

;

-- notify_admin_training_submission()
CREATE OR REPLACE FUNCTION public.notify_admin_training_submission()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
    admin_user_id UUID;
    learner_name TEXT;
    learner_school_id UUID;
BEGIN
    -- Only create notification for new trainings with pending status
    IF TG_OP = 'INSERT' AND NEW.approval_status = 'pending' THEN
        -- Get learner details
        SELECT s.name, s.school_id INTO learner_name, learner_school_id
        FROM learners s 
        WHERE s.user_id = NEW.learner_id;
        
        -- If learner has a school, find the school admin
        IF learner_school_id IS NOT NULL THEN
            SELECT se.user_id INTO admin_user_id
            FROM school_educators se
            WHERE se.school_id = learner_school_id 
            AND se.role = 'admin'
            LIMIT 1;
            
            -- Create notification for school admin
            IF admin_user_id IS NOT NULL THEN
                INSERT INTO notifications (recipient_id, type, title, message, read)
                VALUES (
                    admin_user_id,
                    'training_submitted',
                    'New Training Submitted',
                    COALESCE(learner_name, 'Learner') || ' submitted "' || 
                    COALESCE(NEW.title, 'Training') || '" for approval',
                    false
                );
            END IF;
        ELSE
            -- If no school admin found, notify super admin
            SELECT u.id INTO admin_user_id
            FROM users u
            WHERE public.user_has_role(u.id, ARRAY['super_admin'])
            LIMIT 1;
            
            IF admin_user_id IS NOT NULL THEN
                INSERT INTO notifications (recipient_id, type, title, message, read)
                VALUES (
                    admin_user_id,
                    'training_submitted',
                    'New Training Submitted',
                    COALESCE(learner_name, 'Learner') || ' submitted "' || 
                    COALESCE(NEW.title, 'Training') || '" for approval',
                    false
                );
            END IF;
        END IF;
    END IF;
    
    RETURN NEW;
END;
$function$

;

-- notify_faculty_curriculum_changes()
CREATE OR REPLACE FUNCTION public.notify_faculty_curriculum_changes()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE item jsonb; proposal jsonb; course_title text; educator_name text; decision text;
BEGIN
  SELECT course_name INTO course_title FROM public.college_courses WHERE id=NEW.course_id;
  FOR proposal IN SELECT value FROM jsonb_array_elements(coalesce(NEW.pending_changes,'[]')) LOOP
    IF proposal->>'source' IS DISTINCT FROM 'faculty_course'
      OR coalesce(proposal->>'status','pending')<>'pending'
      OR coalesce(proposal->>'change_type','') NOT IN ('unit_add','unit_edit','outcome_add','outcome_edit')
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(OLD.pending_changes,'[]')) previous WHERE previous->>'id'=proposal->>'id') THEN CONTINUE; END IF;
    SELECT coalesce(email,'An educator') INTO educator_name FROM public.users WHERE id=(proposal->>'requested_by')::uuid;
    INSERT INTO public.notifications(recipient_id,type,title,message,read,curriculum_change_id,action_url)
      SELECT u.id,'curriculum_change_submitted','Curriculum change awaiting review',
        coalesce(educator_name,'An educator')||' submitted '||CASE WHEN proposal->>'change_type' LIKE '%_add' THEN 'a new ' ELSE 'an edit to a ' END
        ||CASE WHEN proposal->>'change_type' LIKE 'unit_%' THEN 'unit' ELSE 'learning outcome' END
        ||' for '||coalesce(course_title,'a course')||' ('||NEW.academic_year||').',false,(proposal->>'id')::uuid,
        '/college-admin/academics/curriculum?reviewChange='||(proposal->>'id')
      FROM public.users u WHERE u."organizationId"=NEW.college_id AND coalesce(u."isActive",false)
        AND public.user_has_role(u.id, ARRAY['college_admin']) AND u.id<>(proposal->>'requested_by')::uuid
      ON CONFLICT DO NOTHING;
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(coalesce(NEW.change_history,'[]')) LOOP
    proposal:=item->'original_change'; decision:=item->>'status';
    IF proposal->>'source' IS DISTINCT FROM 'faculty_course' OR coalesce(decision,'') NOT IN ('approved','rejected')
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(OLD.change_history,'[]')) previous WHERE previous->>'id'=item->>'id') THEN CONTINUE; END IF;
    INSERT INTO public.notifications(recipient_id,type,title,message,read,curriculum_change_id,action_url)
      SELECT u.id,'curriculum_change_'||decision,'Curriculum change '||decision,
        'Your '||CASE WHEN proposal->>'change_type' LIKE 'unit_%' THEN 'unit' ELSE 'learning outcome' END
        ||' submission for '||coalesce(course_title,'a course')||' ('||NEW.academic_year||') was '||decision||'.'
        ||CASE WHEN nullif(trim(item->>'review_notes'),'') IS NOT NULL THEN ' Review note: '||(item->>'review_notes') ELSE '' END,
        false,(proposal->>'id')::uuid,
        '/educator/browse-courses?courseId='||NEW.course_id||'&programId='||NEW.program_id||'&reviewChange='||(proposal->>'id')
      FROM public.users u WHERE u.id=(proposal->>'requested_by')::uuid AND u."organizationId"=NEW.college_id AND coalesce(u."isActive",false)
      ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN NEW;
END;
$function$

;

-- notify_learners_new_opportunity()
CREATE OR REPLACE FUNCTION public.notify_learners_new_opportunity()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_notification_title TEXT;
  v_notification_message TEXT;
  v_is_internship BOOLEAN;
BEGIN
  IF NEW.is_active IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  v_is_internship := LOWER(COALESCE(NEW.employment_type, '')) = 'internship';

  v_notification_title := NEW.job_title || ' at ' || NEW.company_name;
  v_notification_message := NEW.title || ' - ' || NEW.location || 
    CASE 
      WHEN NEW.salary_range_min IS NOT NULL AND NEW.salary_range_max IS NOT NULL 
        THEN ' | ₹' || NEW.salary_range_min || ' - ₹' || NEW.salary_range_max
      ELSE ''
    END;

  -- Create notifications for all learners
  INSERT INTO notifications (recipient_id, type, title, message, read, created_at)
  SELECT DISTINCT
    s.user_id,
    'new_opportunity'::text,
    v_notification_title,
    v_notification_message,
    false,
    NOW()
  FROM learners s
  INNER JOIN users u ON s.user_id = u.id
  WHERE public.user_has_role(u.id, ARRAY['learner'])
    AND s.id IS NOT NULL
  ON CONFLICT DO NOTHING;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Error in notify_learners_new_opportunity: %', SQLERRM;
  RETURN NEW;
END;
$function$

;

-- notify_training_admin()
CREATE OR REPLACE FUNCTION public.notify_training_admin()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    admin_id UUID;
    notification_message TEXT;
    human_type TEXT := 'training';
BEGIN
    -- 1️⃣ Determine which admin to notify
    admin_id := NULL;

    IF NEW.approval_authority = 'college_admin' THEN
        SELECT org.admin_id
        INTO admin_id
        FROM public.organizations org
        JOIN public.learners s ON s.college_id = org.id
        WHERE s.id = NEW.learner_id
        LIMIT 1;

    ELSIF NEW.approval_authority = 'school_admin' THEN
        SELECT org.admin_id
        INTO admin_id
        FROM public.organizations org
        JOIN public.learners s ON s.school_id = org.id
        WHERE s.id = NEW.learner_id
        LIMIT 1;

    ELSIF NEW.approval_authority = 'rareminds_admin' THEN
        -- Resolve notification recipients from the SSO-synced user shadow.
        SELECT u.id
        INTO admin_id
        FROM public.users u
        WHERE public.user_has_role(u.id, ARRAY['super_admin']) AND u."isActive" IS TRUE
        ORDER BY u."createdAt" ASC, u.id
        LIMIT 1;

    ELSE
        RAISE NOTICE '⚠️ Unknown approval_authority: %', NEW.approval_authority;
        RETURN NEW;
    END IF;

    -- 2️⃣ Only notify if admin exists
    IF admin_id IS NOT NULL THEN

        -- 3️⃣ Notify only on insert or when approval_status changes to pending
        IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.approval_status = 'pending' AND OLD.approval_status IS DISTINCT FROM 'pending') THEN

            notification_message := format(
                'Learner submitted training "%s" at "%s"',
                COALESCE(NEW.title, 'Unknown Training'),
                COALESCE(NEW.organization, 'Unknown Organization')
            );

            INSERT INTO public.notifications (
                id,
                recipient_id,
                type,
                title,
                message,
                read,
                created_at
            ) VALUES (
                gen_random_uuid(),
                admin_id,
                human_type || '_approval',
                'New Training Submission',
                notification_message,
                FALSE,
                NOW()
            );

            RAISE NOTICE '✅ Admin notification created for %', admin_id;

        END IF;
    ELSE
        RAISE NOTICE '⚠️ No admin found for learner %', NEW.learner_id;
    END IF;

    RETURN NEW;
END;
$function$

;

