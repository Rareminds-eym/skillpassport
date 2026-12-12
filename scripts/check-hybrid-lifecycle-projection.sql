-- Read-only regression: successor commercial terms must match the prior Hybrid
-- projection, changing only revision identity and number. No DB writes.
DO $test$
DECLARE current_projection jsonb; prior_projection jsonb;
BEGIN
  SELECT projection INTO STRICT current_projection FROM public.subscription_plan_projections
    WHERE revision_id='3524ad15-298b-4142-a090-7d410bb916bf';
  SELECT projection INTO STRICT prior_projection FROM public.subscription_plan_projections
    WHERE plan_id=(current_projection#>>'{bundle,draft,plan,id}')::uuid
      AND (projection#>>'{bundle,draft,revisionNumber}')::bigint=(current_projection#>>'{bundle,draft,revisionNumber}')::bigint-1;
  IF (current_projection #- '{bundle,draft,id}' #- '{bundle,draft,revisionNumber}' #- '{bundle,includedCredits,revisionId}')
    IS DISTINCT FROM (prior_projection #- '{bundle,draft,id}' #- '{bundle,draft,revisionNumber}' #- '{bundle,includedCredits,revisionId}')
    THEN RAISE EXCEPTION 'Hybrid commercial projection changed beyond revision identity'; END IF;
  RAISE NOTICE 'Hybrid successor projection preserves commercial terms and feature entitlements';
END;
$test$;
