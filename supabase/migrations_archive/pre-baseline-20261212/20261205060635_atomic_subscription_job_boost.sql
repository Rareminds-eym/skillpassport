-- Scoped boost effects and their debit are committed together. The receipt
-- also freezes the first result for retries, including the original end date.
CREATE TABLE public.subscription_job_boost_receipts (
  operation_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  opportunity_id uuid NOT NULL,
  command jsonb NOT NULL,
  receipt jsonb NOT NULL
);

ALTER TABLE public.subscription_job_boost_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.subscription_job_boost_receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.boost_subscription_opportunity(
  p_actor_id uuid, p_organization_id uuid, p_opportunity_id uuid,
  p_credit_command jsonb, p_authorization jsonb, p_duration_days integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  operation uuid;
  now_at timestamptz;
  latest_boost timestamptz;
  latest_feature timestamptz;
  previous public.subscription_job_boost_receipts%ROWTYPE;
  remaining bigint;
  credit_scope jsonb;
  result jsonb;
BEGIN
  IF p_actor_id IS NULL OR p_organization_id IS NULL OR p_opportunity_id IS NULL
    OR p_duration_days IS NULL OR p_duration_days <= 0
    OR (p_authorization->>'actorId')::uuid IS DISTINCT FROM p_actor_id
    OR p_authorization#>>'{subject,kind}' IS DISTINCT FROM 'organization'
    OR (p_authorization#>>'{subject,id}')::uuid IS DISTINCT FROM p_organization_id
    OR p_credit_command#>>'{recipient,kind}' IS DISTINCT FROM 'organization'
    OR (p_credit_command#>>'{recipient,id}')::uuid IS DISTINCT FROM p_organization_id
    OR p_authorization->>'actionKey' IS DISTINCT FROM 'recruiter.job.boost'
    OR p_credit_command->>'actionKey' IS DISTINCT FROM 'recruiter.job.boost'
    OR p_credit_command->>'featureKey' IS DISTINCT FROM 'job_boost_credits'
    OR (p_authorization->>'revisionId')::uuid IS NULL
    OR COALESCE((p_authorization->>'version')::bigint, 0) < 1
    OR p_authorization->>'subscriptionId' IS NULL
    OR p_credit_command->>'subscriptionId' IS DISTINCT FROM p_authorization->>'subscriptionId'
    OR p_authorization->>'productId' IS NULL
    OR p_credit_command->>'productId' IS DISTINCT FROM p_authorization->>'productId' THEN
    RAISE EXCEPTION 'Invalid job boost scope' USING ERRCODE = '42501';
  END IF;
  operation := (p_credit_command->>'operationId')::uuid;
  IF operation IS NULL THEN RAISE EXCEPTION 'Missing job boost operation' USING ERRCODE = '22023'; END IF;
  PERFORM 1 FROM public.organization_members
    WHERE organization_id = p_organization_id AND user_id = p_actor_id AND status = 'active' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active membership required' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('subscription-job-boost:' || operation::text, 0));
  SELECT * INTO previous FROM public.subscription_job_boost_receipts WHERE operation_id = operation;
  IF FOUND THEN
    IF previous.actor_id <> p_actor_id OR previous.organization_id <> p_organization_id
      OR previous.opportunity_id <> p_opportunity_id OR previous.command IS DISTINCT FROM p_credit_command THEN
      RAISE EXCEPTION 'Job boost operation identity differs' USING ERRCODE = '22023';
    END IF;
    RETURN previous.receipt;
  END IF;
  -- Do not charge an intent that predates scoped receipts.
  IF EXISTS (SELECT 1 FROM public.credit_ledger WHERE tenant_id = p_organization_id
    AND feature_key = 'job_boost_credits' AND reference_id = operation::text AND transaction_type = 'consumption') THEN
    RAISE EXCEPTION 'Job boost operation was already charged' USING ERRCODE = '22023';
  END IF;
  SELECT boosted_until INTO latest_boost FROM public.opportunities
    WHERE id = p_opportunity_id AND organization_id = p_organization_id
      AND (status = 'open' OR is_active IS TRUE) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active opportunity not found' USING ERRCODE = 'P0002'; END IF;
  now_at := clock_timestamp();
  IF COALESCE((p_authorization->>'validUntil')::bigint, 0) <= floor(extract(epoch FROM now_at) * 1000) THEN
    RAISE EXCEPTION 'Job boost authorization expired' USING ERRCODE = '42501';
  END IF;

  PERFORM public.consume_subscription_credits(p_credit_command, p_actor_id);
  UPDATE public.opportunities
    SET boosted_until = greatest(latest_boost, now_at) + make_interval(secs => p_duration_days::double precision * 86400),
        updated_at = now_at
    WHERE id = p_opportunity_id AND organization_id = p_organization_id
    RETURNING boosted_until, featured_until INTO STRICT latest_boost, latest_feature;
  credit_scope := p_credit_command - ARRAY['operationId', 'actionKey', 'amount', 'spendingOrder'];
  remaining := (public.get_subscription_credit_usage(credit_scope)->>'remaining')::bigint;
  result := jsonb_build_object('opportunity', jsonb_build_object('id', p_opportunity_id,
    'boosted_until', latest_boost, 'featured_until', latest_feature), 'credits_remaining', remaining);
  INSERT INTO public.subscription_job_boost_receipts
    (operation_id, actor_id, organization_id, opportunity_id, command, receipt)
    VALUES (operation, p_actor_id, p_organization_id, p_opportunity_id, p_credit_command, result);
  RETURN result;
END; $$;

REVOKE ALL ON FUNCTION public.boost_subscription_opportunity(uuid, uuid, uuid, jsonb, jsonb, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.boost_subscription_opportunity(uuid, uuid, uuid, jsonb, jsonb, integer)
  TO service_role;
