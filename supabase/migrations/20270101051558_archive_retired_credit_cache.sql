-- Preserve obsolete display snapshots outside the active application/API schema.
BEGIN;
CREATE SCHEMA IF NOT EXISTS ai_credit_archive;
REVOKE ALL ON SCHEMA ai_credit_archive FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER guard_credit_cache_revision ON public.user_ai_credit_accounts_cache;
DROP FUNCTION public.guard_credit_cache_revision();
ALTER TABLE public.user_ai_credit_accounts_cache SET SCHEMA ai_credit_archive;
REVOKE ALL ON TABLE ai_credit_archive.user_ai_credit_accounts_cache FROM PUBLIC,anon,authenticated,service_role;
COMMENT ON TABLE ai_credit_archive.user_ai_credit_accounts_cache IS
  'Retired display snapshots. Live credit balances are read from SSO; retained for audit only.';
COMMIT;
