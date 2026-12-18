-- WS3 slice 22 (SP): retire Zoho projection + Hybrid assessment shadow reads.
-- New zoho-owned version store replaces plans_cache/subscription_cache/users_shadow
-- mirrors in the Zoho candidate-projection path (version-conflict semantics and
-- inventory/effective-access checks preserved on canonical JSON payloads).
-- Hybrid assessment branch and Zoho job publishing read contracted capacity from
-- subscription_capacity_snapshots. Shadow tables are dropped at the end, guarded
-- per object for fresh databases where later migrations recreate old shapes
-- (known fresh-reset limitation; existing databases upgrade cleanly).
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.zoho_projection_versions (
  entity_kind text NOT NULL CHECK (entity_kind IN ('plan','subscription')),
  entity_id uuid NOT NULL,
  auth_updated_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (entity_kind, entity_id)
);

DO $backfill$
BEGIN
  -- Fresh chains: cache columns arrive in later migrations; defer to final corrective migration.
  IF to_regclass('public.plans_cache') IS NOT NULL
     AND (SELECT count(*) FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'plans_cache'
             AND column_name IN ('id','plan_code','name','business_type','applicable_entities','pricing_matrix','base_features','entity_config','display_order','is_active','product_id','auth_updated_at')) = 12 THEN
    INSERT INTO public.zoho_projection_versions(entity_kind,entity_id,auth_updated_at,payload)
    SELECT 'plan', id, COALESCE(auth_updated_at, clock_timestamp()),
      jsonb_build_object('id',id,'plan_code',plan_code,'name',name,'business_type',business_type,
        'applicable_entities',to_jsonb(applicable_entities),'pricing_matrix',pricing_matrix,
        'base_features',base_features,'entity_config',entity_config,'display_order',display_order,
        'is_active',is_active,'product_id',product_id,'auth_updated_at',to_jsonb(auth_updated_at))
      FROM public.plans_cache
    ON CONFLICT(entity_kind,entity_id) DO NOTHING;
  END IF;
  IF to_regclass('public.subscription_cache') IS NOT NULL
     AND (SELECT count(*) FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'subscription_cache'
             AND column_name IN ('id','user_id','plan_id','plan_code','plan_name','plan_type','plan_amount','billing_cycle','features','status','subscription_start_date','subscription_end_date','product_id','auth_updated_at','organization_id','is_organization_subscription')) = 16 THEN
    INSERT INTO public.zoho_projection_versions(entity_kind,entity_id,auth_updated_at,payload)
    SELECT 'subscription', id, COALESCE(auth_updated_at, clock_timestamp()),
      jsonb_build_object('id',id,'user_id',user_id,'plan_id',plan_id,'plan_code',plan_code,
        'plan_name',plan_name,'plan_type',plan_type,'plan_amount',plan_amount,'billing_cycle',billing_cycle,
        'features',features,'status',status,'subscription_start_date',to_jsonb(subscription_start_date),
        'subscription_end_date',to_jsonb(subscription_end_date),'product_id',product_id,
        'auth_updated_at',to_jsonb(auth_updated_at),'organization_id',organization_id,
        'is_organization_subscription',COALESCE(is_organization_subscription,false))
      FROM public.subscription_cache
     WHERE organization_id IS NULL AND COALESCE(is_organization_subscription,false)=false
    ON CONFLICT(entity_kind,entity_id) DO NOTHING;
  END IF;
END
$backfill$;

REVOKE ALL ON public.zoho_projection_versions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.zoho_projection_versions TO service_role;

DO $drop_shadow_trigger$
BEGIN
  IF to_regclass('public.users_shadow') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS zoho_private_shadow_owner ON public.users_shadow;
  END IF;
END
$drop_shadow_trigger$;
DO $rw_start_subscription_assessment$
BEGIN
  IF to_regprocedure('public.start_subscription_assessment(uuid,text,text,uuid,jsonb,boolean,uuid,jsonb,jsonb,uuid,jsonb)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_start_subscription_assessment$
CREATE OR REPLACE FUNCTION public.start_subscription_assessment(p_owner uuid, p_stream text, p_grade text, p_reference uuid, p_context jsonb, p_reuse boolean, p_operation uuid, p_authorization jsonb, p_quota jsonb, p_source_attempt uuid, p_retake_proof jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
    -- Admin-granted Hybrid contracts have no plan_revision_id; verify the live
    -- active Hybrid contract in the SSO-refreshed capacity snapshot.
    IF (p_authorization->>'revisionId')::uuid='a0000000-0000-4000-8000-000000000040'::uuid THEN
      PERFORM 1 FROM public.subscription_capacity_snapshots sc
        WHERE sc.subscription_id=(p_authorization->>'subscriptionId')::uuid
          AND sc.organization_id=subj_id
          AND sc.is_organization_subscription IS TRUE
          AND sc.plan_id='a0000000-0000-4000-8000-000000000040'::uuid
          AND sc.plan_revision_id IS NULL
          AND sc.status='active'
          AND (sc.product_id IS NULL OR sc.product_id=(p_authorization->>'productId')::uuid)
          AND (sc.subscription_start_date IS NULL OR sc.subscription_start_date<=clock_timestamp())
          AND (sc.subscription_end_date IS NULL OR sc.subscription_end_date>clock_timestamp())
        FOR SHARE OF sc;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Active Hybrid organization subscription required' USING ERRCODE='42501';
      END IF;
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
END; $function$
$mig_start_subscription_assessment$;
END
$rw_start_subscription_assessment$;
DO $rw_zoho_apply_job_operation_effect$
BEGIN
  IF to_regprocedure('public.zoho_apply_job_operation_effect(jsonb)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_zoho_apply_job_operation_effect$
CREATE OR REPLACE FUNCTION public.zoho_apply_job_operation_effect(p_grant jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE op public.zoho_approved_operations; policy public.zoho_job_publisher_policies;
 link public.zoho_job_links; job public.opportunities; d jsonb; status_value text; employment_value text;
 target uuid; receipt jsonb; feature uuid; numeric_limit numeric; enabled_value boolean; plan uuid;
 addon numeric:=0; count_value bigint; field text; publisher uuid; mapped boolean;
BEGIN
 IF p_grant->>'module' IS DISTINCT FROM 'Job_Openings' OR p_grant->>'action' IS DISTINCT FROM 'apply_job'
 OR p_grant->>'emailPolicy' IS DISTINCT FROM 'forbidden' OR octet_length(p_grant::text)>131072 THEN
  RAISE EXCEPTION 'Job approval unavailable' USING ERRCODE='22023'; END IF;
 -- Match the control-plane lock order; source/config/approval cannot change
 -- between the final authority check and the target write.
 op:=public.zoho_lock_operation((p_grant->>'operationId')::uuid);
 receipt:=public.zoho_find_job_operation_receipt(op.id,p_grant->>'sourceHash');
 IF receipt IS NOT NULL THEN
  IF op.source_hash IS DISTINCT FROM p_grant->>'sourceHash' THEN RAISE EXCEPTION 'Receipt mismatch'; END IF;
  RETURN receipt; -- Read-only repair remains possible after lease/approval expiry.
 END IF;
 IF NOT public.zoho_is_live_approved_operation(p_grant) THEN RAISE EXCEPTION 'Job approval unavailable'; END IF;
 publisher:=(p_grant->>'publisherOrganizationId')::uuid;
 -- All integrations for this publisher share the same quota lock.
 PERFORM 1 FROM public.organizations WHERE id=publisher FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Publisher unavailable' USING ERRCODE='ZJ001'; END IF;
 -- Hold the target relation's DML lock before reviewing metadata, including
 -- for draft creates that do not run the quota count. Conflicting table DDL
 -- (DEFAULT/rule/trigger installation) cannot slip between review and INSERT.
 LOCK TABLE public.opportunities IN ROW EXCLUSIVE MODE;
 SELECT * INTO policy FROM public.zoho_job_publisher_policies WHERE connection_id=(p_grant->>'connectionId')::uuid;
 IF NOT FOUND OR NOT policy.enabled OR NOT policy.no_email_reviewed OR policy.config_revision<>op.config_revision
 OR NOT public.zoho_job_publisher_ready() THEN
  RAISE EXCEPTION 'Job publication policy unavailable' USING ERRCODE='ZJ001'; END IF;
 d:=op.approved_data;
 IF jsonb_typeof(d)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(d))<>8
 OR NOT d ?& ARRAY['title','company_name','department','location','employment_type','description','source_status','application_link'] THEN
  RAISE EXCEPTION 'Reviewed job mapping unavailable' USING ERRCODE='ZJ001'; END IF;
 IF jsonb_typeof(d->'department') IS DISTINCT FROM 'string' OR length(d->>'department')>150 THEN
   RAISE EXCEPTION 'Invalid optional job department' USING ERRCODE='ZJ001';
 END IF;
 FOREACH field IN ARRAY ARRAY['title','company_name','location','employment_type'] LOOP
  IF jsonb_typeof(d->field) IS DISTINCT FROM 'string' OR length(trim(d->>field)) NOT BETWEEN 1 AND 500 THEN
   RAISE EXCEPTION 'Invalid job field' USING ERRCODE='ZJ001'; END IF;
 END LOOP;
 IF jsonb_typeof(d->'description') IS DISTINCT FROM 'string' OR length(d->>'description')>32000
 OR jsonb_typeof(d->'source_status') IS DISTINCT FROM 'string' OR jsonb_typeof(d->'application_link') IS DISTINCT FROM 'string'
 OR length(d->>'application_link')>2048 OR ((d->>'application_link')<>'' AND (d->>'application_link') !~ '^https://[^[:space:]]+$') THEN
  RAISE EXCEPTION 'Invalid job content' USING ERRCODE='ZJ001'; END IF;
 status_value:=policy.status_map->>(d->>'source_status');
 employment_value:=policy.employment_map->>(d->>'employment_type');
 IF status_value NOT IN ('open','closed','draft') OR status_value IS NULL OR employment_value NOT IN ('job','internship','contract') OR employment_value IS NULL THEN
  RAISE EXCEPTION 'Job status or employment mapping unavailable' USING ERRCODE='ZJ001'; END IF;
 SELECT * INTO link FROM public.zoho_job_links WHERE record_id=op.record_id FOR UPDATE;
 mapped:=FOUND;
 IF mapped THEN
  IF op.expected_target_id IS DISTINCT FROM link.target_id OR link.publisher_id<>publisher OR link.source_revision>=op.record_revision THEN
   RAISE EXCEPTION 'Job target or version conflict' USING ERRCODE='ZJ001'; END IF;
  target:=link.target_id;
  SELECT * INTO STRICT job FROM public.opportunities WHERE id=target FOR UPDATE;
  IF job.organization_id IS DISTINCT FROM publisher OR public.zoho_job_target_fingerprint(job)<>link.target_fingerprint
   OR job.learning_requirements IS DISTINCT FROM '[]'::jsonb THEN
   RAISE EXCEPTION 'Job ownership or destination changed' USING ERRCODE='ZJ001'; END IF;
 ELSE
  -- No heuristic/title/email matching or takeover of an existing local job.
  IF op.expected_target_id IS NOT NULL THEN RAISE EXCEPTION 'Unmanaged job target' USING ERRCODE='ZJ001'; END IF;
  IF status_value='closed' THEN RAISE EXCEPTION 'Cannot create a closed job' USING ERRCODE='ZJ001'; END IF;
  target:=gen_random_uuid();
 END IF;
 IF status_value='open' AND (NOT mapped OR NOT coalesce(job.is_active,false) OR job.status IS DISTINCT FROM 'open') THEN
  SELECT id INTO feature FROM public.features WHERE feature_key='active_job_posts';
  IF feature IS NULL THEN RAISE EXCEPTION 'Publishing entitlement unavailable' USING ERRCODE='ZJ001'; END IF;
  SELECT value_numeric,coalesce(is_enabled,false) INTO numeric_limit,enabled_value FROM public.tenant_entitlement_overrides
   WHERE tenant_id=publisher AND feature_id=feature AND (expires_at IS NULL OR expires_at>clock_timestamp()) ORDER BY updated_at DESC LIMIT 1;
  IF NOT FOUND THEN
   SELECT s.plan_id INTO plan FROM public.subscription_capacity_snapshots s
    WHERE (s.organization_id=publisher OR s.user_id=publisher) AND s.status='active' ORDER BY s.synced_at DESC LIMIT 1;
   SELECT value_numeric,coalesce(is_enabled,false) INTO numeric_limit,enabled_value FROM public.plan_entitlements
    WHERE plan_id=plan AND feature_id=feature
    ORDER BY (plan_id=plan) DESC LIMIT 1;
  END IF;
  IF NOT coalesce(enabled_value,false) THEN RAISE EXCEPTION 'Publishing entitlement unavailable' USING ERRCODE='ZJ001'; END IF;
  SELECT coalesce(sum(quantity),0) INTO addon FROM public.get_addon_numeric_grants(publisher) WHERE feature_key='active_job_posts';
  SELECT count(*) INTO count_value FROM public.opportunities WHERE organization_id=publisher AND (is_active OR status='open') AND id<>target;
  IF numeric_limit IS NOT NULL AND (numeric_limit<0 OR count_value>=numeric_limit+addon) THEN RAISE EXCEPTION 'Publishing quota exceeded' USING ERRCODE='ZJ001'; END IF;
 END IF;
 IF op.lease_expires_at<=clock_timestamp() OR op.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Job lease expired' USING ERRCODE='ZJ001'; END IF;
 IF NOT mapped THEN
  INSERT INTO public.opportunities(id,title,job_title,company_name,department,location,employment_type,description,application_link,status,is_active,organization_id)
  VALUES(target,d->>'title',d->>'title',d->>'company_name',d->>'department',d->>'location',employment_value,d->>'description',nullif(d->>'application_link',''),status_value,status_value='open',publisher)
  RETURNING * INTO job;
 ELSE
  UPDATE public.opportunities SET title=d->>'title',job_title=d->>'title',company_name=d->>'company_name',department=d->>'department',location=d->>'location',
   employment_type=employment_value,description=d->>'description',embedding=NULL,application_link=nullif(d->>'application_link',''),status=status_value,is_active=status_value='open'
   WHERE id=target RETURNING * INTO job;
 END IF;
 IF public.zoho_job_target_fingerprint(job) IS DISTINCT FROM public.zoho_job_target_fingerprint((SELECT j FROM public.opportunities j WHERE j.id=target))
 OR job.organization_id IS DISTINCT FROM publisher OR job.status IS DISTINCT FROM status_value OR job.is_active IS DISTINCT FROM (status_value='open')
 OR job.title IS DISTINCT FROM d->>'title' OR job.job_title IS DISTINCT FROM d->>'title' OR job.company_name IS DISTINCT FROM d->>'company_name'
 OR job.department IS DISTINCT FROM d->>'department' OR job.location IS DISTINCT FROM d->>'location' OR job.employment_type IS DISTINCT FROM employment_value
 OR job.description IS DISTINCT FROM d->>'description' OR job.application_link IS DISTINCT FROM nullif(d->>'application_link','')
 OR job.learning_requirements IS DISTINCT FROM '[]'::jsonb THEN
  RAISE EXCEPTION 'Job postcondition failed'; END IF;
 INSERT INTO public.zoho_job_links(record_id,target_id,publisher_id,source_revision,source_hash,target_fingerprint)
 VALUES(op.record_id,target,publisher,op.record_revision,op.source_hash,public.zoho_job_target_fingerprint(job))
 ON CONFLICT(record_id) DO UPDATE SET source_revision=excluded.source_revision,source_hash=excluded.source_hash,target_fingerprint=excluded.target_fingerprint;
 IF op.lease_expires_at<=clock_timestamp() OR op.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Job lease expired'; END IF;
 INSERT INTO public.zoho_job_receipts(operation_id,source_hash,target_id) VALUES(op.id,op.source_hash,target);
 RETURN public.zoho_find_job_operation_receipt(op.id,op.source_hash);
END $function$
$mig_zoho_apply_job_operation_effect$;
END
$rw_zoho_apply_job_operation_effect$;
DO $rw_zoho_candidate_projection_fingerprint$
BEGIN
  IF to_regprocedure('public.zoho_candidate_projection_fingerprint(uuid,uuid,uuid[],uuid[])') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_zoho_candidate_projection_fingerprint$
CREATE OR REPLACE FUNCTION public.zoho_candidate_projection_fingerprint(p_user uuid, p_learner uuid, p_subs uuid[], p_plans uuid[])
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT encode(sha256(convert_to(jsonb_build_object(
    'user',(SELECT jsonb_build_object('id',id,'email',email,'role',role,'organizationId',"organizationId",'active',"isActive") FROM public.users WHERE id=p_user),
    'shadow',(SELECT jsonb_build_object('id',id,'email',email) FROM public.users WHERE id=p_user),
    'learner',(SELECT jsonb_build_object('id',id,'user_id',user_id,'email',email,'deleted',is_deleted,
      'school_id',school_id,'college_id',college_id,'universityId',"universityId",'notifications',notification_settings) FROM public.learners WHERE id=p_learner),
    'subscriptions',(SELECT jsonb_agg(v.payload - ARRAY['synced_at','created_at','updated_at'] ORDER BY v.entity_id) FROM public.zoho_projection_versions v WHERE v.entity_kind='subscription' AND v.entity_id=ANY(p_subs)),
    'personalInventory',(SELECT jsonb_agg(v.entity_id ORDER BY v.entity_id) FROM public.zoho_projection_versions v WHERE v.entity_kind='subscription' AND v.payload->>'user_id'=p_user::text
      AND v.payload->'organization_id'='null'::jsonb AND v.payload->'is_organization_subscription'='false'::jsonb
      AND v.payload->>'product_id' IN (SELECT payload->>'product_id' FROM public.zoho_projection_versions WHERE entity_kind='subscription' AND entity_id=ANY(p_subs))),
    'plans',(SELECT jsonb_agg(v.payload - ARRAY['synced_at','created_at','updated_at'] ORDER BY v.entity_id) FROM public.zoho_projection_versions v WHERE v.entity_kind='plan' AND v.entity_id=ANY(p_plans))
  )::text,'UTF8')),'hex');
$function$
$mig_zoho_candidate_projection_fingerprint$;
END
$rw_zoho_candidate_projection_fingerprint$;
DO $rw_zoho_apply_candidate_projection$
BEGIN
  IF to_regprocedure('public.zoho_apply_candidate_projection(text,text)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_zoho_apply_candidate_projection$
CREATE OR REPLACE FUNCTION public.zoho_apply_candidate_projection(p_snapshot text, p_projection_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE b jsonb; u jsonb; v jsonb; expected jsonb; actual jsonb; target uuid; operation uuid; learner uuid;
  source_hash text; learner_context boolean:=false; mirror_role public.users.role%TYPE; private_profile boolean:=false; existing public.users; profile public.learners;
  receipt public.zoho_candidate_projections; subs uuid[]:='{}'; plans uuid[]:='{}'; version timestamptz;
BEGIN
  IF p_snapshot IS NULL OR octet_length(p_snapshot)>131072 OR p_projection_hash IS NULL
    OR encode(sha256(convert_to(p_snapshot,'UTF8')),'hex')<>p_projection_hash THEN
    RAISE EXCEPTION 'Invalid canonical snapshot' USING ERRCODE='22023'; END IF;
  b:=p_snapshot::jsonb; u:=b->'user'; target:=(b->>'targetId')::uuid; operation:=(b->>'operationId')::uuid;
  source_hash:=b->>'sourceHash';
  IF b->>'version' IS DISTINCT FROM '1' OR b->>'emailPolicy' IS DISTINCT FROM 'forbidden'
    OR source_hash IS NULL OR source_hash !~ '^[a-f0-9]{64}$' OR target IS NULL OR operation IS NULL
    OR u->>'id' IS DISTINCT FROM target::text OR u->>'email' IS NULL OR length(u->>'email')>320
    OR b->>'identityOutcome' NOT IN ('created','existing_access_preserved') OR b->>'identityOutcome' IS NULL
    OR jsonb_typeof(b->'subscriptions') IS DISTINCT FROM 'array' OR jsonb_typeof(b->'plans') IS DISTINCT FROM 'array'
    OR jsonb_array_length(b->'subscriptions') NOT BETWEEN 1 AND 25 OR jsonb_array_length(b->'plans') NOT BETWEEN 1 AND 25 THEN
    RAISE EXCEPTION 'Unsupported canonical snapshot' USING ERRCODE='22023'; END IF;
  IF b ? 'learnerContext' THEN
    learner_context:=jsonb_typeof(b->'learnerContext')='object'
      AND b->'learnerContext'->>'version'='1' AND b->'learnerContext'->>'role'='learner'
      AND b->'learnerContext'->>'productCode'='skillpassport' AND b->'learnerContext'->'active'='true'::jsonb
      AND b->'learnerContext'->>'membershipId' ~ '^[0-9a-fA-F-]{36}$'
      AND b->'learnerContext'->>'organizationId' ~ '^[0-9a-fA-F-]{36}$'
      AND b->'learnerContext'->'source'->>'sourceOrgId' ~ '^[0-9]{1,40}$'
      AND b->'learnerContext'->'source'->>'externalId' ~ '^[0-9]{1,40}$';
    IF learner_context IS DISTINCT FROM true THEN RAISE EXCEPTION 'Invalid learner context' USING ERRCODE='22023'; END IF;
    PERFORM (b->'learnerContext'->>'membershipId')::uuid,(b->'learnerContext'->>'organizationId')::uuid;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('zoho-projection:'||target::text,0));
  IF EXISTS(SELECT 1 FROM public.zoho_candidate_erased_operations WHERE operation_id=operation)
    OR (learner_context AND EXISTS(SELECT 1 FROM public.zoho_candidate_source_erasure WHERE source_org_id=b->'learnerContext'->'source'->>'sourceOrgId'
      AND external_id=b->'learnerContext'->'source'->>'externalId' AND target_id=target AND suppressed)) THEN
    RAISE EXCEPTION 'Erased connector operation cannot be replayed' USING ERRCODE='22023'; END IF;

  IF EXISTS(SELECT 1 FROM public.zoho_candidate_projections WHERE (operation_id=operation OR target_id=target)
    AND (user_id IS NULL OR learner_id IS NULL)) THEN
    RAISE EXCEPTION 'Deleted projection requires separate review' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM public.zoho_candidate_projections p WHERE p.operation_id=operation AND (p.source_hash<>b->>'sourceHash' OR p.target_id<>target)) THEN
    RAISE EXCEPTION 'Projection operation conflict' USING ERRCODE='40001'; END IF;
  SELECT * INTO existing FROM public.users WHERE id=target FOR UPDATE;
  IF FOUND THEN
    IF existing.email IS DISTINCT FROM u->>'email' OR existing."isActive" IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Existing profile requires review' USING ERRCODE='22023'; END IF;
    SELECT * INTO profile FROM public.learners WHERE user_id=target FOR UPDATE;
    IF FOUND THEN
      IF profile.email IS DISTINCT FROM existing.email OR profile.is_deleted IS DISTINCT FROM false THEN
        RAISE EXCEPTION 'Existing learner requires review' USING ERRCODE='22023'; END IF;
      learner:=profile.id;
      private_profile:=EXISTS(SELECT 1 FROM public.zoho_candidate_projections p WHERE p.target_id=target AND p.private_profile IS TRUE);
      IF private_profile THEN PERFORM public.zoho_assert_private_projection_boundary(); END IF;
    ELSE
      -- Repair a missing learner mirror without rewriting the existing app user,
      -- its organization, preferences or privileges. Tombstones above still deny.
      PERFORM public.zoho_assert_private_projection_boundary();
      IF (NOT learner_context AND (existing.role::text IS DISTINCT FROM 'learner' OR u->>'primaryRole' IS DISTINCT FROM 'learner'))
        OR u->>'name' IS NULL OR length(trim(u->>'name')) NOT BETWEEN 2 AND 150 THEN
        RAISE EXCEPTION 'Missing learner context requires review' USING ERRCODE='22023'; END IF;
      INSERT INTO public.learners(user_id,email,name,notification_settings,metadata)
        VALUES(target,u->>'email',u->>'name',
          '{"weeklyDigest":false,"monthlyReport":false,"newOpportunities":false,"applicationUpdates":false,"emailNotifications":false,"recruitingMessages":false}',
          '{"origin":"zoho_recruit","emailPolicy":"forbidden"}') RETURNING id INTO learner;
      private_profile:=true;
    END IF;
  ELSE
    -- A flag is not authorization to place private PII into browser-readable tables.
    PERFORM public.zoho_assert_private_projection_boundary();
    IF b->>'identityOutcome' NOT IN ('created','existing_access_preserved') OR (u->>'primaryRole' IS DISTINCT FROM 'learner' AND NOT learner_context)
      OR length(trim(u->>'name')) NOT BETWEEN 2 AND 150 OR u->>'name' IS NULL THEN
      RAISE EXCEPTION 'New profile requires review' USING ERRCODE='22023'; END IF;
    IF learner_context AND (b->'learnerContext'->'primaryContext'->>'role' IS DISTINCT FROM u->>'primaryRole'
      OR b->'learnerContext'->'primaryContext'->>'membershipId' IS NULL OR b->'learnerContext'->'primaryContext'->>'organizationId' IS NULL
      OR u->>'primaryRole' NOT IN ('learner','recruiter','school_educator','college_educator','school_student','college_student')) THEN
      RAISE EXCEPTION 'Canonical primary role requires its existing application context' USING ERRCODE='22023'; END IF;
    IF learner_context THEN PERFORM (b->'learnerContext'->'primaryContext'->>'membershipId')::uuid,(b->'learnerContext'->'primaryContext'->>'organizationId')::uuid; END IF;
    BEGIN mirror_role:=u->>'primaryRole';
    EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'Canonical primary role has no application mapping' USING ERRCODE='22023'; END;
    INSERT INTO public.users(id,email,role,"organizationId","firstName","lastName",metadata)
      VALUES(target,u->>'email',mirror_role,NULL,split_part(u->>'name',' ',1),trim(substr(u->>'name',length(split_part(u->>'name',' ',1))+1)),
        '{"origin":"zoho_recruit","emailPolicy":"forbidden"}');
    INSERT INTO public.learners(user_id,email,name,notification_settings,metadata)
      VALUES(target,u->>'email',u->>'name',
        '{"weeklyDigest":false,"monthlyReport":false,"newOpportunities":false,"applicationUpdates":false,"emailNotifications":false,"recruitingMessages":false}',
        '{"origin":"zoho_recruit","emailPolicy":"forbidden"}') RETURNING id INTO learner;
    private_profile:=true;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.users WHERE id=target AND email=u->>'email') THEN
    RAISE EXCEPTION 'Identity mirror conflict' USING ERRCODE='40001'; END IF;
  -- A stale/equal conflicting cache version is never overwritten. Compare all
  -- canonical fields after upsert; reject the entire transaction on disagreement.
  FOR v IN SELECT value FROM jsonb_array_elements(b->'plans') ORDER BY value->>'id' LOOP
    version:=(v->>'updated_at')::timestamptz;
    IF version IS NULL THEN RAISE EXCEPTION 'Plan version required' USING ERRCODE='22023'; END IF;
    expected:=(v-'updated_at')||jsonb_build_object('auth_updated_at',version);
    INSERT INTO public.zoho_projection_versions(entity_kind,entity_id,auth_updated_at,payload)
      VALUES('plan',(v->>'id')::uuid,version,expected)
    ON CONFLICT(entity_kind,entity_id) DO UPDATE SET auth_updated_at=excluded.auth_updated_at,payload=excluded.payload
      WHERE zoho_projection_versions.auth_updated_at<excluded.auth_updated_at;
    SELECT payload INTO actual FROM public.zoho_projection_versions WHERE entity_kind='plan' AND entity_id=(v->>'id')::uuid;
    IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Plan version conflict' USING ERRCODE='40001'; END IF;
    plans:=array_append(plans,(v->>'id')::uuid);
  END LOOP;
  FOR v IN SELECT value FROM jsonb_array_elements(b->'subscriptions') ORDER BY value->>'id' LOOP
    version:=(v->>'updated_at')::timestamptz;
    IF v->>'user_id' IS DISTINCT FROM target::text OR version IS NULL OR NOT ((v->>'plan_id')::uuid=ANY(plans)) THEN
      RAISE EXCEPTION 'Subscription context conflict' USING ERRCODE='22023'; END IF;
    expected:=(v-'updated_at')||jsonb_build_object('auth_updated_at',version,'organization_id',NULL,'is_organization_subscription',false,
      'subscription_start_date',(v->>'subscription_start_date')::timestamptz,'subscription_end_date',(v->>'subscription_end_date')::timestamptz,
      'plan_name',(SELECT p->>'name' FROM jsonb_array_elements(b->'plans') p WHERE p->>'id'=v->>'plan_id'));
    INSERT INTO public.zoho_projection_versions(entity_kind,entity_id,auth_updated_at,payload)
      VALUES('subscription',(v->>'id')::uuid,version,expected)
    ON CONFLICT(entity_kind,entity_id) DO UPDATE SET auth_updated_at=excluded.auth_updated_at,payload=excluded.payload
      WHERE zoho_projection_versions.payload->>'user_id'=target::text AND zoho_projection_versions.payload->'organization_id'='null'::jsonb
        AND zoho_projection_versions.payload->'is_organization_subscription'='false'::jsonb
        AND zoho_projection_versions.auth_updated_at<excluded.auth_updated_at;
    SELECT payload INTO actual FROM public.zoho_projection_versions WHERE entity_kind='subscription' AND entity_id=(v->>'id')::uuid;
    IF actual IS DISTINCT FROM expected THEN
      -- Generic subscription sync historically derives plan_name from plan_type,
      -- while catalog-aware sync uses the catalog name. Reconcile only that label
      -- on an otherwise identical version; never relax access/identity guards.
      IF (actual-'plan_name') IS DISTINCT FROM (expected-'plan_name') THEN
        RAISE EXCEPTION 'Subscription version conflict' USING ERRCODE='40001'; END IF;
      UPDATE public.zoho_projection_versions SET payload=payload||jsonb_build_object('plan_name',expected->>'plan_name') WHERE entity_kind='subscription' AND entity_id=(v->>'id')::uuid;
    END IF;
    subs:=array_append(subs,(v->>'id')::uuid);
  END LOOP;
  IF EXISTS(SELECT 1 FROM public.zoho_projection_versions s WHERE s.entity_kind='subscription' AND s.payload->>'user_id'=target::text
    AND s.payload->'organization_id'='null'::jsonb AND s.payload->'is_organization_subscription'='false'::jsonb
    AND s.payload->>'product_id' IN (SELECT value->>'product_id' FROM jsonb_array_elements(b->'subscriptions'))
    AND NOT (s.entity_id=ANY(subs))) THEN
    RAISE EXCEPTION 'Canonical subscription inventory changed' USING ERRCODE='40001'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.zoho_projection_versions WHERE entity_kind='subscription' AND entity_id=ANY(subs) AND payload->>'user_id'=target::text
    AND payload->>'status' IN ('active','grace_period') AND (payload->>'subscription_end_date' IS NULL OR (payload->>'subscription_end_date')::timestamptz>clock_timestamp())) THEN
    RAISE EXCEPTION 'Effective access unavailable' USING ERRCODE='22023'; END IF;
  INSERT INTO public.zoho_candidate_projections(operation_id,source_hash,projection_hash,target_id,user_id,learner_id,private_profile,subscription_ids,plan_ids,postcondition_hash)
    VALUES(operation,source_hash,p_projection_hash,target,target,learner,private_profile,subs,plans,
      public.zoho_candidate_projection_fingerprint(target,learner,subs,plans))
    ON CONFLICT(operation_id,projection_hash) DO UPDATE SET postcondition_hash=excluded.postcondition_hash
    RETURNING * INTO receipt;
  RETURN jsonb_build_object('operationId',operation,'sourceHash',source_hash,'projectionHash',p_projection_hash,'projectionReceiptId',receipt.receipt_id,'emailPolicy','forbidden');
END;
$function$
$mig_zoho_apply_candidate_projection$;
END
$rw_zoho_apply_candidate_projection$;
DO $rw_zoho_check_candidate_projection_before_erasure$
BEGIN
  IF to_regprocedure('public.zoho_check_candidate_projection_before_erasure(uuid,text,text,uuid)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_zoho_check_candidate_projection_before_erasure$
CREATE OR REPLACE FUNCTION public.zoho_check_candidate_projection_before_erasure(p_operation uuid, p_source_hash text, p_projection_hash text, p_receipt uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF EXISTS(SELECT 1 FROM public.zoho_candidate_projections WHERE operation_id=p_operation AND private_profile) THEN
    PERFORM public.zoho_assert_private_projection_boundary();
  END IF;
  RETURN EXISTS(SELECT 1 FROM public.zoho_candidate_projections r
    JOIN public.users u ON u.id=r.user_id AND u."isActive" IS TRUE
    JOIN public.learners l ON l.id=r.learner_id AND l.user_id=u.id AND l.is_deleted IS FALSE
    WHERE r.operation_id=p_operation AND r.source_hash=p_source_hash AND r.projection_hash=p_projection_hash AND r.receipt_id=p_receipt
      AND r.postcondition_hash=public.zoho_candidate_projection_fingerprint(r.user_id,r.learner_id,r.subscription_ids,r.plan_ids)
      AND EXISTS(SELECT 1 FROM public.zoho_projection_versions s WHERE s.entity_kind='subscription' AND s.entity_id=ANY(r.subscription_ids) AND s.payload->>'user_id'=r.user_id::text
        AND s.payload->>'status' IN ('active','grace_period') AND (s.payload->>'subscription_end_date' IS NULL OR (s.payload->>'subscription_end_date')::timestamptz>now())));
END;
$function$
$mig_zoho_check_candidate_projection_before_erasure$;
END
$rw_zoho_check_candidate_projection_before_erasure$;
DO $rw_zoho_candidate_projection_ready_before_administration$
BEGIN
  IF to_regprocedure('public.zoho_candidate_projection_ready_before_administration()') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_zoho_candidate_projection_ready_before_administration$
CREATE OR REPLACE FUNCTION public.zoho_candidate_projection_ready_before_administration()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE signature text; relation text;
BEGIN
  IF to_regprocedure('public.zoho_assert_private_projection_boundary()') IS NULL THEN RETURN false; END IF;
  PERFORM public.zoho_assert_private_projection_boundary();
  IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN (VALUES('anon'),('authenticated')) browser(role)
    WHERE n.nspname='public' AND c.relname IN ('zoho_staged_records','zoho_approved_operations','zoho_deferred_records',
      'zoho_connection_secrets','zoho_oauth_states','zoho_candidate_projections')
    AND (has_table_privilege(browser.role,c.oid,'SELECT,INSERT,UPDATE,DELETE')
      OR has_any_column_privilege(browser.role,c.oid,'SELECT,INSERT,UPDATE'))) THEN RETURN false; END IF;
  FOREACH signature IN ARRAY ARRAY[
    'public.zoho_generic_identity_sync_policy(uuid)',
    'public.zoho_apply_candidate_projection(text,text)',
    'public.zoho_check_candidate_projection(uuid,text,text,uuid)'
  ] LOOP
    IF to_regprocedure(signature) IS NULL
      OR NOT has_function_privilege('service_role',to_regprocedure(signature),'EXECUTE')
      OR has_function_privilege('anon',to_regprocedure(signature),'EXECUTE')
      OR has_function_privilege('authenticated',to_regprocedure(signature),'EXECUTE') THEN RETURN false; END IF;
  END LOOP;
  FOREACH relation IN ARRAY ARRAY['zoho_candidate_projections','users','learners','zoho_projection_versions',
    'zoho_recruiter_learners','zoho_recruiter_pipeline_candidates','zoho_recruiter_pipeline_candidates_detailed',
    'zoho_recruiter_applied_jobs','zoho_recruiter_interviews','zoho_recruiter_shortlist_candidates',
    'zoho_recruiter_trainings','zoho_recruiter_certificates','zoho_recruiter_skills'] LOOP
    IF to_regclass('public.'||relation) IS NULL THEN RETURN false; END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM (VALUES('anon'),('authenticated'),('service_role')) browser(role)
    WHERE has_table_privilege(browser.role,'public.zoho_candidate_projections','INSERT,UPDATE,DELETE')
      OR has_any_column_privilege(browser.role,'public.zoho_candidate_projections','INSERT,UPDATE')) THEN RETURN false; END IF;
  IF (SELECT count(*) FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgenabled IN ('O','A')
    AND (t.tgrelid='public.learners'::regclass AND t.tgname='zoho_private_learner_owner')
    AND t.tgfoid=to_regprocedure('public.zoho_protect_candidate_owner()'))<>1 THEN RETURN false; END IF;
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  -- Unavailable/incompatible storage is never a positive readiness assertion.
  RETURN false;
END;
$function$
$mig_zoho_candidate_projection_ready_before_administration$;
END
$rw_zoho_candidate_projection_ready_before_administration$;
DO $rw_zoho_assert_private_projection_boundary_before_administration$
BEGIN
  IF to_regprocedure('public.zoho_assert_private_projection_boundary_before_administration()') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_zoho_assert_private_projection_boundary_before_administration$
CREATE OR REPLACE FUNCTION public.zoho_assert_private_projection_boundary_before_administration()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF EXISTS (
    WITH RECURSIVE protected(oid) AS (
      SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relname IN ('users','learners','zoho_projection_versions')
      UNION
      SELECT r.ev_class FROM protected p
        JOIN pg_depend d ON d.refobjid=p.oid AND d.refclassid='pg_class'::regclass
          AND d.classid='pg_rewrite'::regclass
        JOIN pg_rewrite r ON r.oid=d.objid WHERE r.ev_class<>p.oid
    )
    SELECT 1 FROM protected p CROSS JOIN (VALUES ('anon'),('authenticated')) AS browser(role)
    WHERE has_table_privilege(browser.role,p.oid,'SELECT,INSERT,UPDATE,DELETE')
       OR has_any_column_privilege(browser.role,p.oid,'SELECT,INSERT,UPDATE')
  ) OR EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog','information_schema')
      AND NOT public.zoho_private_boundary_safe_routine(p.oid)
      AND (has_schema_privilege('anon',n.oid,'USAGE') AND has_function_privilege('anon',p.oid,'EXECUTE')
        OR has_schema_privilege('authenticated',n.oid,'USAGE') AND has_function_privilege('authenticated',p.oid,'EXECUTE'))
  ) THEN
    RAISE EXCEPTION 'Private projection requires a verified server-only data boundary' USING ERRCODE='42501';
  END IF;
END;
$function$
$mig_zoho_assert_private_projection_boundary_before_administration$;
END
$rw_zoho_assert_private_projection_boundary_before_administration$;
DO $rw_zoho_protect_candidate_owner$
BEGIN
  IF to_regprocedure('public.zoho_protect_candidate_owner()') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_zoho_protect_candidate_owner$
CREATE OR REPLACE FUNCTION public.zoho_protect_candidate_owner()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id AND EXISTS(SELECT 1 FROM public.zoho_candidate_projections WHERE target_id=OLD.user_id AND private_profile) THEN
    RAISE EXCEPTION 'Imported profile owner is immutable' USING ERRCODE='22023'; END IF;
  RETURN NEW;
END;
$function$
$mig_zoho_protect_candidate_owner$;
END
$rw_zoho_protect_candidate_owner$;
DO $drop_shadows$
BEGIN
  -- Fresh chains: later migrations create functions referencing these tables.
  -- Defer drops until the Zoho fingerprint exists (final corrective migration re-runs drops).
  IF to_regprocedure('public.zoho_candidate_projection_fingerprint(uuid,uuid,uuid[],uuid[])') IS NULL THEN
    RETURN;
  END IF;
  IF to_regclass('public.subscription_cache') IS NOT NULL THEN
    DROP TABLE public.subscription_cache;
  END IF;
  IF to_regclass('public.plans_cache') IS NOT NULL THEN
    DROP TABLE public.plans_cache;
  END IF;
  IF to_regclass('public.users_shadow') IS NOT NULL THEN
    DROP TABLE public.users_shadow;
  END IF;
  IF to_regclass('public.feature_keys_cache') IS NOT NULL THEN
    DROP TABLE public.feature_keys_cache;
  END IF;
END
$drop_shadows$;

COMMIT;
