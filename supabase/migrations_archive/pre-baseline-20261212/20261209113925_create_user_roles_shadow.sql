-- Migration: Create user_roles_shadow (per-org SSO role rows).
-- Plan: .kiro/plans/2026-12-09_permission-based-access_plan.md (Phase G, L5)
--
-- What/Why:
--   public.users.role is a legacy single-role column still read by ~20
--   Functions sites (cross-user role filters/lookups that cannot use the
--   caller's JWT). The sso-worker membership_roles is the authority; this
--   table is its read-only shadow in the app DB, synced from membership
--   sync events (sync-service) and login healing (heal-user), keyed per
--   organization so multi-org users keep each org's roles distinct:
--     user_roles_shadow(user_id, organization_id, role_name)
--   Queries needing "the user's role" read the union for their org, or the
--   union across orgs where the old single column was org-agnostic.
--
-- Backfill: one row per user from the current users.role (org =
--   users."organizationId", skipped when null) so reads can switch before
--   the column is dropped in the contract step. Rows are replaced per
--   (user, org) on every membership sync event.
--
-- Compatibility: Expand only. No existing table/column changed.
--
-- APPROVAL-GATED: written to disk only; apply with
--   `npx supabase migration up` after explicit approval.

CREATE TABLE public.user_roles_shadow (
  user_id         UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
  role_name       TEXT NOT NULL,
  synced_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, organization_id, role_name)
);

COMMENT ON TABLE public.user_roles_shadow IS
  'Read-only shadow of sso-worker membership_roles, per (user, org, role). Synced via membership sync events + heal-user. Replaces users.role reads. NOT an authorization source for the caller (JWT is); used for cross-user role lookups/filters.';

CREATE INDEX user_roles_shadow_role_idx
  ON public.user_roles_shadow (role_name, organization_id);

CREATE INDEX user_roles_shadow_org_idx
  ON public.user_roles_shadow (organization_id);

GRANT ALL ON TABLE public.user_roles_shadow TO anon;
GRANT ALL ON TABLE public.user_roles_shadow TO authenticated;
GRANT ALL ON TABLE public.user_roles_shadow TO service_role;

-- Backfill from the legacy single role so existing reads keep working
-- identically from the moment this lands.
INSERT INTO public.user_roles_shadow (user_id, organization_id, role_name)
SELECT u.id, u."organizationId", u.role::text
FROM public.users u
WHERE u.role IS NOT NULL AND u."organizationId" IS NOT NULL
ON CONFLICT DO NOTHING;
