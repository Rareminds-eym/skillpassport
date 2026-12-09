-- WS3 cleanup (SkillPassport side): drop dead objects verified unused in code.
-- - mark_promo_rejection_notified(uuid): zero callers in functions/src.
-- - unlock_subscription_candidate_contact 4-arg overload: live caller uses the 5-arg
--   overload with p_authorization (functions/shared/lib/subscription-access.ts).
-- - subscription_plans_backup / addon_discount_codes: zero code references.
-- - institution_pricing_tiers: zero code references; event_registrations.learner_tier_id
--   FK is dropped (column kept as plain uuid for existing rows/API shape).
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DROP FUNCTION IF EXISTS public.mark_promo_rejection_notified(uuid);
DROP FUNCTION IF EXISTS public.unlock_subscription_candidate_contact(uuid, uuid, uuid, jsonb);

ALTER TABLE public.event_registrations
  DROP CONSTRAINT IF EXISTS event_registrations_learner_tier_id_fkey;

DROP TABLE IF EXISTS public.subscription_plans_backup;
DROP TABLE IF EXISTS public.addon_discount_codes;
DROP TABLE IF EXISTS public.institution_pricing_tiers;

COMMIT;
