-- WS3 slice 20: drop shadow FK constraints + pure shadow helper functions.
-- Constraint-only drops: dependent rows (license pools/assignments, entitlements,
-- invitations, migrations) are preserved; only referential enforcement against the
-- retiring shadow tables is removed. Table drops follow once the seat-capacity
-- triggers/RPCs that still read subscription_cache are redesigned (next slice).
-- Guarded: every statement is a no-op when its target is already absent.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $retire$
BEGIN
  -- FKs into subscription_cache (all ON DELETE CASCADE except migrations)
  IF to_regclass('public.license_assignments') IS NOT NULL THEN
    ALTER TABLE public.license_assignments DROP CONSTRAINT IF EXISTS license_assignments_org_sub_id_fkey;
  END IF;
  IF to_regclass('public.license_pools') IS NOT NULL THEN
    ALTER TABLE public.license_pools DROP CONSTRAINT IF EXISTS license_pools_org_sub_id_fkey;
  END IF;
  IF to_regclass('public.user_entitlements') IS NOT NULL THEN
    ALTER TABLE public.user_entitlements DROP CONSTRAINT IF EXISTS user_entitlements_org_sub_id_fkey;
  END IF;
  IF to_regclass('public.subscription_migrations') IS NOT NULL THEN
    ALTER TABLE public.subscription_migrations DROP CONSTRAINT IF EXISTS subscription_migrations_old_subscription_id_fkey;
  END IF;
  -- FKs into plans_cache
  IF to_regclass('public.plan_entitlements') IS NOT NULL THEN
    ALTER TABLE public.plan_entitlements DROP CONSTRAINT IF EXISTS plan_entitlements_plan_id_fkey;
  END IF;
  IF to_regclass('public.organization_invitations') IS NOT NULL THEN
    ALTER TABLE public.organization_invitations DROP CONSTRAINT IF EXISTS organization_invitations_plans_cache_fkey;
  END IF;
  IF to_regclass('public.plans_cache') IS NOT NULL THEN
    ALTER TABLE public.plans_cache DROP CONSTRAINT IF EXISTS plans_cache_parent_plan_id_fkey;
  END IF;
  -- FK out of subscription_cache into users_shadow
  IF to_regclass('public.subscription_cache') IS NOT NULL THEN
    ALTER TABLE public.subscription_cache DROP CONSTRAINT IF EXISTS subscription_cache_user_id_fkey;
  END IF;

  -- Pure shadow helper functions (no live callers after slice 19):
  -- snapshot-order guard, stale-scan helper, feature-catalog refresher.
  IF to_regprocedure('public.get_stale_subscriptions(integer)') IS NOT NULL THEN
    DROP FUNCTION public.get_stale_subscriptions(integer);
  END IF;
  IF to_regprocedure('public.refresh_feature_keys_cache(jsonb)') IS NOT NULL THEN
    DROP FUNCTION public.refresh_feature_keys_cache(jsonb);
  END IF;
  IF to_regclass('public.subscription_cache') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS guard_subscription_cache_snapshot_order ON public.subscription_cache;
  END IF;
  IF to_regprocedure('public.guard_subscription_cache_snapshot_order()') IS NOT NULL THEN
    DROP FUNCTION public.guard_subscription_cache_snapshot_order();
  END IF;
END
$retire$;

COMMIT;
