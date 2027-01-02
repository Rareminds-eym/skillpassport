-- Coalesce simultaneous delivery of one owner-authorized organization occurrence.
-- The signed ledger row and its original allocator remain immutable.
CREATE FUNCTION public.ensure_organization_subscription_credit(p_occurrence jsonb, p_actor_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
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
  SELECT allocation.occurrence, allocation.receipt INTO previous_occurrence, previous_receipt
    FROM public.subscription_credit_allocations AS allocation
    WHERE allocation.reference_id = p_occurrence->>'referenceId';
  IF FOUND THEN
    IF previous_occurrence IS DISTINCT FROM p_occurrence THEN
      RAISE EXCEPTION 'Organization credit occurrence differs' USING ERRCODE = '22023';
    END IF;
    RETURN previous_receipt;
  END IF;

  RETURN public.allocate_subscription_credits(p_occurrence, p_actor_id);
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_organization_subscription_credit(jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_organization_subscription_credit(jsonb, uuid) TO service_role;
