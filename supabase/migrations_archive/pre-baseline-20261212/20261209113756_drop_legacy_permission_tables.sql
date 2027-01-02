-- Migration: Drop legacy app-DB permission tables with zero readers.
-- Plan: .kiro/plans/2026-12-09_permission-based-access_plan.md (Phase G, L2/L3)
--
-- What/Why:
--   * public.permissions + public.role_permissions (app DB): only read by the
--     dead `hasPermission()` helper in sp-dash/lib/supabase-rls.js, removed in
--     the same change. Zero callers verified across all apps.
--   * public.feature_keys_cache: read-only shadow whose writers were retired
--     (cron reconcile reports it unmaintained; live feature_keys reads are
--     authoritative). Zero readers verified.
--   The canonical catalog now lives in the sso-auth DB (permissions /
--   role_permissions there), seeded by 20261209090000_seed_permission_catalog.
--
-- Safety: DROP TABLE IF EXISTS. role_permissions FKs to public.roles(name);
--   dropping the dependent table does not affect roles. No application code
--   references these tables after this change set.
--
-- APPROVAL-GATED: written to disk only; apply with
--   `npx supabase migration up` after explicit approval. Before applying,
--   re-verify zero dependents with a live pg_depend / information_schema query.

DROP TABLE IF EXISTS public.role_permissions CASCADE;
DROP TABLE IF EXISTS public.permissions CASCADE;
DROP TABLE IF EXISTS public.feature_keys_cache CASCADE;

-- Legacy recruitment-permission RPCs: all callers now use JWT permissions
-- (verifyOrgPermission in functions/lib/permissions.ts). Zero app callers.
-- Dependent RLS policies below are vestigial on the same basis as the
-- 2026-06-03 reconciliation: the app authenticates via SSO JWT (never
-- Supabase Auth, so auth.uid() is always NULL here) and Functions use the
-- service_role client, which bypasses RLS. Dropping them changes no
-- effective access.
DROP POLICY IF EXISTS opportunities_insert_policy ON public.opportunities;
DROP POLICY IF EXISTS opportunities_update_policy ON public.opportunities;
DROP POLICY IF EXISTS opportunities_delete_policy ON public.opportunities;
DROP POLICY IF EXISTS requisitions_insert_policy ON public.requisitions;
DROP POLICY IF EXISTS requisitions_update_policy ON public.requisitions;
DROP POLICY IF EXISTS requisitions_delete_policy ON public.requisitions;
DROP POLICY IF EXISTS pipeline_candidates_org_isolation ON public.pipeline_candidates;
DROP POLICY IF EXISTS pipeline_candidates_insert_policy ON public.pipeline_candidates;
DROP POLICY IF EXISTS pipeline_candidates_update_policy ON public.pipeline_candidates;
DROP POLICY IF EXISTS pipeline_candidates_delete_policy ON public.pipeline_candidates;

DROP FUNCTION IF EXISTS public.has_recruitment_permission(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.get_user_recruitment_roles(uuid, uuid);
