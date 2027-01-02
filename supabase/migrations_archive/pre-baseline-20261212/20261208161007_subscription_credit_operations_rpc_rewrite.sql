-- WS3: rewrite SP credit RPCs onto subscription_credit_operations and drop the trio.
-- credit_ledger remains the signed balance ledger. Allocations/consumptions/attribution
-- reads and writes now use kind-filtered unified rows with full-row payloads; replay
-- semantics preserved via payload comparisons and per-kind unique indexes.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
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

COMMIT;
