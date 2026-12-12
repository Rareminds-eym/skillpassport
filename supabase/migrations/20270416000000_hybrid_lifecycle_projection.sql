-- Companion to SSO 20270416000000: append the unchanged Hybrid commercial
-- projection under the lifecycle-compatible successor revision. Keep old snapshots.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
DO $migration$
DECLARE prior public.subscription_plan_projections%ROWTYPE; projection jsonb;
  revision uuid:='3524ad15-298b-4142-a090-7d410bb916bf';
BEGIN
  SELECT * INTO prior FROM public.subscription_plan_projections
    WHERE plan_id='a0000000-0000-4000-8000-000000000040'
      AND revision_id<>revision
    ORDER BY (subscription_plan_projections.projection#>>'{bundle,draft,revisionNumber}')::bigint DESC LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  projection:=jsonb_set(prior.projection,'{bundle,draft,id}',to_jsonb(revision));
  projection:=jsonb_set(projection,'{bundle,draft,revisionNumber}',to_jsonb((prior.projection#>>'{bundle,draft,revisionNumber}')::bigint+1));
  projection:=jsonb_set(projection,'{bundle,includedCredits,revisionId}',to_jsonb(revision));
  PERFORM public.stage_subscription_plan_projection(projection,prior.product_id,prior.staged_by);
END;
$migration$;
COMMIT;
