BEGIN;

ALTER TABLE public.subscription_action_quota_reservations
  ADD COLUMN IF NOT EXISTS actor_id uuid;

CREATE INDEX IF NOT EXISTS subscription_action_quota_org_actor_idx
  ON public.subscription_action_quota_reservations
  (subject_kind, subject_id, product_id, subscription_id, counting_event, period_starts_at, period_ends_at, actor_id);

CREATE OR REPLACE FUNCTION public.reserve_subscription_action_quota(p_command jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  op uuid; actor uuid; subj uuid; product uuid; subscription uuid; resource uuid;
  kind text; event text; starts bigint; ends bigint; capacity bigint; used bigint;
  saved public.subscription_action_quota_reservations%ROWTYPE; result jsonb; now_ms bigint;
BEGIN
  IF jsonb_typeof(p_command)<>'object' OR p_command IS NULL
    OR (SELECT count(*) FROM jsonb_object_keys(p_command))<>13
    OR NOT p_command ?& ARRAY['operationId','actorId','subject','subscriptionId','productId','revisionId','version',
      'actionKey','countingEvent','resourceId','periodStartsAt','periodEndsAt','limit']
    OR jsonb_typeof(p_command->'subject')<>'object'
    OR (SELECT count(*) FROM jsonb_object_keys(p_command->'subject'))<>2
    OR NOT (p_command->'subject') ?& ARRAY['kind','id'] THEN
    RAISE EXCEPTION 'Invalid quota command' USING ERRCODE='22023';
  END IF;
  op:=(p_command->>'operationId')::uuid; actor:=(p_command->>'actorId')::uuid;
  subj:=(p_command#>>'{subject,id}')::uuid; kind:=p_command#>>'{subject,kind}';
  product:=(p_command->>'productId')::uuid; subscription:=(p_command->>'subscriptionId')::uuid;
  resource:=(p_command->>'resourceId')::uuid; event:=p_command->>'countingEvent';
  starts:=(p_command->>'periodStartsAt')::bigint; ends:=(p_command->>'periodEndsAt')::bigint;
  capacity:=(p_command->>'limit')::bigint;
  IF op IS NULL OR actor IS NULL OR subj IS NULL OR product IS NULL OR subscription IS NULL OR resource IS NULL
    OR kind NOT IN ('user','organization') OR kind IS NULL OR event IS NULL OR length(event)=0
    OR (p_command->>'revisionId')::uuid IS NULL OR (p_command->>'version')::bigint IS NULL OR (p_command->>'version')::bigint<1
    OR p_command->>'actionKey' IS NULL OR length(p_command->>'actionKey')=0
    OR starts IS NULL OR ends IS NULL OR starts<0 OR ends<=starts OR capacity<0 THEN
    RAISE EXCEPTION 'Invalid quota command' USING ERRCODE='22023';
  END IF;
  -- Same operation cannot race across different scopes.
  PERFORM pg_advisory_xact_lock(hashtextextended('subscription-action-operation:'||op::text,0));
  SELECT * INTO saved FROM public.subscription_action_quota_reservations WHERE operation_id=op;
  IF FOUND THEN
    IF saved.command IS DISTINCT FROM p_command THEN RAISE EXCEPTION 'Quota operation identity differs' USING ERRCODE='22023'; END IF;
    RETURN saved.receipt;
  END IF;
  now_ms:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
  IF now_ms<starts OR now_ms>=ends THEN RAISE EXCEPTION 'Quota period inactive' USING ERRCODE='42501'; END IF;

  IF kind='organization' AND event='assessment_start' THEN
    -- Organization assessment limits are per learner per billing period.
    PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(kind,subj,product,subscription,event,starts,ends,actor)::text,0));
    SELECT count(*) INTO used FROM public.subscription_action_quota_reservations
      WHERE subject_kind=kind AND subject_id=subj AND product_id=product AND subscription_id=subscription
        AND counting_event=event AND period_starts_at=starts AND period_ends_at=ends
        AND COALESCE(actor_id,(command->>'actorId')::uuid)=actor;
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(kind,subj,product,subscription,event,starts,ends)::text,0));
    SELECT count(*) INTO used FROM public.subscription_action_quota_reservations
      WHERE subject_kind=kind AND subject_id=subj AND product_id=product AND subscription_id=subscription
        AND counting_event=event AND period_starts_at=starts AND period_ends_at=ends;
  END IF;

  IF capacity IS NOT NULL AND used>=capacity THEN RAISE EXCEPTION 'Subscription quota exceeded' USING ERRCODE='54000'; END IF;
  result:=jsonb_build_object('command',p_command,'used',used+1);
  INSERT INTO public.subscription_action_quota_reservations(operation_id,subject_kind,subject_id,actor_id,product_id,subscription_id,
    counting_event,resource_id,period_starts_at,period_ends_at,command,receipt)
  VALUES(op,kind,subj,actor,product,subscription,event,resource,starts,ends,p_command,result);
  RETURN result;
END; $$;
REVOKE ALL ON FUNCTION public.reserve_subscription_action_quota(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_subscription_action_quota(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.start_subscription_assessment(
  p_owner uuid,p_stream text,p_grade text,p_reference uuid,p_context jsonb,p_reuse boolean,
  p_operation uuid,p_authorization jsonb,p_quota jsonb,p_source_attempt uuid,p_retake_proof jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE learner uuid; source public.personal_assessment_attempts%ROWTYPE;
  saved public.subscription_assessment_claims%ROWTYPE; identity jsonb; result jsonb;
  actual uuid; settlement uuid; valid_until bigint; quota jsonb; current_attempt jsonb;
  subj_kind text; subj_id uuid;
BEGIN
  IF p_owner IS NULL OR p_operation IS NULL OR jsonb_typeof(p_authorization) IS DISTINCT FROM 'object'
    OR (SELECT count(*) FROM jsonb_object_keys(p_authorization))<>8
    OR NOT p_authorization ?& ARRAY['actorId','subject','subscriptionId','productId','revisionId','version','actionKey','validUntil']
    OR jsonb_typeof(p_authorization->'subject') IS DISTINCT FROM 'object'
    OR (SELECT count(*) FROM jsonb_object_keys(p_authorization->'subject'))<>2
    OR NOT (p_authorization->'subject') ?& ARRAY['kind','id']
    OR (p_authorization->>'actorId')::uuid IS DISTINCT FROM p_owner
    OR (p_authorization->>'subscriptionId')::uuid IS NULL OR (p_authorization->>'productId')::uuid IS NULL
    OR (p_authorization->>'revisionId')::uuid IS NULL OR (p_authorization->>'version')::bigint IS NULL OR (p_authorization->>'version')::bigint<1
    OR p_authorization->>'actionKey' IS DISTINCT FROM (CASE WHEN p_source_attempt IS NULL THEN 'assessment.start' ELSE 'assessment.retake' END) THEN
    RAISE EXCEPTION 'Invalid assessment authorization' USING ERRCODE='42501';
  END IF;

  subj_kind:=p_authorization#>>'{subject,kind}';
  subj_id:=(p_authorization#>>'{subject,id}')::uuid;

  IF subj_kind='user' THEN
    IF subj_id IS DISTINCT FROM p_owner THEN
      RAISE EXCEPTION 'Invalid assessment authorization' USING ERRCODE='42501';
    END IF;
  ELSIF subj_kind='organization' THEN
    IF subj_id IS NULL OR p_source_attempt IS NOT NULL THEN
      RAISE EXCEPTION 'Invalid assessment authorization' USING ERRCODE='42501';
    END IF;
    PERFORM 1 FROM public.organization_members m
      JOIN public.organizations o ON o.id=m.organization_id
      WHERE m.organization_id=subj_id
        AND m.user_id=p_owner
        AND m.status='active'
        AND o.organization_type IN ('school','college','university')
      FOR SHARE OF m;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Active educational organization membership required' USING ERRCODE='42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Invalid assessment authorization' USING ERRCODE='42501';
  END IF;

  valid_until:=(p_authorization->>'validUntil')::bigint;
  IF valid_until IS NULL OR floor(extract(epoch FROM clock_timestamp())*1000)>=valid_until THEN
    RAISE EXCEPTION 'Assessment authorization expired' USING ERRCODE='42501'; END IF;
  identity:=jsonb_build_object('owner',p_owner,'stream',p_stream,'grade',p_grade,'reference',p_reference,
    'context',p_context,'reuse',p_reuse,'authorization',p_authorization,'quota',p_quota,'sourceAttemptId',p_source_attempt,'proof',p_retake_proof);
  PERFORM pg_advisory_xact_lock(hashtextextended('subscription-assessment-operation:'||p_operation::text,0));
  BEGIN SELECT id INTO STRICT learner FROM public.learners WHERE user_id=p_owner FOR UPDATE;
  EXCEPTION WHEN NO_DATA_FOUND THEN RETURN NULL; END;
  IF floor(extract(epoch FROM clock_timestamp())*1000)>=valid_until THEN
    RAISE EXCEPTION 'Assessment authorization expired' USING ERRCODE='42501'; END IF;
  SELECT * INTO saved FROM public.subscription_assessment_claims WHERE operation_id=p_operation;
  IF FOUND THEN
    IF saved.actor_id<>p_owner OR saved.identity IS DISTINCT FROM identity THEN
      RAISE EXCEPTION 'Assessment operation identity differs' USING ERRCODE='22023'; END IF;
    SELECT to_jsonb(a) INTO current_attempt FROM public.personal_assessment_attempts a WHERE id=saved.attempt_id AND learner_id=learner;
    IF current_attempt->>'status' IS DISTINCT FROM 'in_progress' THEN
      RAISE EXCEPTION 'Assessment operation already finished' USING ERRCODE='P0001'; END IF;
    RETURN jsonb_build_object('attempt',current_attempt,'created',NOT p_reuse);
  END IF;
  IF p_source_attempt IS NOT NULL THEN
    SELECT * INTO source FROM public.personal_assessment_attempts WHERE id=p_source_attempt AND learner_id=learner FOR SHARE;
    IF NOT FOUND OR source.status IS DISTINCT FROM 'completed' OR source.stream_id IS DISTINCT FROM p_stream
      OR (p_stream IS NULL AND source.grade_level IS DISTINCT FROM p_grade) THEN
      RAISE EXCEPTION 'Retake source must be an owned completed assessment of the same stream' USING ERRCODE='42501'; END IF;
    IF EXISTS(SELECT 1 FROM public.subscription_assessment_claims WHERE attempt_id=source.id AND settlement_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Retake source must reference the original assessment' USING ERRCODE='42501'; END IF;
    IF jsonb_typeof(p_retake_proof) IS DISTINCT FROM 'object'
      OR (p_retake_proof->>'schemaVersion')::integer IS DISTINCT FROM 1
      OR (p_retake_proof->>'actorId')::uuid IS DISTINCT FROM p_owner
      OR p_retake_proof->'subject' IS DISTINCT FROM p_authorization->'subject'
      OR p_retake_proof->>'subscriptionId' IS DISTINCT FROM p_authorization->>'subscriptionId'
      OR p_retake_proof->>'productId' IS DISTINCT FROM p_authorization->>'productId'
      OR p_retake_proof->>'stateVersion' IS DISTINCT FROM p_authorization->>'version'
      OR (p_retake_proof->>'validUntil')::bigint IS DISTINCT FROM valid_until
      OR p_retake_proof#>>'{settlement,purpose}' IS DISTINCT FROM 'retake'
      OR p_retake_proof#>>'{settlement,referenceId}' IS DISTINCT FROM p_source_attempt::text
      OR p_retake_proof#>'{settlement,subject}' IS DISTINCT FROM p_authorization->'subject'
      OR p_retake_proof#>>'{settlement,subscriptionId}' IS DISTINCT FROM p_authorization->>'subscriptionId'
      OR p_retake_proof#>>'{settlement,productId}' IS DISTINCT FROM p_authorization->>'productId'
      OR (p_retake_proof#>>'{settlement,amountMinor}')::bigint IS NULL
      OR (p_retake_proof#>>'{settlement,amountMinor}')::bigint<1 THEN
      RAISE EXCEPTION 'Settled retake proof differs' USING ERRCODE='42501'; END IF;
    settlement:=(p_retake_proof#>>'{settlement,id}')::uuid;
    IF settlement IS NULL THEN RAISE EXCEPTION 'Retake settlement missing' USING ERRCODE='42501'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('subscription-assessment-settlement:'||settlement::text,0));
    PERFORM 1 FROM public.subscription_assessment_claims WHERE settlement_id=settlement;
    IF FOUND THEN RAISE EXCEPTION 'Retake settlement already consumed' USING ERRCODE='42501'; END IF;
  ELSIF p_retake_proof IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected retake proof' USING ERRCODE='22023';
  ELSIF EXISTS(SELECT 1 FROM public.personal_assessment_attempts WHERE learner_id=learner AND status='completed'
      AND stream_id IS NOT DISTINCT FROM p_stream AND (p_stream IS NOT NULL OR grade_level=p_grade))
    AND NOT (p_reuse AND EXISTS(SELECT 1 FROM public.personal_assessment_attempts WHERE learner_id=learner AND status='in_progress')) THEN
    RAISE EXCEPTION 'Retake payment required' USING ERRCODE='P0002';
  END IF;
  result:=public.start_owned_assessment(p_owner,p_stream,p_grade,p_reference,p_context,p_reuse);
  IF result IS NULL THEN RETURN NULL; END IF;
  IF floor(extract(epoch FROM clock_timestamp())*1000)>=valid_until THEN
    RAISE EXCEPTION 'Assessment authorization expired' USING ERRCODE='42501'; END IF;
  IF result->'created'='false'::jsonb THEN RETURN result; END IF;
  actual:=(result#>>'{attempt,id}')::uuid;
  IF p_quota IS NOT NULL THEN
    IF jsonb_typeof(p_quota) IS DISTINCT FROM 'object' OR p_quota ? 'resourceId'
      OR (p_quota->>'operationId')::uuid IS DISTINCT FROM p_operation
      OR (p_quota->>'actorId')::uuid IS DISTINCT FROM p_owner
      OR p_quota->'subject' IS DISTINCT FROM p_authorization->'subject'
      OR p_quota->>'subscriptionId' IS DISTINCT FROM p_authorization->>'subscriptionId'
      OR p_quota->>'productId' IS DISTINCT FROM p_authorization->>'productId'
      OR p_quota->>'revisionId' IS DISTINCT FROM p_authorization->>'revisionId'
      OR p_quota->>'version' IS DISTINCT FROM p_authorization->>'version'
      OR p_quota->>'actionKey' IS DISTINCT FROM p_authorization->>'actionKey' THEN
      RAISE EXCEPTION 'Assessment quota scope differs' USING ERRCODE='42501'; END IF;
    quota:=public.reserve_subscription_action_quota(p_quota||jsonb_build_object('resourceId',actual));
  END IF;
  -- Recheck after every contended lock/write. An expired proof rolls back the
  -- new attempt, quota and settlement claim together; no distributed lock claim.
  IF floor(extract(epoch FROM clock_timestamp())*1000)>=valid_until THEN
    RAISE EXCEPTION 'Assessment authorization expired' USING ERRCODE='42501'; END IF;
  INSERT INTO public.subscription_assessment_claims(operation_id,actor_id,attempt_id,settlement_id,identity,owner_proof,receipt)
    VALUES(p_operation,p_owner,actual,settlement,identity,p_retake_proof,result);
  RETURN result;
END; $$;
REVOKE ALL ON FUNCTION public.start_subscription_assessment(uuid,text,text,uuid,jsonb,boolean,uuid,jsonb,jsonb,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.start_subscription_assessment(uuid,text,text,uuid,jsonb,boolean,uuid,jsonb,jsonb,uuid,jsonb) TO service_role;

COMMIT;
