-- WS3 slice 19: retire the DB-side career_ai entitlement trigger driven by the
-- subscription_cache shadow. Gen2 plan grants are now the authority for career_ai;
-- this trigger only maintained legacy user_entitlements rows (add-on composition is
-- still read from user_entitlements and is untouched). Historical plan-granted rows
-- are intentionally not deleted here; they expire by their own end_date/status.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $retire$
BEGIN
  IF to_regclass('public.subscription_cache') IS NULL THEN
    RETURN;
  END IF;

  DROP TRIGGER IF EXISTS trg_sync_career_ai_entitlement ON public.subscription_cache;

  IF to_regprocedure('public.trg_sync_career_ai_entitlement()') IS NOT NULL THEN
    DROP FUNCTION public.trg_sync_career_ai_entitlement();
  END IF;
  IF to_regprocedure('public.sync_career_ai_entitlement_for_user(uuid)') IS NOT NULL THEN
    DROP FUNCTION public.sync_career_ai_entitlement_for_user(uuid);
  END IF;
  IF to_regprocedure('public.deactivate_plan_granted_career_ai(uuid)') IS NOT NULL THEN
    DROP FUNCTION public.deactivate_plan_granted_career_ai(uuid);
  END IF;
END
$retire$;

COMMIT;
