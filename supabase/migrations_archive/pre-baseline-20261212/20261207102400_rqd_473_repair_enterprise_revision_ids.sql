-- RQD-473: stage compatible immutable projections before SSO advances the catalog pointers.
DO $repair$
DECLARE
  prior_projection record;
  repaired_revision_id uuid;
  repaired_credit_id uuid;
  repaired_revision_number bigint;
  bundle jsonb;
BEGIN
  -- A fresh database installs the projection schema later and repairs it in the ordered seed chain.
  IF to_regclass('public.subscription_plan_projections') IS NULL
     AND to_regprocedure('public.stage_subscription_plan_projection(jsonb,uuid,uuid)') IS NULL THEN
    RETURN;
  END IF;

  FOR prior_projection IN
    SELECT * FROM public.subscription_plan_projections
    WHERE revision_id IN (
    '001af27c-2517-8ed3-80a6-0bbc9ea62870',
    '877a740b-fa91-8ed8-838e-2b94263e8435',
    'a2516fa5-1586-8df8-8949-5b85d2326417',
    '4c624329-62ea-8d14-80e6-98081674a22e'
    )
    ORDER BY plan_id
  LOOP
    repaired_revision_id := extensions.uuid_generate_v5(prior_projection.revision_id, 'rqd-473:revision');
    repaired_credit_id := extensions.uuid_generate_v5(prior_projection.revision_id, 'rqd-473:included-credits');
    bundle := prior_projection.projection->'bundle';
    repaired_revision_number := (bundle#>>'{draft,revisionNumber}')::bigint + 1;

    IF EXISTS (
      SELECT 1 FROM public.subscription_plan_projections
      WHERE plan_id = prior_projection.plan_id AND revision_id <> repaired_revision_id
        AND (projection#>>'{bundle,draft,revisionNumber}')::bigint >= repaired_revision_number
    ) THEN
      RAISE EXCEPTION 'RQD-473: a different later projection exists for plan %', prior_projection.plan_id;
    END IF;

    bundle := bundle || jsonb_build_object(
      'draft', bundle->'draft' || jsonb_build_object(
        'id', repaired_revision_id, 'revisionNumber', repaired_revision_number),
      'includedCredits', bundle->'includedCredits' || jsonb_build_object(
        'id', repaired_credit_id, 'revisionId', repaired_revision_id));
    PERFORM public.stage_subscription_plan_projection(
      jsonb_set(prior_projection.projection, '{bundle}', bundle),
      prior_projection.product_id, prior_projection.staged_by);
  END LOOP;
END
$repair$;
