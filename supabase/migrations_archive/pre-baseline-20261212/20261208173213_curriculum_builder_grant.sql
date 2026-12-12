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
