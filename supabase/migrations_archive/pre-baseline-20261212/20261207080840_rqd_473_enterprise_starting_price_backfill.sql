-- RQD-473: update SkillPassport's cached presentation and stage the matching immutable projection.
-- Stage this projection before publishing the corresponding SSO revision so readers can resolve it immediately.
-- The price and revision data match the bootstrap seeds.

DO $backfill$
DECLARE
  target record;
  cached_plan record;
  prior_projection record;
  next_config jsonb;
  next_bundle jsonb;
BEGIN
  -- On fresh bootstrap the projection schema is not installed yet; the catalog seed supplies the matching revision.
  IF to_regclass('public.subscription_plan_projections') IS NULL
     AND to_regprocedure('public.stage_subscription_plan_projection(jsonb,uuid,uuid)') IS NULL THEN
    RETURN;
  END IF;

  FOR target IN
    SELECT * FROM (VALUES
      ('a893a292-6779-4d5b-a04c-3b0ad44a83d1'::uuid, '9b0ec309-5649-46bf-958b-9fa451e96edd'::uuid,
       '001af27c-2517-8ed3-80a6-0bbc9ea62870'::uuid, 'abdfdd1c-a5e2-8dec-80b0-67114f253960'::uuid,
       2, '{"currency":"INR","minorUnit":2,"amountMinor":35000000,"intervalUnit":"year"}'::jsonb),
      ('c6a576ee-d4ce-48d2-9f1e-63a328ac4487'::uuid, 'c2cb2086-70e3-469d-ac00-2ac512443b29'::uuid,
       '877a740b-fa91-8ed8-838e-2b94263e8435'::uuid, '56ce9819-1603-88ca-81f5-cbae9473556d'::uuid,
       2, '{"currency":"INR","minorUnit":2,"amountMinor":85000000,"intervalUnit":"year"}'::jsonb),
      ('2e07bd27-6433-4d55-8b80-f2e218d9de04'::uuid, '45071dd7-efcc-482b-8efd-53d008f1eb0f'::uuid,
       'a2516fa5-1586-8df8-8949-5b85d2326417'::uuid, '8c9511bf-6f79-80bf-8300-20a2415b95b2'::uuid,
       2, '{"currency":"INR","minorUnit":2,"amountMinor":250000000,"intervalUnit":"year"}'::jsonb),
      ('bb906538-f377-4d9e-bef4-d90ee6496c3e'::uuid, 'ba8ed609-3930-4f8d-aa92-d835edc24fd3'::uuid,
       '4c624329-62ea-8d14-80e6-98081674a22e'::uuid, '73e5078f-1f8d-81bb-8ebe-c67918df67b6'::uuid,
       2, '{"currency":"INR","minorUnit":2,"amountMinor":7500000,"intervalUnit":"year"}'::jsonb)
    ) AS prices(plan_id, prior_id, next_id, credit_id, revision_number, starting_price)
    ORDER BY plan_id
  LOOP
    SELECT entity_config, product_id, plan_code INTO STRICT cached_plan
    FROM public.plans_cache WHERE id = target.plan_id AND is_active FOR UPDATE;

    SELECT * INTO STRICT prior_projection FROM public.subscription_plan_projections
    WHERE plan_id = target.plan_id AND revision_id = target.prior_id
      AND product_id = cached_plan.product_id::uuid
      AND projection#>>'{bundle,draft,plan,code}' = cached_plan.plan_code
      AND projection#>>'{bundle,draft,purchaseMode}' = 'contact_sales'
      AND projection#>'{bundle,draft,prices}' = '[]'::jsonb;

    next_config := jsonb_set(cached_plan.entity_config,
      '{subscription_presentation,salesStartingPrice}', target.starting_price);

    IF cached_plan.entity_config#>>'{subscription_presentation,priceLabel}' IS DISTINCT FROM 'starting_at'
       OR ((prior_projection.projection#>>'{bundle,draft,revisionNumber}')::bigint + 1) IS DISTINCT FROM target.revision_number
       OR (cached_plan.entity_config#>'{subscription_presentation,salesStartingPrice}' IS NOT NULL
         AND cached_plan.entity_config IS DISTINCT FROM next_config)
       OR EXISTS (
         SELECT 1 FROM public.subscription_plan_projections
         WHERE plan_id = target.plan_id AND revision_id <> target.next_id
           AND (projection#>>'{bundle,draft,revisionNumber}')::bigint >= target.revision_number
       ) THEN
      RAISE EXCEPTION 'RQD-473: SkillPassport Enterprise catalog baseline differs for plan %', target.plan_id;
    END IF;

    next_bundle := prior_projection.projection->'bundle';
    next_bundle := next_bundle || jsonb_build_object(
      'draft', next_bundle->'draft' || jsonb_build_object('id', target.next_id, 'revisionNumber', target.revision_number),
      'includedCredits', next_bundle->'includedCredits' ||
        jsonb_build_object('id', target.credit_id, 'revisionId', target.next_id));
    PERFORM public.stage_subscription_plan_projection(
      jsonb_set(prior_projection.projection, '{bundle}', next_bundle),
      prior_projection.product_id, prior_projection.staged_by);

    UPDATE public.plans_cache SET entity_config = next_config
    WHERE id = target.plan_id AND entity_config IS DISTINCT FROM next_config;
  END LOOP;
END
$backfill$;
