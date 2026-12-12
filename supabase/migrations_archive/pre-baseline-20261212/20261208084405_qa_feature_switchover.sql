-- QA feature switchover (SkillPassport side): register the approved boolean features,
-- mirror plan action bindings/revision changes into plans_cache, and stage compatible
-- immutable projections BEFORE the SSO side advances catalog pointers
-- (20261208084347_qa_feature_switchover.sql in sso-worker).
-- Revision IDs derive deterministically (UUIDv5 of each plan's current revision) in both
-- databases. Re-running is a no-op per plan (grants or binding already present).
-- Existing seed/migration files are untouched.
DO $switchover$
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
  -- A fresh database installs the projection schema later; the ordered seed chain owns it there.
  IF to_regclass('public.subscription_plan_projections') IS NULL
     AND to_regprocedure('public.stage_subscription_plan_projection(jsonb,uuid,uuid)') IS NULL THEN
    RETURN;
  END IF;

  -- Feature registry rows for the switch-on grants (deterministic ids, idempotent).
  INSERT INTO public.features (id, feature_key, display_name, feature_type, category, description, value_options) VALUES
    ('86e52bf0-b20a-44f2-9917-ff1afb34511f', 'career_ai', 'Career AI', 'boolean', 'career', 'AI career guidance and planning for learners.', NULL),
    ('b85cfe73-38cc-461d-9397-02f8497358b3', 'ai_job_matching', 'AI Job Matching', 'boolean', 'sourcing', 'AI matching between learner profiles and job opportunities.', NULL),
    ('438242a8-ef6a-4969-bf47-75f0e0ae40b2', 'educator_ai', 'Educator AI', 'boolean', 'subscription', 'AI assistance for educators.', NULL),
    ('91f85e3c-b994-44d4-a74f-49947a5229ab', 'video_portfolio', 'Video Portfolio', 'boolean', 'subscription', 'Learner video portfolio creation and review.', NULL)
  ON CONFLICT (feature_key) DO NOTHING;

  FOR target IN
    SELECT * FROM (VALUES
      ('learner',   'pln_95383be6a151497bf05f498078fd98a3', ARRAY['career_ai','ai_job_matching']),
      ('learner',   'pln_ae80d0904a5ba9e3118532cdb253cac1', ARRAY['career_ai','ai_job_matching']),
      ('org',       'pln_9b9026f94eec1443bb76639d05f8b3a0', ARRAY['video_portfolio','educator_ai']),
      ('org',       'pln_e416e9d22481cb059a69136319381c6e', ARRAY['video_portfolio','educator_ai']),
      ('org',       'pln_c8e17810d6f9bcbe6fd486ad2ff75f81', ARRAY['video_portfolio','educator_ai']),
      ('org',       'pln_cbd304f63fda002e6a0a6d60253106ec', ARRAY['video_portfolio','educator_ai']),
      ('org',       'pln_758c768b9d06d49c1101eb9bbd55eb82', ARRAY['video_portfolio','educator_ai']),
      ('org',       'pln_ec12b244ee466835984a314aee431587', ARRAY['video_portfolio','educator_ai']),
      ('org',       'pln_b9125a981a5ab32166d970dfee3e52fc', ARRAY['video_portfolio','educator_ai']),
      ('org',       'pln_d5ed85dbf450738a22046dd2b2636962', ARRAY['video_portfolio','educator_ai']),
      ('org',       'pln_0e70d51926d15767d4a904b585e4afa6', ARRAY['video_portfolio','educator_ai']),
      ('recruiter', 'pln_cbda725b45b75838ecf5b24872fb5b2e', ARRAY[]::text[]),
      ('recruiter', 'pln_a160b4c2eec50ffa900fc88212ee4bd5', ARRAY[]::text[]),
      ('recruiter', 'pln_b1586760562774bcc652bed66e30df99', ARRAY[]::text[])
    ) AS t(group_name, plan_code, grant_keys)
  LOOP
    SELECT p.* INTO STRICT prior_projection
    FROM public.subscription_plan_projections p
    JOIN public.plans_cache pc ON pc.id = p.plan_id
    WHERE pc.plan_code = target.plan_code
    ORDER BY (p.projection#>>'{bundle,draft,revisionNumber}')::bigint DESC
    LIMIT 1;

    IF target.group_name = 'recruiter' THEN
      SELECT EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(pc.entity_config#>'{subscription_actions,bindings}', '[]'::jsonb)) AS b
        WHERE b->>'actionKey' = 'recruiter.shortlist.generate'
      ) INTO already_present
      FROM public.plans_cache pc WHERE pc.plan_code = target.plan_code;
    ELSE
      SELECT (COALESCE(array_agg(f->>'key'), ARRAY[]::text[]) @> target.grant_keys)
        INTO already_present
        FROM jsonb_array_elements(prior_projection.projection#>'{bundle,draft,features}') AS f;
    END IF;
    IF already_present THEN
      CONTINUE; -- already switched over
    END IF;

    new_revision_id := extensions.uuid_generate_v5(prior_projection.revision_id, 'qa-feature-switchover:revision');
    new_credit_id := extensions.uuid_generate_v5(prior_projection.revision_id, 'qa-feature-switchover:included-credits');
    bundle := prior_projection.projection->'bundle';
    new_revision_number := (bundle#>>'{draft,revisionNumber}')::bigint + 1;

    IF EXISTS (SELECT 1 FROM public.subscription_plan_projections WHERE revision_id = new_revision_id) THEN
      RAISE EXCEPTION 'QA switchover: derived revision already staged for plan % but grants missing; refusing', prior_projection.plan_id;
    END IF;

    draft := bundle->'draft' || jsonb_build_object(
      'id', new_revision_id,
      'revisionNumber', new_revision_number,
      'features',
        COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements(bundle#>'{draft,features}') AS f
                  WHERE NOT (f->>'key' = ANY (target.grant_keys))), '[]'::jsonb)
        || COALESCE((SELECT jsonb_agg(jsonb_build_object('key', k, 'type', 'boolean', 'enabled', true))
                     FROM unnest(target.grant_keys) AS k), '[]'::jsonb));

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
      FROM unnest(target.grant_keys) AS k
      JOIN public.features f ON f.feature_key = k
      WHERE NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(prior_projection.projection->'entitlements', '[]'::jsonb)) AS e
        WHERE e->>'feature_id' = f.id::text)
    ), '[]'::jsonb);

    PERFORM public.stage_subscription_plan_projection(
      prior_projection.projection || jsonb_build_object('bundle', bundle, 'entitlements', entitlements),
      prior_projection.product_id, prior_projection.staged_by);

    -- Mirror the SSO-side plan configuration change (revision path + recruiter binding).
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
        END AS cfg_after_change
      FROM public.plans_cache pc0 WHERE pc0.plan_code = target.plan_code
    ) cfg_after_change
    CROSS JOIN LATERAL (
      SELECT CASE WHEN target.group_name = 'recruiter' AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(COALESCE(cfg_after_change.cfg_after_change#>'{subscription_actions,bindings}', '[]'::jsonb)) AS b
          WHERE b->>'actionKey' = 'recruiter.shortlist.generate')
        THEN jsonb_set(cfg_after_change.cfg_after_change, '{subscription_actions,bindings}',
             COALESCE(cfg_after_change.cfg_after_change#>'{subscription_actions,bindings}', '[]'::jsonb)
             || jsonb_build_object('mode', 'write', 'actionKey', 'recruiter.shortlist.generate', 'featureKey', 'ai_credits'))
        ELSE cfg_after_change.cfg_after_change
      END AS new_config
    ) cfg2
    WHERE pc.plan_code = target.plan_code;

    -- Materialize entitlements for the new current revision.
    INSERT INTO public.plan_entitlements (plan_id, feature_id, is_enabled, value_numeric, value_text)
    SELECT e.plan_id, e.feature_id, e.is_enabled, e.value_numeric, e.value_text
    FROM jsonb_populate_recordset(NULL::public.plan_entitlements, entitlements) AS e
    ON CONFLICT (plan_id, feature_id) DO UPDATE SET
      is_enabled = EXCLUDED.is_enabled,
      value_numeric = EXCLUDED.value_numeric,
      value_text = EXCLUDED.value_text;
  END LOOP;
END
$switchover$;
