-- Migration: Retire public.admin_users (second admin authority).
-- Plan: .kiro/plans/2026-12-09_permission-based-access_plan.md (Phase G, L7/L8)
--
-- What/Why:
--   admin_users (id -> users.id, admin_role in super_admin/platform_admin)
--   was a parallel admin authority read by sp-dash session/users/courses
--   code. Authorization now derives from sso-worker membership roles +
--   the permission catalog (see 20261209110305_create_permission_catalog).
--   This migration:
--     1. Repoints courses.educator_id (the only external FK to admin_users)
--        to public.users(id), preserving ON UPDATE CASCADE / ON DELETE SET NULL.
--        Every admin_users.id already FK-references users(id), so all valid
--        educator ids remain valid.
--     2. Drops admin_users (its self-FK granted_by goes with it).
--
-- Preconditions (verify live before applying):
--   * sp-dash code without admin_users reads deployed (session role from JWT,
--     users API consolidated) — apply in the same approved rollout step.
--   * No other dependent objects (pg_depend check for admin_users).
--
-- APPROVAL-GATED: written to disk only; apply with
--   `npx supabase migration up` after explicit approval.

ALTER TABLE public.courses
  DROP CONSTRAINT IF EXISTS courses_educator_id_fkey;

-- Null out educator ids with no users row (verified necessary on the local DB
-- 2026-12-09: legacy values exist that never had a users record — the app
-- already nullified these on write). Without this the FK addition fails.
UPDATE public.courses
SET educator_id = NULL
WHERE educator_id IS NOT NULL
  AND educator_id NOT IN (SELECT id FROM public.users);

ALTER TABLE public.courses
  ADD CONSTRAINT courses_educator_id_fkey
  FOREIGN KEY (educator_id) REFERENCES public.users(id)
  ON UPDATE CASCADE ON DELETE SET NULL;

DROP TABLE IF EXISTS public.admin_users CASCADE;
