-- Shared AI question sets were reused by stream only. The 'college' stream serves many programs, so
-- the first learner's program decided the questions for everyone (BCA questions for M.Com learners).
-- A set is now identified by stream + grade + type + program. The server writes the program key to
-- learner_context.programKey when a college attempt starts; '' means "no program" and keeps every
-- existing set and in-progress attempt working as before.
--
-- Apply this BEFORE deploying the app code. The currently deployed code keeps working after it.
-- Rollback: restore the three baseline functions, then drop the index and column.
SET lock_timeout = '5s';

ALTER TABLE public.career_assessment_ai_questions
  ADD COLUMN program_key text NOT NULL DEFAULT ''
  CONSTRAINT career_assessment_ai_questions_program_key_check CHECK (length(program_key) <= 255);

COMMENT ON COLUMN public.career_assessment_ai_questions.program_key IS
  'Normalized program name for streams that serve many programs (college); empty when the stream is the program.';

CREATE INDEX idx_career_ai_questions_shared_program
  ON public.career_assessment_ai_questions (stream_id, grade_level, question_type, program_key)
  WHERE learner_id IS NULL AND is_active;

-- Dropped and re-created because adding a defaulted parameter would otherwise leave two functions
-- that both match the existing five-argument call. Only the program key is new.
DROP FUNCTION public.get_or_create_shared_questions(text, text, text, jsonb, uuid);

CREATE OR REPLACE FUNCTION public.get_or_create_shared_questions(p_stream_id text, p_grade_level text, p_question_type text, p_questions jsonb, p_learner_id uuid DEFAULT NULL::uuid, p_program_key text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE existing_questions jsonb; new_id uuid;
BEGIN
 IF p_program_key IS NULL OR length(p_program_key)>255 THEN RAISE EXCEPTION 'Invalid program key' USING ERRCODE='22023'; END IF;
 IF p_question_type NOT IN('aptitude','knowledge') OR p_question_type IS NULL OR jsonb_typeof(p_questions) IS DISTINCT FROM 'array'
  OR jsonb_array_length(p_questions) NOT BETWEEN 1 AND 500 OR octet_length(p_questions::text)>1048576 THEN
  RAISE EXCEPTION 'Invalid generated question set' USING ERRCODE='22023'; END IF;
 PERFORM 1 FROM public.personal_assessment_streams WHERE id=p_stream_id AND grade_level=p_grade_level AND is_active;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid generation context' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext(p_stream_id||'|'||p_grade_level||'|'||p_question_type||'|'||p_program_key));
 SELECT questions INTO existing_questions FROM public.career_assessment_ai_questions WHERE stream_id=p_stream_id AND grade_level=p_grade_level
  AND question_type=p_question_type AND program_key=p_program_key AND learner_id IS NULL AND is_active ORDER BY created_at,id LIMIT 1;
 IF existing_questions IS NOT NULL THEN RETURN jsonb_build_object('questions',existing_questions,'is_new',false); END IF;
 INSERT INTO public.career_assessment_ai_questions(stream_id,grade_level,question_type,questions,learner_id,is_active,program_key)
  VALUES(p_stream_id,p_grade_level,p_question_type,p_questions,NULL,true,p_program_key) RETURNING id INTO new_id;
 INSERT INTO public.assessment_generated_question_authority(question_set_id,questions_hash,source)
  VALUES(new_id,encode(sha256(convert_to(p_questions::text,'UTF8')),'hex'),'server_generation');
 RETURN jsonb_build_object('questions',p_questions,'is_new',true);
END $function$;

REVOKE ALL ON FUNCTION public.get_or_create_shared_questions(text, text, text, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_or_create_shared_questions(text, text, text, jsonb, uuid, text) TO service_role;

COMMENT ON FUNCTION public.get_or_create_shared_questions(text, text, text, jsonb, uuid, text) IS
  'Returns the shared question set for stream + grade + type + program, or stores the given one. Never overwrites a set.';

-- Binds the set of the attempt's own program.
CREATE OR REPLACE FUNCTION public.snapshot_generated_assessment_questions(p_owner uuid, p_attempt uuid, p_stream text, p_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE learner uuid; attempt public.personal_assessment_attempts; generated public.career_assessment_ai_questions;
 manifest public.assessment_attempt_question_manifest; grade text; entry jsonb; questions jsonb:='[]'; expected jsonb; candidate_answer_id text;
 trusted boolean:=false; bound boolean:=false; source_hash text;
BEGIN
 BEGIN SELECT id INTO STRICT learner FROM public.learners WHERE user_id=p_owner FOR SHARE;
 EXCEPTION WHEN NO_DATA_FOUND THEN RETURN NULL; END;
 SELECT * INTO attempt FROM public.personal_assessment_attempts WHERE id=p_attempt AND learner_id=learner FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF p_type IS NULL OR p_type NOT IN('aptitude','knowledge') OR p_stream IS DISTINCT FROM attempt.stream_id THEN RAISE EXCEPTION 'Question context mismatch' USING ERRCODE='22023'; END IF;
 SELECT grade_level INTO grade FROM public.personal_assessment_streams WHERE id=p_stream AND is_active;
 IF NOT FOUND THEN RAISE EXCEPTION 'Question stream unavailable' USING ERRCODE='22023'; END IF;
 SELECT * INTO generated FROM public.career_assessment_ai_questions WHERE stream_id=p_stream AND grade_level=grade
  AND question_type=p_type AND program_key=coalesce(attempt.learner_context->>'programKey','') AND learner_id IS NULL AND is_active ORDER BY created_at,id LIMIT 1;
 IF NOT FOUND OR jsonb_typeof(generated.questions) IS DISTINCT FROM 'array' THEN RETURN jsonb_build_object('questions','[]'::jsonb,'bound',false); END IF;
 source_hash:=encode(sha256(convert_to(generated.questions::text,'UTF8')),'hex');
 trusted:=EXISTS(SELECT 1 FROM public.assessment_generated_question_authority WHERE question_set_id=generated.id AND questions_hash=source_hash);
 FOR entry IN SELECT * FROM jsonb_array_elements(generated.questions) LOOP
  candidate_answer_id:=entry->>'id'; expected:=coalesce(nullif(entry->'correct_answer','null'),nullif(entry->'correctAnswer','null'),nullif(entry->'correct','null'));
  IF length(coalesce(candidate_answer_id,'')) NOT BETWEEN 1 AND 200 THEN questions:=questions||jsonb_build_array(entry); CONTINUE; END IF;
  SELECT * INTO manifest FROM public.assessment_attempt_question_manifest m WHERE m.attempt_id=attempt.id AND m.answer_id=candidate_answer_id;
  IF FOUND THEN
   IF manifest.source<>'server_generated' OR manifest.section<>p_type THEN RAISE EXCEPTION 'Question manifest identity conflict' USING ERRCODE='P0001'; END IF;
   questions:=questions||jsonb_build_array(manifest.question_data); bound:=true; CONTINUE;
  END IF;
  IF trusted AND attempt.status='in_progress' AND jsonb_typeof(expected) IN('string','number')
   AND NOT (coalesce(attempt.all_responses,'{}') ? candidate_answer_id) AND NOT EXISTS(SELECT 1 FROM public.personal_assessment_responses WHERE attempt_id=attempt.id AND question_id::text=candidate_answer_id) THEN
   IF (SELECT count(*) FROM public.assessment_attempt_question_manifest WHERE attempt_id=attempt.id)>=1000 THEN RAISE EXCEPTION 'Question manifest budget exceeded' USING ERRCODE='P0001'; END IF;
   INSERT INTO public.assessment_attempt_question_manifest(attempt_id,answer_id,source,section,correct_answer,question_data,source_hash)
    VALUES(attempt.id,candidate_answer_id,'server_generated',p_type,expected,entry,source_hash);
   bound:=true;
  END IF;
  questions:=questions||jsonb_build_array(entry);
 END LOOP;
 RETURN jsonb_build_object('questions',questions,'bound',bound);
END $function$;

-- Replacing an attempt's context must not lose the server-written program key.
CREATE OR REPLACE FUNCTION public.patch_owned_assessment_context(p_owner uuid, p_attempt uuid, p_context jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE learner uuid; attempt public.personal_assessment_attempts; k text; v jsonb;
BEGIN
 IF p_context IS NULL OR jsonb_typeof(p_context)<>'object' OR octet_length(p_context::text)>8192
  OR jsonb_typeof(p_context->'rawGrade') IS DISTINCT FROM 'string' OR length(trim(p_context->>'rawGrade'))=0 THEN
  RAISE EXCEPTION 'Invalid assessment context' USING ERRCODE='22023'; END IF;
 FOR k,v IN SELECT * FROM jsonb_each(p_context) LOOP
  IF k NOT IN('rawGrade','grade','programName','programCode','degreeLevel','selectedStream','selectedCategory','learnerType','specialization')
   OR (v<>'null'::jsonb AND (jsonb_typeof(v)<>'string' OR length(v#>>'{}')>300)) THEN
   RAISE EXCEPTION 'Unsupported assessment context' USING ERRCODE='22023'; END IF;
 END LOOP;
 BEGIN SELECT id INTO STRICT learner FROM public.learners WHERE user_id=p_owner FOR SHARE;
 EXCEPTION WHEN NO_DATA_FOUND THEN RETURN NULL; END;
 SELECT * INTO attempt FROM public.personal_assessment_attempts WHERE id=p_attempt AND learner_id=learner FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF attempt.status IS DISTINCT FROM 'in_progress' THEN RAISE EXCEPTION 'Assessment state changed' USING ERRCODE='P0001'; END IF;
 UPDATE public.personal_assessment_attempts SET learner_context=p_context||CASE WHEN attempt.learner_context ? 'programKey'
  THEN jsonb_build_object('programKey',attempt.learner_context->'programKey') ELSE '{}'::jsonb END,updated_at=clock_timestamp() WHERE id=attempt.id AND learner_id=learner;
 RETURN jsonb_build_object('attemptId',attempt.id);
END $function$;

RESET lock_timeout;
