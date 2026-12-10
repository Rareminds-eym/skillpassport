-- Fresh-chain final state (owner-approved hand-named corrective migration, 2026-12-09).
-- users.role references removed 2026-12-10: the L8 drop (20261209114323) sorts
-- before this file, so zoho blocks must not read/write the dropped column
-- (fingerprint excludes role; mirror_role is plain text; guard uses the shadow).
-- Wave migrations dated 20261208 sort before the repo's 2027-dated migrations, so on a
-- fresh database their guarded rewrites/backfills/drops were deferred. This migration
-- re-applies every wave's structural blocks in original order at the end of the chain,
-- bringing fresh databases to the same final state as upgraded databases. All blocks are
-- idempotent (CREATE OR REPLACE / IF NOT EXISTS / ON CONFLICT DO NOTHING / guarded DROPs).
-- Note: data-seeding waves (feature switchover, curriculum grant projections) depend on
-- seed data that does not exist during migrations on fresh setups; they apply cleanly as
-- no-ops there and remain fully effective on upgraded databases.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- ===== re-applied from 20261208104757_subscription_dead_objects_cleanup.sql =====
DROP FUNCTION IF EXISTS public.mark_promo_rejection_notified(uuid);
DROP FUNCTION IF EXISTS public.unlock_subscription_candidate_contact(uuid, uuid, uuid, jsonb);
ALTER TABLE public.event_registrations
  DROP CONSTRAINT IF EXISTS event_registrations_learner_tier_id_fkey;
DROP TABLE IF EXISTS public.subscription_plans_backup;
DROP TABLE IF EXISTS public.addon_discount_codes;
DROP TABLE IF EXISTS public.institution_pricing_tiers;

-- ===== re-applied from 20261208105406_subscription_read_cache_retirement.sql =====
DO $retire$
BEGIN
  IF to_regclass('public.subscription_read_cache') IS NULL
     AND to_regclass('public.subscription_read_cache_generations') IS NULL THEN
    RETURN;
  END IF;

  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.plans_cache';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.subscription_plan_projections';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.features';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.subscription_cache';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.subscription_cache';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.users';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.users';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.organization_members';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.organization_members';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.organizations';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.organizations';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.license_assignments';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.license_assignments';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.learners';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.learners';

  DROP FUNCTION IF EXISTS public.read_subscription_read_cache(uuid, uuid, uuid, text);
  DROP FUNCTION IF EXISTS public.write_subscription_read_cache(uuid, uuid, uuid, text, uuid, jsonb);
  DROP FUNCTION IF EXISTS public.invalidate_subscription_read_cache(uuid, uuid);
  DROP FUNCTION IF EXISTS public.invalidate_subscription_read_cache_on_sync();
  DROP FUNCTION IF EXISTS public.invalidate_subscription_read_cache_for_subject();

  DROP TABLE IF EXISTS public.subscription_read_cache;
  DROP TABLE IF EXISTS public.subscription_read_cache_generations;
END
$retire$;

-- ===== re-applied from 20261208160355_subscription_credit_operations_mirror.sql =====
CREATE TABLE IF NOT EXISTS public.subscription_credit_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('allocation', 'consumption', 'attribution')),
  reference_id text,
  operation_id uuid,
  ledger_id uuid,
  payload jsonb NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $fk$
BEGIN
  IF to_regclass('public.credit_ledger') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'subscription_credit_operations_ledger_id_fkey') THEN
    EXECUTE 'ALTER TABLE public.subscription_credit_operations ADD CONSTRAINT subscription_credit_operations_ledger_id_fkey FOREIGN KEY (ledger_id) REFERENCES public.credit_ledger(id) ON DELETE RESTRICT';
  END IF;
END
$fk$;
CREATE UNIQUE INDEX IF NOT EXISTS subscription_credit_operations_allocation_idx
  ON public.subscription_credit_operations(reference_id) WHERE kind = 'allocation';
CREATE UNIQUE INDEX IF NOT EXISTS subscription_credit_operations_consumption_idx
  ON public.subscription_credit_operations(operation_id) WHERE kind = 'consumption';
CREATE UNIQUE INDEX IF NOT EXISTS subscription_credit_operations_attribution_idx
  ON public.subscription_credit_operations(operation_id, reference_id) WHERE kind = 'attribution';
REVOKE ALL ON public.subscription_credit_operations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.subscription_credit_operations TO service_role;
CREATE OR REPLACE FUNCTION public.mirror_subscription_credit_evidence()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE payload jsonb := to_jsonb(NEW);
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'subscription_credit_allocations' THEN
      INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload)
      VALUES ('allocation', payload->>'reference_id', NULL, (payload->>'ledger_id')::uuid, payload)
      ON CONFLICT DO NOTHING;
    WHEN 'subscription_credit_consumptions' THEN
      INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload)
      VALUES ('consumption', NULL, (payload->>'operation_id')::uuid, (payload->>'ledger_id')::uuid, payload)
      ON CONFLICT DO NOTHING;
    WHEN 'subscription_credit_attribution' THEN
      INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload)
      VALUES ('attribution', payload->>'reference_id', (payload->>'operation_id')::uuid, NULL, payload)
      ON CONFLICT DO NOTHING;
  END CASE;
  RETURN NEW;
END;
$$;
DO $mirror$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['subscription_credit_allocations', 'subscription_credit_consumptions', 'subscription_credit_attribution'] LOOP
    IF to_regclass('public.' || target) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS subscription_credit_operations_mirror ON public.%I', target);
    EXECUTE format('CREATE TRIGGER subscription_credit_operations_mirror AFTER INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.mirror_subscription_credit_evidence()', target);
  END LOOP;

  IF to_regclass('public.subscription_credit_allocations') IS NOT NULL THEN
    INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload, committed_at)
    SELECT 'allocation', reference_id, NULL, ledger_id, to_jsonb(t), clock_timestamp()
      FROM public.subscription_credit_allocations t ON CONFLICT DO NOTHING;
  END IF;
  IF to_regclass('public.subscription_credit_consumptions') IS NOT NULL THEN
    INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload, committed_at)
    SELECT 'consumption', NULL, operation_id, ledger_id, to_jsonb(t), clock_timestamp()
      FROM public.subscription_credit_consumptions t ON CONFLICT DO NOTHING;
  END IF;
  IF to_regclass('public.subscription_credit_attribution') IS NOT NULL THEN
    INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload, committed_at)
    SELECT 'attribution', reference_id, operation_id, NULL, to_jsonb(t), clock_timestamp()
      FROM public.subscription_credit_attribution t ON CONFLICT DO NOTHING;
  END IF;
END
$mirror$;
REVOKE ALL ON FUNCTION public.mirror_subscription_credit_evidence() FROM PUBLIC, anon, authenticated, service_role;

-- ===== re-applied from 20261208161007_subscription_credit_operations_rpc_rewrite.sql =====
DO $rw_allocate_subscription_credits$
BEGIN
  IF to_regprocedure('public.allocate_subscription_credits(jsonb,uuid)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_allocate_subscription_credits$
CREATE OR REPLACE FUNCTION public.allocate_subscription_credits(p_occurrence jsonb, p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  s jsonb; prior jsonb; q integer; starts_ms bigint; ends_ms bigint; expires_ms bigint;
  at_time timestamptz; at_ms bigint; ledger uuid; result jsonb; key text;
BEGIN
  IF jsonb_typeof(p_occurrence) IS DISTINCT FROM 'object' OR p_actor_id IS NULL
    OR NOT p_occurrence ?& ARRAY['schemaVersion','referenceId','subscriptionId','productId','planId','revisionId','policyId','ruleId','featureKey','poolKey','audience','recipient','quantity','startsAt','endsAt','expiresAt','rollover','timePolicies']
    OR (p_occurrence - ARRAY['schemaVersion','referenceId','subscriptionId','productId','planId','revisionId','policyId','ruleId','featureKey','poolKey','audience','recipient','quantity','startsAt','endsAt','expiresAt','rollover','timePolicies']) <> '{}'::jsonb
    OR p_occurrence->'schemaVersion' IS DISTINCT FROM '1'::jsonb
    OR jsonb_typeof(p_occurrence->'referenceId') IS DISTINCT FROM 'string'
    OR (p_occurrence->>'referenceId') !~ '^sc1_[0-9a-f]{64}$'
    OR jsonb_typeof(p_occurrence->'audience') IS DISTINCT FROM 'string'
    OR length(btrim(p_occurrence->>'audience'))=0 OR btrim(p_occurrence->>'audience')<>p_occurrence->>'audience'
    OR p_occurrence->'rollover' IS DISTINCT FROM '{"kind":"none"}'::jsonb
    OR jsonb_typeof(p_occurrence->'timePolicies') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid allocation or unavailable rollover execution';
  END IF;
  FOREACH key IN ARRAY ARRAY['planId','revisionId','policyId','ruleId'] LOOP
    IF jsonb_typeof(p_occurrence->key) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid allocation identity'; END IF;
    PERFORM (p_occurrence->>key)::uuid;
  END LOOP;
  FOREACH key IN ARRAY ARRAY['quantity','startsAt','endsAt','expiresAt'] LOOP
    IF jsonb_typeof(p_occurrence->key) IS DISTINCT FROM 'number' OR (p_occurrence->>key) !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Invalid allocation quantity or instant';
    END IF;
  END LOOP;
  q:=(p_occurrence->>'quantity')::integer; starts_ms:=(p_occurrence->>'startsAt')::bigint;
  ends_ms:=(p_occurrence->>'endsAt')::bigint; expires_ms:=(p_occurrence->>'expiresAt')::bigint;
  IF q<0 OR starts_ms>=ends_ms OR starts_ms>=expires_ms OR greatest(ends_ms,expires_ms)>253370764799999 THEN
    RAISE EXCEPTION 'Invalid allocation interval';
  END IF;
  s:=jsonb_build_object('productId',p_occurrence->'productId','subscriptionId',p_occurrence->'subscriptionId',
    'recipient',p_occurrence->'recipient','featureKey',p_occurrence->'featureKey','poolKey',p_occurrence->'poolKey');
  PERFORM public.validate_subscription_credit_scope(s);
  PERFORM pg_advisory_xact_lock(hashtextextended((s#>>'{recipient,id}')::uuid::text||':'||(s->>'featureKey'),0));
  SELECT payload INTO prior FROM public.subscription_credit_operations WHERE kind='allocation' AND reference_id=p_occurrence->>'referenceId';
  IF FOUND THEN
    IF prior->'occurrence' IS DISTINCT FROM p_occurrence OR prior->'receipt'->>'actorId' IS DISTINCT FROM p_actor_id::text THEN
      RAISE EXCEPTION 'Allocation replay differs';
    END IF;
    RETURN prior->'receipt'; -- replay precedes time checks, including after expiry
  END IF;
  at_time:=clock_timestamp(); at_ms:=floor(extract(epoch FROM at_time)*1000)::bigint;
  IF starts_ms>at_ms OR expires_ms<=at_ms THEN RAISE EXCEPTION 'Allocation is not due or has expired'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.features WHERE feature_key=s->>'featureKey' AND feature_type='metered') THEN
    RAISE EXCEPTION 'Allocation feature is not configured';
  END IF;
  IF q>0 THEN
    INSERT INTO public.credit_ledger(tenant_id,feature_key,transaction_type,amount,reference_id,created_at)
      VALUES((s#>>'{recipient,id}')::uuid,s->>'featureKey','plan_allocation',q,p_occurrence->>'referenceId',at_time) RETURNING id INTO ledger;
  END IF;
  result:=jsonb_build_object('occurrence',p_occurrence,'actorId',p_actor_id,'ledgerId',ledger,
    'allocatedAt',to_char(at_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  INSERT INTO public.subscription_credit_operations(kind,reference_id,operation_id,ledger_id,payload)
    VALUES('allocation',p_occurrence->>'referenceId',NULL,ledger,
      jsonb_build_object('reference_id',p_occurrence->>'referenceId','scope',s,'occurrence',p_occurrence,'ledger_id',ledger,'expires_at_ms',expires_ms,'receipt',result));
  RETURN result;
END; $function$

$mig_allocate_subscription_credits$;
END
$rw_allocate_subscription_credits$;
DO $rw_consume_credits$
BEGIN
  IF to_regprocedure('public.consume_credits(uuid,character varying,integer,character varying,text)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_consume_credits$
CREATE OR REPLACE FUNCTION public.consume_credits(p_tenant_id uuid, p_feature_key character varying, p_amount integer, p_reference_id character varying DEFAULT NULL::character varying, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE balance integer; ledger uuid;
BEGIN
  IF p_amount<=0 THEN RAISE EXCEPTION 'Consumption amount must be greater than zero'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text||':'||p_feature_key,0));
  SELECT coalesce(sum(l.amount),0)::integer INTO balance FROM public.credit_ledger l
    WHERE l.tenant_id=p_tenant_id AND l.feature_key=p_feature_key
      AND NOT EXISTS(SELECT 1 FROM public.subscription_credit_operations a WHERE a.kind='allocation' AND a.ledger_id=l.id)
      AND NOT EXISTS(SELECT 1 FROM public.subscription_credit_operations c WHERE c.kind='consumption' AND c.ledger_id=l.id);
  IF balance<p_amount THEN RETURN jsonb_build_object('success',false,'error','INSUFFICIENT_CREDITS','remaining',balance,'required',p_amount); END IF;
  INSERT INTO public.credit_ledger(tenant_id,feature_key,transaction_type,amount,reference_id,notes)
    VALUES(p_tenant_id,p_feature_key,'consumption',-p_amount,p_reference_id,p_notes) RETURNING id INTO ledger;
  RETURN jsonb_build_object('success',true,'ledger_id',ledger,'consumed',p_amount,'remaining',balance-p_amount);
END; $function$

$mig_consume_credits$;
END
$rw_consume_credits$;
DO $rw_consume_subscription_credits$
BEGIN
  IF to_regprocedure('public.consume_subscription_credits(jsonb,uuid)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_consume_subscription_credits$
CREATE OR REPLACE FUNCTION public.consume_subscription_credits(p_command jsonb, p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  s jsonb; operation uuid; requested integer; needed integer; take integer; available bigint; item record;
  prior jsonb; ledger uuid; result jsonb; attribution jsonb:='[]'::jsonb;
  at_time timestamptz; at_ms bigint; ordering text;
BEGIN
  IF jsonb_typeof(p_command) IS DISTINCT FROM 'object' OR p_actor_id IS NULL
    OR NOT p_command ?& ARRAY['productId','subscriptionId','recipient','featureKey','poolKey','operationId','actionKey','amount','spendingOrder']
    OR (p_command - ARRAY['productId','subscriptionId','recipient','featureKey','poolKey','operationId','actionKey','amount','spendingOrder']) <> '{}'::jsonb
    OR jsonb_typeof(p_command->'operationId') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_command->'actionKey') IS DISTINCT FROM 'string'
    OR length(btrim(p_command->>'actionKey'))=0 OR btrim(p_command->>'actionKey')<>p_command->>'actionKey'
    OR jsonb_typeof(p_command->'amount') IS DISTINCT FROM 'number' OR (p_command->>'amount') !~ '^[0-9]+$'
    OR coalesce(p_command->>'spendingOrder','') NOT IN ('expires_first','oldest_first') THEN
    RAISE EXCEPTION 'Invalid subscription consumption';
  END IF;
  s:=p_command - ARRAY['operationId','actionKey','amount','spendingOrder'];
  PERFORM public.validate_subscription_credit_scope(s);
  operation:=(p_command->>'operationId')::uuid; requested:=(p_command->>'amount')::integer; needed:=requested;
  ordering:=p_command->>'spendingOrder';
  IF requested<=0 THEN RAISE EXCEPTION 'Consumption must be positive'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended((s#>>'{recipient,id}')::uuid::text||':'||(s->>'featureKey'),0));
  SELECT payload INTO prior FROM public.subscription_credit_operations WHERE kind='consumption' AND operation_id=operation;
  IF FOUND THEN
    IF prior->'command' IS DISTINCT FROM p_command OR prior->'receipt'->>'actorId' IS DISTINCT FROM p_actor_id::text THEN
      RAISE EXCEPTION 'Consumption replay differs';
    END IF;
    RETURN prior->'receipt';
  END IF;
  at_time:=clock_timestamp(); at_ms:=floor(extract(epoch FROM at_time)*1000)::bigint;
  SELECT coalesce(sum(l.amount-coalesce(spent.amount,0)),0) INTO available
    FROM public.subscription_credit_operations a JOIN public.credit_ledger l ON l.id=a.ledger_id
    LEFT JOIN LATERAL (SELECT sum((t.payload->>'amount')::integer) AS amount FROM public.subscription_credit_operations t WHERE t.kind='attribution' AND t.reference_id=a.reference_id) spent ON true
    WHERE a.kind='allocation' AND a.payload->'scope'=s AND (a.payload->>'expires_at_ms')::bigint>at_ms;
  IF available<requested THEN RAISE EXCEPTION 'INSUFFICIENT_SUBSCRIPTION_CREDITS'; END IF;
  FOR item IN
    SELECT a.reference_id,l.amount-coalesce(spent.amount,0) AS remaining
    FROM public.subscription_credit_operations a JOIN public.credit_ledger l ON l.id=a.ledger_id
    LEFT JOIN LATERAL (SELECT sum((t.payload->>'amount')::integer) AS amount FROM public.subscription_credit_operations t WHERE t.kind='attribution' AND t.reference_id=a.reference_id) spent ON true
    WHERE a.kind='allocation' AND a.payload->'scope'=s AND (a.payload->>'expires_at_ms')::bigint>at_ms AND l.amount>coalesce(spent.amount,0)
    ORDER BY CASE WHEN ordering='expires_first' THEN (a.payload->>'expires_at_ms')::bigint END, l.created_at, a.reference_id
  LOOP
    take:=least(needed,item.remaining)::integer;
    attribution:=attribution||jsonb_build_array(jsonb_build_object('referenceId',item.reference_id,'amount',take));
    needed:=needed-take; EXIT WHEN needed=0;
  END LOOP;
  IF needed<>0 THEN RAISE EXCEPTION 'Subscription attribution is inconsistent'; END IF;
  -- The immutable operation PK owns idempotency. A NULL legacy reference prevents old caller-key
  -- prechecks from mistaking this scoped debit for a previously paid unscoped operation.
  INSERT INTO public.credit_ledger(tenant_id,feature_key,transaction_type,amount,reference_id,created_at)
    VALUES((s#>>'{recipient,id}')::uuid,s->>'featureKey','consumption',-requested,NULL,at_time) RETURNING id INTO ledger;
  result:=jsonb_build_object('command',p_command,'actorId',p_actor_id,'ledgerId',ledger,
    'consumedAt',to_char(at_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'allocations',attribution);
  INSERT INTO public.subscription_credit_operations(kind,reference_id,operation_id,ledger_id,payload)
    VALUES('consumption',NULL,operation,ledger,
      jsonb_build_object('operation_id',operation,'scope',s,'command',p_command,'ledger_id',ledger,'receipt',result));
  INSERT INTO public.subscription_credit_operations(kind,reference_id,operation_id,ledger_id,payload)
    SELECT 'attribution',e->>'referenceId',operation,NULL,
      jsonb_build_object('operation_id',operation,'reference_id',e->>'referenceId','amount',(e->>'amount')::integer)
    FROM jsonb_array_elements(attribution) e;
  RETURN result;
END; $function$

$mig_consume_subscription_credits$;
END
$rw_consume_subscription_credits$;
DO $rw_ensure_organization_subscription_credit$
BEGIN
  IF to_regprocedure('public.ensure_organization_subscription_credit(jsonb,uuid)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_ensure_organization_subscription_credit$
CREATE OR REPLACE FUNCTION public.ensure_organization_subscription_credit(p_occurrence jsonb, p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  recipient_id uuid;
  feature_key text;
  previous_occurrence jsonb;
  previous_receipt jsonb;
BEGIN
  recipient_id := (p_occurrence#>>'{recipient,id}')::uuid;
  feature_key := p_occurrence->>'featureKey';
  IF p_actor_id IS NULL OR p_occurrence#>>'{recipient,kind}' IS DISTINCT FROM 'organization'
    OR recipient_id IS NULL OR length(btrim(feature_key)) IS NULL OR length(btrim(feature_key)) = 0
    OR p_occurrence->>'referenceId' IS NULL THEN
    RAISE EXCEPTION 'Invalid organization credit occurrence' USING ERRCODE = '22023';
  END IF;

  -- Match the ledger allocator's lock so both entry points serialize the read and write.
  PERFORM pg_advisory_xact_lock(hashtextextended(recipient_id::text || ':' || feature_key, 0));
  SELECT allocation.payload->'occurrence', allocation.payload->'receipt' INTO previous_occurrence, previous_receipt
    FROM public.subscription_credit_operations AS allocation
    WHERE allocation.kind = 'allocation' AND allocation.reference_id = p_occurrence->>'referenceId';
  IF FOUND THEN
    IF previous_occurrence IS DISTINCT FROM p_occurrence THEN
      RAISE EXCEPTION 'Organization credit occurrence differs' USING ERRCODE = '22023';
    END IF;
    RETURN previous_receipt;
  END IF;

  RETURN public.allocate_subscription_credits(p_occurrence, p_actor_id);
END;
$function$

$mig_ensure_organization_subscription_credit$;
END
$rw_ensure_organization_subscription_credit$;
DO $rw_get_credit_balance$
BEGIN
  IF to_regprocedure('public.get_credit_balance(uuid,character varying)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_get_credit_balance$
CREATE OR REPLACE FUNCTION public.get_credit_balance(p_tenant_id uuid, p_feature_key character varying)
 RETURNS TABLE(allocated integer, consumed integer, remaining integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  RETURN QUERY SELECT coalesce(sum(CASE WHEN l.amount>0 THEN l.amount ELSE 0 END),0)::integer,
    coalesce(sum(CASE WHEN l.amount<0 THEN abs(l.amount) ELSE 0 END),0)::integer,
    greatest(coalesce(sum(l.amount),0),0)::integer
  FROM public.credit_ledger l WHERE l.tenant_id=p_tenant_id AND l.feature_key=p_feature_key
    AND NOT EXISTS(SELECT 1 FROM public.subscription_credit_operations a WHERE a.kind='allocation' AND a.ledger_id=l.id)
    AND NOT EXISTS(SELECT 1 FROM public.subscription_credit_operations c WHERE c.kind='consumption' AND c.ledger_id=l.id);
END; $function$

$mig_get_credit_balance$;
END
$rw_get_credit_balance$;
DO $rw_get_subscription_credit_history$
BEGIN
  IF to_regprocedure('public.get_subscription_credit_history(jsonb,text)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_get_subscription_credit_history$
CREATE OR REPLACE FUNCTION public.get_subscription_credit_history(p_scope jsonb, p_after text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE result jsonb; now_ms bigint := floor(extract(epoch FROM statement_timestamp())*1000)::bigint;
BEGIN
  PERFORM public.validate_subscription_credit_scope(p_scope);
  IF p_after IS NOT NULL AND p_after !~ '^sc1_[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid history cursor'; END IF;
  WITH amounts AS (
    SELECT a.reference_id, a.payload->'occurrence' AS occurrence, a.payload->'receipt' AS receipt, (a.payload->>'expires_at_ms')::bigint AS expires_at_ms,
      coalesce(l.amount,0)::bigint AS allocated,
      coalesce((SELECT sum((t.payload->>'amount')::bigint) FROM public.subscription_credit_operations t WHERE t.kind='attribution' AND t.reference_id=a.reference_id),0)::bigint AS consumed
    FROM public.subscription_credit_operations a LEFT JOIN public.credit_ledger l ON l.id=a.ledger_id
    WHERE a.kind='allocation' AND a.payload->'scope'=p_scope
  ), totals AS (
    SELECT coalesce(sum(allocated),0) AS allocated, coalesce(sum(consumed),0) AS consumed,
      coalesce(sum(CASE WHEN expires_at_ms>now_ms THEN allocated-consumed ELSE 0 END),0) AS remaining,
      coalesce(sum(CASE WHEN expires_at_ms<=now_ms THEN allocated-consumed ELSE 0 END),0) AS expired
    FROM amounts
  ), page AS (
    SELECT * FROM amounts WHERE p_after IS NULL OR reference_id>p_after ORDER BY reference_id LIMIT 50
  ) SELECT jsonb_build_object('schemaVersion',1,'scope',p_scope,'asOf',statement_timestamp(),
    'allocated',totals.allocated,'consumed',totals.consumed,'remaining',totals.remaining,'expiredRemaining',totals.expired,
    'allocations',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'referenceId',p.reference_id,'planId',p.occurrence->>'planId','revisionId',p.occurrence->>'revisionId',
      'policyId',p.occurrence->>'policyId','ruleId',p.occurrence->>'ruleId',
      'quantity',p.allocated,'consumed',p.consumed,
      'remaining',CASE WHEN p.expires_at_ms>now_ms THEN p.allocated-p.consumed ELSE 0 END,
      'expiredRemaining',CASE WHEN p.expires_at_ms<=now_ms THEN p.allocated-p.consumed ELSE 0 END,
      'startsAt',p.occurrence->'startsAt','endsAt',p.occurrence->'endsAt','expiresAt',p.expires_at_ms,
      'allocatedAt',p.receipt->>'allocatedAt') ORDER BY p.reference_id) FROM page p),'[]'::jsonb),
    'nextCursor',CASE WHEN (SELECT count(*) FROM page)=50 THEN (SELECT max(reference_id) FROM page) ELSE NULL END)
  INTO result FROM totals;
  IF (result->>'allocated')::numeric>9007199254740991 OR (result->>'consumed')::numeric>9007199254740991
    OR (result->>'remaining')::numeric<0 OR (result->>'expiredRemaining')::numeric<0 THEN
    RAISE EXCEPTION 'Invalid credit history accounting';
  END IF;
  RETURN result;
END; $function$

$mig_get_subscription_credit_history$;
END
$rw_get_subscription_credit_history$;
DO $rw_get_subscription_credit_usage$
BEGIN
  IF to_regprocedure('public.get_subscription_credit_usage(jsonb)') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_get_subscription_credit_usage$
CREATE OR REPLACE FUNCTION public.get_subscription_credit_usage(p_scope jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE allocated numeric; consumed numeric; at_time timestamptz:=statement_timestamp();
BEGIN
  PERFORM public.validate_subscription_credit_scope(p_scope);
  SELECT coalesce(sum(l.amount),0),coalesce(sum(spent.amount),0) INTO allocated,consumed
    FROM public.subscription_credit_operations a JOIN public.credit_ledger l ON l.id=a.ledger_id
    LEFT JOIN LATERAL (SELECT sum((t.payload->>'amount')::integer) AS amount FROM public.subscription_credit_operations t WHERE t.kind='attribution' AND t.reference_id=a.reference_id) spent ON true
    WHERE a.kind='allocation' AND a.payload->'scope'=p_scope AND (a.payload->>'expires_at_ms')::bigint>floor(extract(epoch FROM at_time)*1000)::bigint;
  IF allocated<consumed OR allocated>9007199254740991 OR consumed>9007199254740991 THEN RAISE EXCEPTION 'Credit usage exceeds accounting capacity'; END IF;
  RETURN p_scope||jsonb_build_object('allocated',allocated,'consumed',consumed,'remaining',allocated-consumed,
    'asOf',to_char(at_time AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
END; $function$

$mig_get_subscription_credit_usage$;
END
$rw_get_subscription_credit_usage$;
DO $rw_protect_subscription_credit_ledger$
BEGIN
  IF to_regprocedure('public.protect_subscription_credit_ledger()') IS NULL THEN RETURN; END IF;
  EXECUTE $mig_protect_subscription_credit_ledger$
CREATE OR REPLACE FUNCTION public.protect_subscription_credit_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF TG_OP='TRUNCATE' THEN
    IF EXISTS(SELECT 1 FROM public.subscription_credit_operations WHERE kind='allocation' AND ledger_id IS NOT NULL)
      OR EXISTS(SELECT 1 FROM public.subscription_credit_operations WHERE kind='consumption') THEN
      RAISE EXCEPTION 'Attributed credit ledger cannot be truncated';
    END IF;
    RETURN NULL;
  END IF;
  IF EXISTS(SELECT 1 FROM public.subscription_credit_operations WHERE kind='allocation' AND ledger_id=OLD.id)
    OR EXISTS(SELECT 1 FROM public.subscription_credit_operations WHERE kind='consumption' AND ledger_id=OLD.id) THEN
    RAISE EXCEPTION 'Attributed credit ledger rows are immutable';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END; $function$

$mig_protect_subscription_credit_ledger$;
END
$rw_protect_subscription_credit_ledger$;
DO $drop$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['subscription_credit_allocations', 'subscription_credit_consumptions', 'subscription_credit_attribution'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('DROP TABLE public.%I CASCADE', t);
    END IF;
  END LOOP;
  IF to_regprocedure('public.mirror_subscription_credit_evidence()') IS NOT NULL THEN
    DROP FUNCTION public.mirror_subscription_credit_evidence();
  END IF;
  IF to_regprocedure('public.reject_subscription_credit_mutation()') IS NOT NULL THEN
    DROP FUNCTION public.reject_subscription_credit_mutation();
  END IF;
END
$drop$;

-- ===== re-applied from 20261208173213_curriculum_builder_grant.sql =====
-- Curriculum Builder grant (SkillPassport side): register the boolean feature, mirror the
-- new revision into plans_cache/projections, and materialize plan_entitlements BEFORE the SSO
-- side advances catalog pointers (20261208173220_curriculum_builder_grant.sql in sso-worker).
-- Owner decision 2026-12-08: curriculum_builder on paid school/college plans (Starter,
-- Professional, Enterprise x school/college + Hybrid). Revision ids derive deterministically
-- (UUIDv5 of each plan's current revision) in both databases. Re-running is a no-op per plan.
DO $grant$
DECLARE
  target record;
  prior_projection record;
  new_revision_id uuid;
  new_credit_id uuid;
  new_revision_number bigint;
  draft jsonb;
  entitlements jsonb;
  bundle jsonb;
  already_present boolean;
BEGIN
  IF to_regclass('public.subscription_plan_projections') IS NULL
     AND to_regprocedure('public.stage_subscription_plan_projection(jsonb,uuid,uuid)') IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.features (id, feature_key, display_name, feature_type, category, description, value_options) VALUES
    (extensions.uuid_generate_v5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'skillpassport-feature:curriculum_builder'),
     'curriculum_builder', 'Curriculum Builder', 'boolean', 'academics', 'School/college curriculum planning and management.', NULL)
  ON CONFLICT (feature_key) DO NOTHING;

  FOR target IN
    SELECT * FROM (VALUES
      ('pln_9b9026f94eec1443bb76639d05f8b3a0'),
      ('pln_e416e9d22481cb059a69136319381c6e'),
      ('pln_c8e17810d6f9bcbe6fd486ad2ff75f81'),
      ('pln_cbd304f63fda002e6a0a6d60253106ec'),
      ('pln_758c768b9d06d49c1101eb9bbd55eb82'),
      ('pln_ec12b244ee466835984a314aee431587'),
      ('pln_921352f6475bd31ae9162d5f43e2a66b')
    ) AS t(plan_code)
  LOOP
    SELECT p.* INTO prior_projection
    FROM public.subscription_plan_projections p
    WHERE p.projection#>>'{bundle,draft,plan,code}' = target.plan_code
    ORDER BY (p.projection#>>'{bundle,draft,revisionNumber}')::bigint DESC
    LIMIT 1;
    -- Fresh databases have no seeded projections yet (seeds run after migrations);
    -- skip silently instead of aborting the chain. Upgraded databases unaffected.
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    SELECT (COALESCE(array_agg(f->>'key'), ARRAY[]::text[]) @> ARRAY['curriculum_builder'])
      INTO already_present
      FROM jsonb_array_elements(prior_projection.projection#>'{bundle,draft,features}') AS f;
    IF already_present THEN
      CONTINUE;
    END IF;

    new_revision_id := extensions.uuid_generate_v5(prior_projection.revision_id, 'curriculum-builder-grant:revision');
    new_credit_id := extensions.uuid_generate_v5(prior_projection.revision_id, 'curriculum-builder-grant:included-credits');
    bundle := prior_projection.projection->'bundle';
    new_revision_number := (bundle#>>'{draft,revisionNumber}')::bigint + 1;

    IF EXISTS (SELECT 1 FROM public.subscription_plan_projections WHERE revision_id = new_revision_id) THEN
      RAISE EXCEPTION 'Curriculum grant: derived revision already staged for plan % but grant missing; refusing', prior_projection.plan_id;
    END IF;

    draft := bundle->'draft' || jsonb_build_object(
      'id', new_revision_id,
      'revisionNumber', new_revision_number,
      'features',
        COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(bundle#>'{draft,features}') AS f
                  WHERE NOT (f->>'key' = 'curriculum_builder')), '[]'::jsonb)
        || jsonb_build_array(jsonb_build_object('key', 'curriculum_builder', 'type', 'boolean', 'enabled', true)));

    bundle := bundle || jsonb_build_object(
      'draft', draft,
      'includedCredits', bundle->'includedCredits' || jsonb_build_object(
        'id', new_credit_id, 'revisionId', new_revision_id));

    entitlements := COALESCE(prior_projection.projection->'entitlements', '[]'::jsonb) || COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'plan_id', prior_projection.plan_id,
        'feature_id', f.id,
        'is_enabled', true,
        'value_text', NULL,
        'value_numeric', NULL))
      FROM public.features f
      WHERE f.feature_key = 'curriculum_builder'
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(COALESCE(prior_projection.projection->'entitlements', '[]'::jsonb)) AS e
          WHERE e->>'feature_id' = f.id::text)
    ), '[]'::jsonb);

    PERFORM public.stage_subscription_plan_projection(
      prior_projection.projection || jsonb_build_object('bundle', bundle, 'entitlements', entitlements),
      prior_projection.product_id, prior_projection.staged_by);

    IF to_regclass('public.plans_cache') IS NOT NULL THEN
    UPDATE public.plans_cache pc SET entity_config = cfg2.new_config
    FROM (
      SELECT
        CASE WHEN NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(COALESCE(pc0.entity_config->'subscription_revision_changes', '[]'::jsonb)) AS c
          WHERE c->>'fromRevisionId' = prior_projection.revision_id::text
            AND c->>'toRevisionId' = new_revision_id::text)
        THEN jsonb_set(pc0.entity_config, '{subscription_revision_changes}',
             COALESCE(pc0.entity_config->'subscription_revision_changes', '[]'::jsonb)
             || jsonb_build_object('fromRevisionId', prior_projection.revision_id,
                                   'toRevisionId', new_revision_id, 'operation', 'upgrade'))
        ELSE pc0.entity_config
        END AS new_config
      FROM public.plans_cache pc0 WHERE pc0.plan_code = target.plan_code
    ) cfg2
    WHERE pc.plan_code = target.plan_code;
    END IF;

    INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled, value_numeric, value_text)
    SELECT e.plan_id, e.feature_id, e.is_enabled, e.value_numeric, e.value_text
    FROM jsonb_populate_recordset(NULL::public.plan_entitlements, entitlements) AS e
    WHERE (e.feature_id) IN (SELECT id FROM public.features WHERE feature_key = 'curriculum_builder')
    ON CONFLICT (plan_id, feature_id) DO UPDATE SET
      is_enabled = EXCLUDED.is_enabled,
      value_numeric = EXCLUDED.value_numeric,
      value_text = EXCLUDED.value_text;
  END LOOP;
END
$grant$;

-- ===== re-applied from 20261208180549_retire_shadow_subscription_writers.sql =====
DO $retire$
BEGIN
  IF to_regclass('public.subscription_cache') IS NULL THEN
    RETURN;
  END IF;

  DROP TRIGGER IF EXISTS trg_sync_career_ai_entitlement ON public.subscription_cache;

  IF to_regprocedure('public.trg_sync_career_ai_entitlement()') IS NOT NULL THEN
    DROP FUNCTION public.trg_sync_career_ai_entitlement();
  END IF;
  IF to_regprocedure('public.sync_career_ai_entitlement_for_user(uuid)') IS NOT NULL THEN
    DROP FUNCTION public.sync_career_ai_entitlement_for_user(uuid);
  END IF;
  IF to_regprocedure('public.deactivate_plan_granted_career_ai(uuid)') IS NOT NULL THEN
    DROP FUNCTION public.deactivate_plan_granted_career_ai(uuid);
  END IF;
END
$retire$;

-- ===== re-applied from 20261208181706_retire_shadow_fk_and_pure_functions.sql =====
DO $retire$
BEGIN
  -- FKs into subscription_cache (all ON DELETE CASCADE except migrations)
  IF to_regclass('public.license_assignments') IS NOT NULL THEN
    ALTER TABLE public.license_assignments DROP CONSTRAINT IF EXISTS license_assignments_org_sub_id_fkey;
  END IF;
  IF to_regclass('public.license_pools') IS NOT NULL THEN
    ALTER TABLE public.license_pools DROP CONSTRAINT IF EXISTS license_pools_org_sub_id_fkey;
  END IF;
  IF to_regclass('public.user_entitlements') IS NOT NULL THEN
    ALTER TABLE public.user_entitlements DROP CONSTRAINT IF EXISTS user_entitlements_org_sub_id_fkey;
  END IF;
  IF to_regclass('public.subscription_migrations') IS NOT NULL THEN
    ALTER TABLE public.subscription_migrations DROP CONSTRAINT IF EXISTS subscription_migrations_old_subscription_id_fkey;
  END IF;
  -- FKs into plans_cache
  IF to_regclass('public.plan_entitlements') IS NOT NULL THEN
    ALTER TABLE public.plan_entitlements DROP CONSTRAINT IF EXISTS plan_entitlements_plan_id_fkey;
  END IF;
  IF to_regclass('public.organization_invitations') IS NOT NULL THEN
    ALTER TABLE public.organization_invitations DROP CONSTRAINT IF EXISTS organization_invitations_plans_cache_fkey;
  END IF;
  IF to_regclass('public.plans_cache') IS NOT NULL THEN
    ALTER TABLE public.plans_cache DROP CONSTRAINT IF EXISTS plans_cache_parent_plan_id_fkey;
  END IF;
  -- FK out of subscription_cache into users_shadow
  IF to_regclass('public.subscription_cache') IS NOT NULL THEN
    ALTER TABLE public.subscription_cache DROP CONSTRAINT IF EXISTS subscription_cache_user_id_fkey;
  END IF;

  -- Pure shadow helper functions (no live callers after slice 19):
  -- snapshot-order guard, stale-scan helper, feature-catalog refresher.
  IF to_regprocedure('public.get_stale_subscriptions(integer)') IS NOT NULL THEN
    DROP FUNCTION public.get_stale_subscriptions(integer);
  END IF;
  IF to_regprocedure('public.refresh_feature_keys_cache(jsonb)') IS NOT NULL THEN
    DROP FUNCTION public.refresh_feature_keys_cache(jsonb);
  END IF;
  IF to_regclass('public.subscription_cache') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS guard_subscription_cache_snapshot_order ON public.subscription_cache;
  END IF;
  IF to_regprocedure('public.guard_subscription_cache_snapshot_order()') IS NOT NULL THEN
    DROP FUNCTION public.guard_subscription_cache_snapshot_order();
  END IF;
END
$retire$;

-- ===== re-applied from 20261208182022_subscription_capacity_snapshots.sql =====
CREATE TABLE IF NOT EXISTS public.subscription_capacity_snapshots (
  subscription_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  user_id uuid,
  status text NOT NULL,
  is_organization_subscription boolean NOT NULL DEFAULT true,
  seat_count integer,
  assigned_seats integer NOT NULL DEFAULT 0,
  plan_id uuid,
  plan_revision_id uuid,
  product_id uuid,
  subscription_start_date timestamptz,
  subscription_end_date timestamptz,
  billing_cycle text,
  lifecycle_version integer,
  synced_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS subscription_capacity_snapshots_org_idx
  ON public.subscription_capacity_snapshots(organization_id);
DO $backfill$
BEGIN
  IF to_regclass('public.subscription_cache') IS NULL THEN
    RETURN;
  END IF;
  -- Fresh chains: later migrations add cache columns after this wave's filename
  -- position. Defer the backfill to the final corrective migration in that case.
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'subscription_cache'
         AND column_name IN ('id','organization_id','user_id','status','is_organization_subscription',
           'seat_count','assigned_seats','plan_id','plan_revision_id','product_id',
           'subscription_start_date','subscription_end_date','billing_cycle')) < 13 THEN
    RETURN;
  END IF;
  INSERT INTO public.subscription_capacity_snapshots(
    subscription_id, organization_id, user_id, status, is_organization_subscription,
    seat_count, assigned_seats, plan_id, plan_revision_id, product_id,
    subscription_start_date, subscription_end_date, billing_cycle, synced_at)
  SELECT id, organization_id, user_id, status,
         COALESCE(is_organization_subscription, true),
         seat_count, COALESCE(assigned_seats, 0), plan_id, plan_revision_id,
         CASE WHEN product_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN product_id::uuid END,
         subscription_start_date, subscription_end_date, billing_cycle, clock_timestamp()
    FROM public.subscription_cache
   WHERE organization_id IS NOT NULL AND COALESCE(is_organization_subscription, true) = true
  ON CONFLICT (subscription_id) DO NOTHING;
END
$backfill$;
REVOKE ALL ON public.subscription_capacity_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.subscription_capacity_snapshots TO service_role;

-- ===== re-applied from 20261208182122_seat_capacity_snapshot_rewire.sql =====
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

-- ===== re-applied from 20261208182607_zoho_shadow_projection_retirement.sql =====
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
    'user',(SELECT jsonb_build_object('id',id,'email',email,'organizationId',"organizationId",'active',"isActive") FROM public.users WHERE id=p_user),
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
  source_hash text; learner_context boolean:=false; mirror_role text; private_profile boolean:=false; existing public.users; profile public.learners;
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
      IF (NOT learner_context AND (NOT EXISTS (SELECT 1 FROM public.user_roles_shadow WHERE user_id=target AND role_name='learner') OR u->>'primaryRole' IS DISTINCT FROM 'learner'))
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
    INSERT INTO public.users(id,email,"organizationId","firstName","lastName",metadata)
      VALUES(target,u->>'email',NULL,split_part(u->>'name',' ',1),trim(substr(u->>'name',length(split_part(u->>'name',' ',1))+1)),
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
