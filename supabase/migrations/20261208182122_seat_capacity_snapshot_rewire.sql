-- WS3 slice 21: rewire seat-capacity enforcement from subscription_cache to
-- subscription_capacity_snapshots. Contracted capacity (seat_count/status/dates)
-- is now read from the narrow SSO-refreshed snapshot; trigger/RPC logic otherwise
-- unchanged. Guarded per function; fresh-DB no-op where functions do not exist yet.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $move_trigger$
BEGIN
  IF to_regclass('public.subscription_capacity_snapshots') IS NOT NULL THEN
    IF to_regclass('public.subscription_cache') IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'validate_cached_seat_capacity'
                 AND tgrelid = 'public.subscription_cache'::regclass) THEN
        DROP TRIGGER validate_cached_seat_capacity ON public.subscription_cache;
      END IF;
    END IF;
    DROP TRIGGER IF EXISTS validate_cached_seat_capacity ON public.subscription_capacity_snapshots;
    -- Fresh chains: the guard function is created by later migrations; the final
    -- corrective migration re-applies this trigger move when it exists.
    IF to_regprocedure('public.validate_cached_seat_capacity()') IS NOT NULL THEN
      CREATE TRIGGER validate_cached_seat_capacity BEFORE UPDATE OF seat_count ON public.subscription_capacity_snapshots
        FOR EACH ROW EXECUTE FUNCTION public.validate_cached_seat_capacity();
    END IF;
  END IF;
END
$move_trigger$;
DO $rw_validate_pool_allocation$
BEGIN
  IF to_regprocedure('public.validate_pool_allocation()') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_validate_pool_allocation$
CREATE OR REPLACE FUNCTION public.validate_pool_allocation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE capacity integer; tenant uuid; allocated bigint;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.organization_subscription_id<>OLD.organization_subscription_id OR NEW.organization_id<>OLD.organization_id) THEN
   RAISE EXCEPTION 'A license pool cannot change subscription or organization' USING ERRCODE='23514';
 END IF;
 -- Serialize competing pool creations on their parent before reading the sum.
 SELECT seat_count,organization_id INTO capacity,tenant FROM public.subscription_capacity_snapshots WHERE subscription_id=NEW.organization_subscription_id FOR UPDATE;
 IF NOT FOUND OR capacity IS NULL OR tenant IS DISTINCT FROM NEW.organization_id THEN
   RAISE EXCEPTION 'Pool subscription does not belong to organization' USING ERRCODE='23514';
 END IF;
 SELECT COALESCE(sum(allocated_seats),0) INTO allocated FROM public.license_pools
 WHERE organization_subscription_id=NEW.organization_subscription_id AND id IS DISTINCT FROM NEW.id;
 IF NEW.allocated_seats<1 OR allocated+NEW.allocated_seats>capacity THEN
   RAISE EXCEPTION 'Pool allocation exceeds contracted seats' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $function$

$mig_validate_pool_allocation$;
END
$rw_validate_pool_allocation$;
DO $rw_validate_seat_availability$
BEGIN
  IF to_regprocedure('public.validate_seat_availability()') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_validate_seat_availability$
CREATE OR REPLACE FUNCTION public.validate_seat_availability()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE pool public.license_pools%ROWTYPE; contract public.subscription_capacity_snapshots%ROWTYPE;
BEGIN
 IF NEW.status<>'active' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.status='active' THEN
   IF NEW.license_pool_id<>OLD.license_pool_id OR NEW.organization_subscription_id<>OLD.organization_subscription_id OR NEW.user_id<>OLD.user_id THEN
     RAISE EXCEPTION 'Transfer licenses through the transactional transfer operation' USING ERRCODE='23514';
   END IF;
   RETURN NEW;
 END IF;
 SELECT * INTO contract FROM public.subscription_capacity_snapshots WHERE subscription_id=NEW.organization_subscription_id FOR UPDATE;
 SELECT * INTO pool FROM public.license_pools WHERE id=NEW.license_pool_id FOR UPDATE;
 IF pool.id IS NULL OR contract.subscription_id IS NULL OR pool.organization_subscription_id<>contract.subscription_id
   OR pool.organization_id IS DISTINCT FROM contract.organization_id OR pool.is_active IS DISTINCT FROM true
   OR contract.status<>'active' OR contract.subscription_start_date>now()
   OR NOT COALESCE(contract.subscription_end_date>now() OR (contract.subscription_end_date IS NULL AND contract.billing_cycle='lifetime'),false) THEN
   RAISE EXCEPTION 'An active pool and current subscription are required' USING ERRCODE='23514';
 END IF;
 IF EXISTS (SELECT 1 FROM public.organization_members WHERE user_id=NEW.user_id AND organization_id=pool.organization_id AND status<>'active') THEN
   RAISE EXCEPTION 'Recipient membership is inactive' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM public.organization_members WHERE user_id=NEW.user_id AND organization_id=pool.organization_id AND status='active')
   AND NOT EXISTS (SELECT 1 FROM public.learners WHERE user_id=NEW.user_id AND COALESCE(is_deleted,false)=false AND (school_id=pool.organization_id OR college_id=pool.organization_id))
   AND NOT EXISTS (SELECT 1 FROM public.school_educators WHERE user_id=NEW.user_id AND school_id=pool.organization_id)
   AND NOT EXISTS (SELECT 1 FROM public.college_lecturers WHERE user_id=NEW.user_id AND "collegeId"=pool.organization_id) THEN
   RAISE EXCEPTION 'Recipient must belong to the organization' USING ERRCODE='23514';
 END IF;
 IF (SELECT count(*) FROM public.license_assignments WHERE license_pool_id=pool.id AND status='active')>=pool.allocated_seats THEN
   RAISE EXCEPTION 'No available seats in license pool' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $function$

$mig_validate_seat_availability$;
END
$rw_validate_seat_availability$;
DO $rw_sync_pool_assigned_seats$
BEGIN
  IF to_regprocedure('public.sync_pool_assigned_seats()') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_sync_pool_assigned_seats$
CREATE OR REPLACE FUNCTION public.sync_pool_assigned_seats()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE pool_id uuid; subscription_id uuid;
BEGIN
 IF TG_OP='DELETE' THEN pool_id:=OLD.license_pool_id;subscription_id:=OLD.organization_subscription_id;
 ELSE pool_id:=NEW.license_pool_id;subscription_id:=NEW.organization_subscription_id; END IF;
 PERFORM 1 FROM public.subscription_capacity_snapshots WHERE subscription_id=subscription_id FOR UPDATE;
 UPDATE public.license_pools SET assigned_seats=(SELECT count(*) FROM public.license_assignments WHERE license_pool_id=pool_id AND status='active'),updated_at=now() WHERE id=pool_id;
 UPDATE public.subscription_capacity_snapshots SET assigned_seats=(SELECT count(*) FROM public.license_assignments WHERE organization_subscription_id=subscription_id AND status='active'),synced_at=now() WHERE subscription_id=subscription_id;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $function$

$mig_sync_pool_assigned_seats$;
END
$rw_sync_pool_assigned_seats$;
DO $rw_enforce_subscription_learner_capacity$
BEGIN
  IF to_regprocedure('public.enforce_subscription_learner_capacity()') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_enforce_subscription_learner_capacity$
CREATE OR REPLACE FUNCTION public.enforce_subscription_learner_capacity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE authority jsonb; contract public.subscription_capacity_snapshots%ROWTYPE; projection jsonb; grant_value jsonb;
  capacity bigint; used bigint; deadline bigint; replaced_assignment uuid;
BEGIN
  IF NEW.member_type<>'learner' OR NEW.status<>'active' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.member_type='learner' AND OLD.status='active' AND OLD.user_id=NEW.user_id
    AND OLD.organization_subscription_id=NEW.organization_subscription_id AND OLD.license_pool_id=NEW.license_pool_id THEN RETURN NEW; END IF;
  authority:=NULLIF(current_setting('subscription.learner_authority',true),'')::jsonb;
  IF authority IS NULL OR jsonb_typeof(authority) IS DISTINCT FROM 'object'
    OR (SELECT count(*) FROM jsonb_object_keys(authority))<>12
    OR authority->>'actionKey' IS DISTINCT FROM 'organization.learner.assign'
    OR authority->>'mode' IS DISTINCT FROM 'write'
    OR authority->'schemaVersion' IS DISTINCT FROM '1'::jsonb
    OR authority#>>'{subject,kind}' IS DISTINCT FROM 'organization'
    OR (authority->>'actorId')::uuid IS DISTINCT FROM NEW.assigned_by
    OR (authority->>'subscriptionId')::uuid IS DISTINCT FROM NEW.organization_subscription_id
    OR (authority->>'version')::bigint IS NULL OR (authority->>'version')::bigint<1
    OR authority#>>'{quota,period}' IS DISTINCT FROM 'concurrent'
    OR authority#>>'{quota,countingEvent}' IS DISTINCT FROM 'learner_assignment' THEN
    RAISE EXCEPTION 'Signed included learner capacity required' USING ERRCODE='42501';
  END IF;
  deadline:=(authority->>'validUntil')::bigint;
  IF deadline IS NULL OR floor(extract(epoch FROM clock_timestamp())*1000)>=deadline THEN
    RAISE EXCEPTION 'Learner assignment authority expired' USING ERRCODE='42501';
  END IF;
  SELECT * INTO contract FROM public.subscription_capacity_snapshots WHERE subscription_id=NEW.organization_subscription_id FOR UPDATE;
  IF NOT FOUND OR contract.organization_id IS DISTINCT FROM (authority#>>'{subject,id}')::uuid THEN
    RAISE EXCEPTION 'Learner assignment organization differs' USING ERRCODE='42501';
  END IF;
  SELECT subscription_plan_projections.projection INTO projection FROM public.subscription_plan_projections
    WHERE revision_id=(authority->>'revisionId')::uuid AND product_id=(authority->>'productId')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Learner capacity revision unavailable' USING ERRCODE='42501'; END IF;
  SELECT value INTO STRICT grant_value FROM jsonb_array_elements(projection#>'{bundle,draft,features}')
    WHERE value->>'key'=authority->>'featureKey' AND value->'enabled'='true'::jsonb AND value->>'type'='numeric_limit';
  IF grant_value#>>'{limit,kind}' IS NULL OR grant_value#>>'{limit,kind}' NOT IN ('finite','unlimited')
    OR authority#>'{quota,limit}' IS DISTINCT FROM (CASE WHEN grant_value#>>'{limit,kind}'='finite' THEN grant_value#>'{limit,value}' ELSE 'null'::jsonb END) THEN
    RAISE EXCEPTION 'Learner capacity differs from retained grant' USING ERRCODE='42501';
  END IF;
  capacity:=(authority#>>'{quota,limit}')::bigint;
  IF TG_OP='UPDATE' THEN replaced_assignment:=OLD.id; END IF;
  -- Measure the post-change learner set. Other active assignments belonging to
  -- the old user remain counted; only this particular assignment is replaced.
  SELECT count(DISTINCT user_id) INTO used FROM public.license_assignments
    WHERE organization_subscription_id=NEW.organization_subscription_id AND member_type='learner' AND status='active'
      AND id IS DISTINCT FROM replaced_assignment;
  IF NOT EXISTS(SELECT 1 FROM public.license_assignments WHERE organization_subscription_id=NEW.organization_subscription_id
    AND member_type='learner' AND user_id=NEW.user_id AND status='active'
    AND id IS DISTINCT FROM replaced_assignment) THEN used:=used+1; END IF;
  IF capacity IS NOT NULL AND used>capacity THEN
    RAISE EXCEPTION 'Included learner capacity exhausted' USING ERRCODE='54000';
  END IF;
  RETURN NEW;
END; $function$

$mig_enforce_subscription_learner_capacity$;
END
$rw_enforce_subscription_learner_capacity$;
DO $rw_validate_cached_seat_capacity$
BEGIN
  IF to_regprocedure('public.validate_cached_seat_capacity()') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_validate_cached_seat_capacity$
CREATE OR REPLACE FUNCTION public.validate_cached_seat_capacity()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF COALESCE(NEW.seat_count,0)<COALESCE((SELECT sum(allocated_seats) FROM public.license_pools WHERE organization_subscription_id=NEW.subscription_id),0)
 OR COALESCE(NEW.seat_count,0)<(SELECT count(*) FROM public.license_assignments WHERE organization_subscription_id=NEW.subscription_id AND status='active') THEN
   RAISE EXCEPTION 'Contracted seats cannot be less than allocated or assigned seats' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $function$

$mig_validate_cached_seat_capacity$;
END
$rw_validate_cached_seat_capacity$;
DO $rw_accept_organization_learner_invitation$
BEGIN
  IF to_regprocedure('public.accept_organization_learner_invitation(uuid,uuid,text)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_accept_organization_learner_invitation$
CREATE OR REPLACE FUNCTION public.accept_organization_learner_invitation(p_invitation uuid, p_actor uuid, p_email text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE invitation public.organization_invitations%ROWTYPE; pool public.license_pools%ROWTYPE;
BEGIN
 SELECT * INTO invitation FROM public.organization_invitations WHERE id=p_invitation FOR UPDATE;
 IF invitation.id IS NULL OR invitation.status<>'pending' OR invitation.expires_at<=now() THEN
  RAISE EXCEPTION 'Invitation is not pending or has expired' USING ERRCODE='23514'; END IF;
 IF lower(invitation.invitee_email) IS DISTINCT FROM lower(p_email) THEN RAISE EXCEPTION 'Invitation belongs to a different user' USING ERRCODE='42501'; END IF;
 IF invitation.invitee_role NOT IN ('learner','school_learner','college_learner','university_learner') THEN RAISE EXCEPTION 'Only learner invitations are supported' USING ERRCODE='22023'; END IF;
 SELECT * INTO pool FROM public.license_pools WHERE id=invitation.license_pool_id;
 IF pool.id IS NULL OR pool.organization_id<>invitation.organization_id OR pool.member_type<>'learner' THEN
  RAISE EXCEPTION 'Invitation pool does not match organization' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM public.subscription_capacity_snapshots WHERE subscription_id=pool.organization_subscription_id FOR UPDATE;
 PERFORM 1 FROM public.license_pools WHERE id=pool.id FOR UPDATE;
 INSERT INTO public.organization_members(user_id,organization_id,role,status) VALUES(p_actor,invitation.organization_id,'member','active')
 ON CONFLICT(user_id,organization_id) DO UPDATE SET status='active';
 IF invitation.organization_type='school' THEN
  UPDATE public.learners SET school_id=invitation.organization_id WHERE user_id=p_actor;
 ELSIF invitation.organization_type IN ('college','university') THEN
  UPDATE public.learners SET college_id=invitation.organization_id WHERE user_id=p_actor;
 ELSE RAISE EXCEPTION 'Unsupported organization type' USING ERRCODE='22023'; END IF;
 UPDATE public.users SET "organizationId"=invitation.organization_id WHERE id=p_actor;
 IF NOT EXISTS (SELECT 1 FROM public.license_assignments WHERE user_id=p_actor AND organization_subscription_id=pool.organization_subscription_id AND status='active') THEN
  INSERT INTO public.license_assignments(license_pool_id,organization_subscription_id,user_id,member_type,status,assigned_by)
  VALUES(pool.id,pool.organization_subscription_id,p_actor,'learner','active',invitation.invited_by);
 END IF;
 UPDATE public.organization_invitations SET status='accepted',accepted_at=now(),accepted_by_user_id=p_actor,updated_at=now() WHERE id=invitation.id RETURNING * INTO invitation;
 RETURN to_jsonb(invitation);
END $function$

$mig_accept_organization_learner_invitation$;
END
$rw_accept_organization_learner_invitation$;
DO $rw_auto_assign_license_to_member$
BEGIN
  IF to_regprocedure('public.auto_assign_license_to_member()') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_auto_assign_license_to_member$
CREATE OR REPLACE FUNCTION public.auto_assign_license_to_member()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE org uuid; kind text; target uuid; pool public.license_pools%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='learners' THEN org:=COALESCE(NEW.school_id,NEW.college_id);kind:='learner';target:=NEW.user_id;
 ELSIF TG_TABLE_NAME='school_educators' THEN org:=NEW.school_id;kind:='educator';target:=NEW.user_id;
 ELSIF TG_TABLE_NAME='college_lecturers' THEN org:=NEW."collegeId";kind:='educator';target:=NEW.user_id;
 END IF;
 IF org IS NULL OR target IS NULL THEN RETURN NEW; END IF;
 PERFORM 1 FROM public.subscription_capacity_snapshots WHERE organization_id=org ORDER BY subscription_id FOR UPDATE;
 IF EXISTS (SELECT 1 FROM public.license_assignments a JOIN public.license_pools p ON p.id=a.license_pool_id WHERE a.user_id=target AND a.status='active' AND p.organization_id=org) THEN RETURN NEW; END IF;
 SELECT p.* INTO pool FROM public.license_pools p JOIN public.subscription_capacity_snapshots s ON s.subscription_id=p.organization_subscription_id
 WHERE p.organization_id=org AND p.member_type=kind AND p.auto_assign_new_members AND p.is_active
 AND s.status='active' AND (s.subscription_start_date IS NULL OR s.subscription_start_date<=now())
 AND (s.subscription_end_date>now() OR (s.subscription_end_date IS NULL AND s.billing_cycle='lifetime'))
 AND (SELECT count(*) FROM public.license_assignments a WHERE a.license_pool_id=p.id AND a.status='active')<p.allocated_seats
 ORDER BY p.created_at,p.id LIMIT 1 FOR UPDATE OF p;
 IF pool.id IS NOT NULL THEN
  INSERT INTO public.license_assignments(license_pool_id,organization_subscription_id,user_id,member_type,status,assigned_by)
  VALUES(pool.id,pool.organization_subscription_id,target,kind,'active',COALESCE(pool.created_by,target));
 END IF;
 RETURN NEW;
END $function$

$mig_auto_assign_license_to_member$;
END
$rw_auto_assign_license_to_member$;
DO $rw_manage_organization_license$
BEGIN
  IF to_regprocedure('public.manage_organization_license(text,uuid,uuid,uuid,uuid,uuid,uuid,text)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_manage_organization_license$
CREATE OR REPLACE FUNCTION public.manage_organization_license(p_operation text, p_actor uuid, p_pool uuid DEFAULT NULL::uuid, p_target uuid DEFAULT NULL::uuid, p_assignment uuid DEFAULT NULL::uuid, p_source_user uuid DEFAULT NULL::uuid, p_subscription uuid DEFAULT NULL::uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE source public.license_assignments%ROWTYPE; pool public.license_pools%ROWTYPE; result public.license_assignments%ROWTYPE; sub_id uuid; pool_id uuid;
BEGIN
 IF p_operation NOT IN ('assign','revoke','transfer') THEN RAISE EXCEPTION 'Unknown license operation' USING ERRCODE='22023'; END IF;
 IF p_operation='assign' THEN
   SELECT organization_subscription_id,id INTO sub_id,pool_id FROM public.license_pools WHERE id=p_pool;
 ELSE
   SELECT * INTO source FROM public.license_assignments WHERE
    (p_operation='revoke' AND id=p_assignment) OR
    (p_operation='transfer' AND user_id=p_source_user AND organization_subscription_id=p_subscription AND status='active');
   sub_id:=source.organization_subscription_id; pool_id:=source.license_pool_id;
 END IF;
 IF sub_id IS NULL THEN RAISE EXCEPTION 'License or pool not found' USING ERRCODE='P0002'; END IF;
 -- All seat operations take parent, pool, assignment locks in that order.
 PERFORM 1 FROM public.subscription_capacity_snapshots WHERE subscription_id=sub_id FOR UPDATE;
 SELECT * INTO pool FROM public.license_pools WHERE id=pool_id FOR UPDATE;
 PERFORM public.assert_seat_admin(p_actor,pool.organization_id);
 IF p_operation<>'assign' THEN
   SELECT * INTO source FROM public.license_assignments WHERE id=source.id FOR UPDATE;
   IF p_operation='transfer' AND source.status<>'active' THEN RAISE EXCEPTION 'Source license is no longer active' USING ERRCODE='23514'; END IF;
 END IF;
 IF p_operation IN ('revoke','transfer') THEN
   UPDATE public.license_assignments SET status='revoked',revoked_at=now(),revoked_by=p_actor,
    revocation_reason=COALESCE(p_reason,'License revoked'),updated_at=now() WHERE id=source.id;
 END IF;
 IF p_operation IN ('assign','transfer') THEN
   IF p_target IS NULL OR (p_operation='transfer' AND p_target=p_source_user) THEN RAISE EXCEPTION 'A different target user is required' USING ERRCODE='22023'; END IF;
   INSERT INTO public.license_assignments(license_pool_id,organization_subscription_id,user_id,member_type,status,assigned_by,transferred_from,expires_at)
   VALUES(pool.id,pool.organization_subscription_id,p_target,pool.member_type,'active',p_actor,
    CASE WHEN p_operation='transfer' THEN source.id ELSE NULL END,
    CASE WHEN p_operation='transfer' THEN source.expires_at ELSE NULL END) RETURNING * INTO result;
   IF p_operation='transfer' THEN UPDATE public.license_assignments SET transferred_to=result.id WHERE id=source.id; END IF;
   RETURN to_jsonb(result);
 END IF;
 RETURN jsonb_build_object('success',true);
END $function$

$mig_manage_organization_license$;
END
$rw_manage_organization_license$;
DO $rw_remove_organization_seat_member$
BEGIN
  IF to_regprocedure('public.remove_organization_seat_member(uuid,uuid,uuid,text,text)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_remove_organization_seat_member$
CREATE OR REPLACE FUNCTION public.remove_organization_seat_member(p_actor uuid, p_organization uuid, p_member uuid, p_member_type text, p_organization_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE target uuid;
BEGIN
 PERFORM public.assert_seat_admin(p_actor,p_organization);
 -- Match the seat lock order before revoking rows/counters.
 PERFORM 1 FROM public.subscription_capacity_snapshots WHERE organization_id=p_organization ORDER BY subscription_id FOR UPDATE;
 PERFORM 1 FROM public.license_pools WHERE organization_id=p_organization ORDER BY id FOR UPDATE;
 IF p_member_type='learner' AND p_organization_type='school' THEN
  UPDATE public.learners SET school_id=NULL WHERE id=p_member AND school_id=p_organization RETURNING user_id INTO target;
 ELSIF p_member_type='learner' AND p_organization_type IN ('college','university') THEN
  UPDATE public.learners SET college_id=NULL WHERE id=p_member AND college_id=p_organization RETURNING user_id INTO target;
 ELSIF p_member_type='educator' AND p_organization_type='school' THEN
  UPDATE public.school_educators SET school_id=NULL WHERE id=p_member AND school_id=p_organization RETURNING user_id INTO target;
 ELSIF p_member_type='educator' AND p_organization_type='college' THEN
  UPDATE public.college_lecturers SET "collegeId"=NULL WHERE id=p_member AND "collegeId"=p_organization RETURNING user_id INTO target;
 ELSE RAISE EXCEPTION 'Unsupported member type' USING ERRCODE='22023'; END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Member not found in organization' USING ERRCODE='P0002'; END IF;
 IF target IS NOT NULL THEN
  UPDATE public.license_assignments SET status='revoked',revoked_at=now(),revoked_by=p_actor,
   revocation_reason='Member removed from organization',updated_at=now()
   WHERE user_id=target AND status='active' AND license_pool_id IN (SELECT id FROM public.license_pools WHERE organization_id=p_organization);
  -- Profile-first members may not have a synced membership yet. Record the
  -- removal explicitly so stale organization claims cannot restore app scope.
  INSERT INTO public.organization_members(user_id,organization_id,role,status)
   VALUES(target,p_organization,'member','inactive')
   ON CONFLICT(user_id,organization_id) DO UPDATE SET status='inactive';
  UPDATE public.users SET "organizationId"=NULL WHERE id=target AND "organizationId"=p_organization;
 END IF;
 RETURN jsonb_build_object('success',true,'message','Member removed from organization');
END $function$

$mig_remove_organization_seat_member$;
END
$rw_remove_organization_seat_member$;
DO $rw_fulfil_addon_purchase$
BEGIN
  IF to_regprocedure('public.fulfil_addon_purchase(jsonb)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_fulfil_addon_purchase$
CREATE OR REPLACE FUNCTION public.fulfil_addon_purchase(p_purchase jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  purchase_id uuid:=(p_purchase->>'id')::uuid; user_id_value uuid:=(p_purchase->>'user_id')::uuid;
  tenant_id_value uuid:=coalesce((p_purchase->>'organization_id')::uuid,user_id_value);
  payment_id text:=p_purchase->>'razorpay_payment_id'; feature_key_value text:=p_purchase->>'feature_key';
  offer jsonb:=p_purchase->'offer'; kind text:=offer->>'fulfilment_kind'; target_key text:=offer->>'target_feature_key';
  quantity_value integer:=(offer->>'quantity')::integer; days_value integer:=(offer->>'duration_days')::integer;
  feature_id_value uuid; base_value numeric; override_value numeric; existing public.user_entitlements; result public.user_entitlements;
  until_value timestamptz; opportunity_id_value bigint:=(p_purchase->>'opportunity_id')::bigint;
BEGIN
  IF purchase_id IS NULL OR user_id_value IS NULL OR payment_id IS NULL OR feature_key_value IS NULL OR quantity_value IS NULL OR quantity_value<=0 OR target_key IS NULL THEN RAISE EXCEPTION 'Invalid recorded purchase'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('addon-payment:'||payment_id,0));
  SELECT * INTO existing FROM public.user_entitlements WHERE razorpay_payment_id=payment_id OR razorpay_subscription_id=(p_purchase->>'razorpay_order_id')||'_'||feature_key_value FOR UPDATE;
  IF FOUND THEN
    IF existing.user_id<>user_id_value OR existing.feature_key<>feature_key_value THEN RAISE EXCEPTION 'Payment entitlement ownership mismatch'; END IF;
    IF existing.addon_purchase_id IS NOT NULL THEN
      IF existing.addon_purchase_id<>purchase_id THEN RAISE EXCEPTION 'Payment purchase mismatch'; END IF;
      RETURN jsonb_build_object('entitlement',to_jsonb(existing),'already_fulfilled',true);
    END IF;
  END IF;
  IF (offer->>'requires_organization')::boolean THEN
    IF p_purchase->>'organization_id' IS NULL OR NOT EXISTS(SELECT 1 FROM public.organization_members m WHERE m.organization_id=tenant_id_value AND m.user_id=user_id_value AND m.status='active') THEN RAISE EXCEPTION 'Purchaser is not an active organization member'; END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('addon-target:'||tenant_id_value::text||':'||target_key,0));
  CASE kind
    WHEN 'access' THEN NULL;
    WHEN 'credits' THEN
      IF NOT EXISTS(SELECT 1 FROM public.features WHERE feature_key=target_key AND feature_type='metered') THEN RAISE EXCEPTION 'Credit pool is not configured'; END IF;
      INSERT INTO public.credit_ledger(tenant_id,feature_key,transaction_type,amount,reference_id,notes) VALUES(tenant_id_value,target_key,'topup_purchase',quantity_value,payment_id,feature_key_value) ON CONFLICT DO NOTHING;
    WHEN 'numeric_limit' THEN
      IF existing.id IS NOT NULL AND existing.addon_purchase_id IS NULL THEN RAISE EXCEPTION 'LEGACY_NUMERIC_RECONCILIATION_REQUIRED'; END IF;
      SELECT id INTO STRICT feature_id_value FROM public.features WHERE feature_key=target_key AND feature_type='numeric_limit';
      SELECT value_numeric INTO override_value FROM public.tenant_entitlement_overrides WHERE tenant_id=tenant_id_value AND feature_id=feature_id_value AND is_enabled AND (expires_at IS NULL OR expires_at>now()) FOR UPDATE;
      SELECT pe.value_numeric INTO base_value FROM public.subscription_capacity_snapshots sc JOIN public.plan_entitlements pe ON pe.plan_id=sc.plan_id WHERE sc.status='active' AND (sc.organization_id=tenant_id_value OR sc.user_id=tenant_id_value) AND pe.feature_id=feature_id_value AND pe.is_enabled ORDER BY sc.synced_at DESC LIMIT 1;
      IF coalesce(override_value,base_value) IS NULL THEN RAISE EXCEPTION 'Base numeric entitlement is not configured'; END IF;
      -- Numeric add-ons are read from their individual, expiring purchase rows.
      -- Do not merge independently expiring seats into a single manual override.
    WHEN 'opportunity_visibility' THEN
      IF days_value IS NULL OR days_value<=0 OR opportunity_id_value IS NULL THEN RAISE EXCEPTION 'Opportunity and duration are required'; END IF;
      UPDATE public.opportunities SET featured_until=greatest(coalesce(featured_until,now()),now())+make_interval(days=>days_value),updated_at=now() WHERE id=opportunity_id_value AND organization_id=tenant_id_value AND status<>'closed';
      IF NOT FOUND THEN RAISE EXCEPTION 'Opportunity is not eligible in this organization'; END IF;
    WHEN 'tenant_visibility' THEN
      IF days_value IS NULL OR days_value<=0 THEN RAISE EXCEPTION 'Visibility duration is required'; END IF;
      SELECT id INTO STRICT feature_id_value FROM public.features WHERE feature_key=target_key;
      SELECT expires_at INTO until_value FROM public.tenant_entitlement_overrides WHERE tenant_id=tenant_id_value AND feature_id=feature_id_value FOR UPDATE;
      until_value:=greatest(coalesce(until_value,now()),now())+make_interval(days=>days_value);
      INSERT INTO public.tenant_entitlement_overrides(tenant_id,feature_id,is_enabled,value_numeric,expires_at,notes) VALUES(tenant_id_value,feature_id_value,true,quantity_value,until_value,feature_key_value)
      ON CONFLICT(tenant_id,feature_id) DO UPDATE SET is_enabled=true,value_numeric=EXCLUDED.value_numeric,expires_at=EXCLUDED.expires_at,updated_at=now();
    ELSE RAISE EXCEPTION 'Unsupported fulfilment kind';
  END CASE;
  INSERT INTO public.user_entitlements(user_id,feature_key,status,billing_period,price_at_purchase,razorpay_subscription_id,start_date,end_date,auto_renew,addon_purchase_id,razorpay_payment_id,grant_tenant_id,target_feature_key,fulfilment_kind,grant_quantity)
  VALUES(user_id_value,feature_key_value,'active',p_purchase->>'billing_period',(p_purchase->>'price_at_purchase')::numeric,(p_purchase->>'razorpay_order_id')||'_'||feature_key_value,(p_purchase->>'start_date')::timestamptz,(p_purchase->>'end_date')::timestamptz,false,purchase_id,payment_id,tenant_id_value,target_key,kind,quantity_value)
  ON CONFLICT(razorpay_subscription_id) DO UPDATE SET addon_purchase_id=EXCLUDED.addon_purchase_id,razorpay_payment_id=EXCLUDED.razorpay_payment_id,grant_tenant_id=EXCLUDED.grant_tenant_id,target_feature_key=EXCLUDED.target_feature_key,fulfilment_kind=EXCLUDED.fulfilment_kind,grant_quantity=EXCLUDED.grant_quantity,start_date=EXCLUDED.start_date,end_date=EXCLUDED.end_date,status=EXCLUDED.status,updated_at=now() RETURNING * INTO result;
  RETURN jsonb_build_object('entitlement',to_jsonb(result),'already_fulfilled',false);
END; $function$

$mig_fulfil_addon_purchase$;
END
$rw_fulfil_addon_purchase$;
DO $rw_zoho_job_publishing_preflight$
BEGIN
  IF to_regprocedure('public.zoho_job_publishing_preflight(uuid)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_zoho_job_publishing_preflight$
CREATE OR REPLACE FUNCTION public.zoho_job_publishing_preflight(p_connection uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE publisher uuid; feature uuid; plan uuid; numeric_limit numeric; enabled_value boolean:=false;
 addon numeric:=0; active_count bigint; pending_count bigint; targets jsonb; remaining numeric;
BEGIN
 SELECT publisher_organization_id INTO STRICT publisher FROM public.zoho_connections WHERE id=p_connection;
 SELECT count(*) INTO active_count FROM public.opportunities WHERE organization_id=publisher AND (is_active OR status='open');
 SELECT count(DISTINCT op.record_id) INTO pending_count FROM public.zoho_approved_operations op
 JOIN public.zoho_staged_records r ON r.id=op.record_id JOIN public.zoho_connections c ON c.id=r.connection_id
 JOIN public.zoho_job_publisher_policies p ON p.connection_id=c.id
 WHERE c.publisher_organization_id=publisher AND op.action='apply_job'
 AND op.config_revision=c.config_revision AND op.record_revision=r.revision AND p.enabled AND p.no_email_reviewed AND p.config_revision=c.config_revision
 AND NOT EXISTS(SELECT 1 FROM public.zoho_job_receipts receipt WHERE receipt.operation_id=op.id)
 AND op.state IN ('queued','processing','reconciliation_required') AND op.expires_at>clock_timestamp()
 AND p.status_map->>(op.approved_data->>'source_status')='open'
 AND NOT EXISTS(SELECT 1 FROM public.opportunities o WHERE o.id=op.expected_target_id AND o.organization_id=publisher AND o.is_active AND o.status='open');
 SELECT coalesce(jsonb_agg(o.id),'[]'::jsonb) INTO targets
 FROM public.zoho_staged_records r JOIN public.zoho_job_links l ON l.record_id=r.id
 JOIN public.opportunities o ON o.id=l.target_id AND o.organization_id=publisher
 WHERE r.connection_id=p_connection AND r.module='Job_Openings' AND r.decision='pending_approval'
 AND o.is_active AND o.status='open';
 SELECT id INTO feature FROM public.features WHERE feature_key='active_job_posts';
 IF feature IS NOT NULL THEN
  SELECT value_numeric,coalesce(is_enabled,false) INTO numeric_limit,enabled_value FROM public.tenant_entitlement_overrides
   WHERE tenant_id=publisher AND feature_id=feature AND (expires_at IS NULL OR expires_at>clock_timestamp()) ORDER BY updated_at DESC LIMIT 1;
  IF NOT FOUND THEN
   SELECT s.plan_id INTO plan FROM public.subscription_capacity_snapshots s
    WHERE (s.organization_id=publisher OR s.user_id=publisher) AND s.status='active' ORDER BY s.synced_at DESC LIMIT 1;
   SELECT value_numeric,coalesce(is_enabled,false) INTO numeric_limit,enabled_value FROM public.plan_entitlements
    WHERE plan_id=plan AND feature_id=feature
    ORDER BY (plan_id=plan) DESC LIMIT 1;
  END IF;
 END IF;
 IF coalesce(enabled_value,false) THEN
  SELECT coalesce(sum(quantity),0) INTO addon FROM public.get_addon_numeric_grants(publisher) WHERE feature_key='active_job_posts';
  remaining:=CASE WHEN numeric_limit IS NULL THEN NULL WHEN numeric_limit<0 THEN 0 ELSE greatest(0,numeric_limit+addon-active_count-pending_count) END;
 ELSE remaining:=0;
 END IF;
 RETURN jsonb_build_object('entitlementReady',coalesce(enabled_value,false),'remainingSlots',remaining,
  'activeJobs',active_count,'pendingOpenJobs',pending_count,'activeTargetIds',targets,'reasonCode',CASE WHEN NOT coalesce(enabled_value,false) THEN 'PUBLISHING_ENTITLEMENT_UNAVAILABLE'
   WHEN remaining=0 THEN 'PUBLISHING_CAPACITY_EXHAUSTED' ELSE NULL END);
END $function$

$mig_zoho_job_publishing_preflight$;
END
$rw_zoho_job_publishing_preflight$;
COMMIT;
