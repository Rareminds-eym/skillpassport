-- Migration: Drop the legacy public.users.role column (contract step).
-- Plan: .kiro/plans/2026-12-09_permission-based-access_plan.md (Phase G, L8)
--
-- What/Why:
--   users.role (single legacy role, retyped enum->text on 2026-06-03) has no
--   remaining readers or writers in application code after the L5 shadow
--   migration series: current-user roles come from the verified JWT,
--   cross-user lookups from public.user_roles_shadow (synced from sso-worker
--   membership_roles). The column is dropped so it cannot drift back in.
--
-- Preconditions (verify live before applying):
--   * 20261209113925_create_user_roles_shadow applied + backfilled.
--   * No dependent objects: check pg_depend for policies/views/functions
--     referencing users.role; the 20260603 RLS reconciliation removed the
--     enum-era policies, but fresh-chain recreations must be confirmed gone.
--   * Code without users.role deployed immediately after (apply in the same
--     maintenance window; old code inserting role would fail once dropped).
--
-- APPROVAL-GATED: written to disk only; apply with
--   `npx supabase migration up` after explicit approval.

-- Dependent vestigial RLS policies (verified locally 2026-12-09): both gate on
-- users.role via auth.uid() lookups. The app never authenticates to Supabase
-- Auth (SSO JWT only; anon client has auth.uid() = NULL) and Functions use
-- service_role, which bypasses RLS — same vestigial class as the 20260603
-- reconciliation. Drop explicitly before the column.
DROP POLICY IF EXISTS "Admins can view all achievements" ON public.achievements;
DROP POLICY IF EXISTS "Admins can update all achievements" ON public.achievements;

ALTER TABLE public.users DROP COLUMN IF EXISTS role;
