-- WS3: retire the subscription read cache. Readers now use live owner reads
-- (functions/lib/subscriptions/read-cache.ts), so the cache tables, RPCs, and
-- sync triggers are dropped. Guarded: on a fresh database the read-cache schema
-- is created by a later migration; this is a no-op there.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

DO $retire$
BEGIN
  IF to_regclass('public.subscription_read_cache') IS NULL
     AND to_regclass('public.subscription_read_cache_generations') IS NULL THEN
    RETURN;
  END IF;

  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.plans_cache';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.subscription_plan_projections';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.features';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.subscription_cache';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.subscription_cache';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.users';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.users';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.organization_members';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.organization_members';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.organizations';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.organizations';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.license_assignments';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.license_assignments';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_sync ON public.learners';
  EXECUTE 'DROP TRIGGER IF EXISTS subscription_read_cache_truncate ON public.learners';

  DROP FUNCTION IF EXISTS public.read_subscription_read_cache(uuid, uuid, uuid, text);
  DROP FUNCTION IF EXISTS public.write_subscription_read_cache(uuid, uuid, uuid, text, uuid, jsonb);
  DROP FUNCTION IF EXISTS public.invalidate_subscription_read_cache(uuid, uuid);
  DROP FUNCTION IF EXISTS public.invalidate_subscription_read_cache_on_sync();
  DROP FUNCTION IF EXISTS public.invalidate_subscription_read_cache_for_subject();

  DROP TABLE IF EXISTS public.subscription_read_cache;
  DROP TABLE IF EXISTS public.subscription_read_cache_generations;
END
$retire$;

COMMIT;
