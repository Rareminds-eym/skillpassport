-- WS3 slice 21 (SP): narrow contracted-capacity snapshot replacing
-- subscription_cache.seat_count reads in seat triggers/RPCs. SSO remains the
-- source of truth; this table holds only the enforcement snapshot refreshed via
-- the service-binding RPC (getServiceSubscriptionCapacity). Backfilled from the
-- retiring shadow for continuity; writers must refresh on capacity changes.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE IF NOT EXISTS public.subscription_capacity_snapshots (
  subscription_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  user_id uuid,
  status text NOT NULL,
  is_organization_subscription boolean NOT NULL DEFAULT true,
  seat_count integer,
  assigned_seats integer NOT NULL DEFAULT 0,
  plan_id uuid,
  plan_revision_id uuid,
  product_id uuid,
  subscription_start_date timestamptz,
  subscription_end_date timestamptz,
  billing_cycle text,
  lifecycle_version integer,
  synced_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS subscription_capacity_snapshots_org_idx
  ON public.subscription_capacity_snapshots(organization_id);

DO $backfill$
BEGIN
  IF to_regclass('public.subscription_cache') IS NULL THEN
    RETURN;
  END IF;
  -- Fresh chains: later migrations add cache columns after this wave's filename
  -- position. Defer the backfill to the final corrective migration in that case.
  IF (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'subscription_cache'
         AND column_name IN ('id','organization_id','user_id','status','is_organization_subscription',
           'seat_count','assigned_seats','plan_id','plan_revision_id','product_id',
           'subscription_start_date','subscription_end_date','billing_cycle')) < 13 THEN
    RETURN;
  END IF;
  INSERT INTO public.subscription_capacity_snapshots(
    subscription_id, organization_id, user_id, status, is_organization_subscription,
    seat_count, assigned_seats, plan_id, plan_revision_id, product_id,
    subscription_start_date, subscription_end_date, billing_cycle, synced_at)
  SELECT id, organization_id, user_id, status,
         COALESCE(is_organization_subscription, true),
         seat_count, COALESCE(assigned_seats, 0), plan_id, plan_revision_id,
         CASE WHEN product_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN product_id::uuid END,
         subscription_start_date, subscription_end_date, billing_cycle, clock_timestamp()
    FROM public.subscription_cache
   WHERE organization_id IS NOT NULL AND COALESCE(is_organization_subscription, true) = true
  ON CONFLICT (subscription_id) DO NOTHING;
END
$backfill$;

REVOKE ALL ON public.subscription_capacity_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.subscription_capacity_snapshots TO service_role;

COMMIT;
