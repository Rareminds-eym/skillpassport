-- WS3 phase 1 (SP): credit operations mirror into subscription_credit_operations.
-- credit_ledger remains the signed balance ledger. The 2027 metadata trio
-- (allocations / consumptions / attribution) is mirrored into one unified,
-- kind-discriminated table with full-row payloads; the trio stays the system of
-- record for existing RPCs until the rewrite slice. Guarded per-table: on a fresh
-- database the trio is created by later migrations, so only existing tables mirror.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE IF NOT EXISTS public.subscription_credit_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('allocation', 'consumption', 'attribution')),
  reference_id text,
  operation_id uuid,
  ledger_id uuid,
  payload jsonb NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $fk$
BEGIN
  IF to_regclass('public.credit_ledger') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'subscription_credit_operations_ledger_id_fkey') THEN
    EXECUTE 'ALTER TABLE public.subscription_credit_operations ADD CONSTRAINT subscription_credit_operations_ledger_id_fkey FOREIGN KEY (ledger_id) REFERENCES public.credit_ledger(id) ON DELETE RESTRICT';
  END IF;
END
$fk$;
CREATE UNIQUE INDEX IF NOT EXISTS subscription_credit_operations_allocation_idx
  ON public.subscription_credit_operations(reference_id) WHERE kind = 'allocation';
CREATE UNIQUE INDEX IF NOT EXISTS subscription_credit_operations_consumption_idx
  ON public.subscription_credit_operations(operation_id) WHERE kind = 'consumption';
CREATE UNIQUE INDEX IF NOT EXISTS subscription_credit_operations_attribution_idx
  ON public.subscription_credit_operations(operation_id, reference_id) WHERE kind = 'attribution';
REVOKE ALL ON public.subscription_credit_operations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.subscription_credit_operations TO service_role;

CREATE OR REPLACE FUNCTION public.mirror_subscription_credit_evidence()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE payload jsonb := to_jsonb(NEW);
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'subscription_credit_allocations' THEN
      INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload)
      VALUES ('allocation', payload->>'reference_id', NULL, (payload->>'ledger_id')::uuid, payload)
      ON CONFLICT DO NOTHING;
    WHEN 'subscription_credit_consumptions' THEN
      INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload)
      VALUES ('consumption', NULL, (payload->>'operation_id')::uuid, (payload->>'ledger_id')::uuid, payload)
      ON CONFLICT DO NOTHING;
    WHEN 'subscription_credit_attribution' THEN
      INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload)
      VALUES ('attribution', payload->>'reference_id', (payload->>'operation_id')::uuid, NULL, payload)
      ON CONFLICT DO NOTHING;
  END CASE;
  RETURN NEW;
END;
$$;

DO $mirror$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['subscription_credit_allocations', 'subscription_credit_consumptions', 'subscription_credit_attribution'] LOOP
    IF to_regclass('public.' || target) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS subscription_credit_operations_mirror ON public.%I', target);
    EXECUTE format('CREATE TRIGGER subscription_credit_operations_mirror AFTER INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.mirror_subscription_credit_evidence()', target);
  END LOOP;

  IF to_regclass('public.subscription_credit_allocations') IS NOT NULL THEN
    INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload, committed_at)
    SELECT 'allocation', reference_id, NULL, ledger_id, to_jsonb(t), clock_timestamp()
      FROM public.subscription_credit_allocations t ON CONFLICT DO NOTHING;
  END IF;
  IF to_regclass('public.subscription_credit_consumptions') IS NOT NULL THEN
    INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload, committed_at)
    SELECT 'consumption', NULL, operation_id, ledger_id, to_jsonb(t), clock_timestamp()
      FROM public.subscription_credit_consumptions t ON CONFLICT DO NOTHING;
  END IF;
  IF to_regclass('public.subscription_credit_attribution') IS NOT NULL THEN
    INSERT INTO public.subscription_credit_operations(kind, reference_id, operation_id, ledger_id, payload, committed_at)
    SELECT 'attribution', reference_id, operation_id, NULL, to_jsonb(t), clock_timestamp()
      FROM public.subscription_credit_attribution t ON CONFLICT DO NOTHING;
  END IF;
END
$mirror$;

REVOKE ALL ON FUNCTION public.mirror_subscription_credit_evidence() FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
