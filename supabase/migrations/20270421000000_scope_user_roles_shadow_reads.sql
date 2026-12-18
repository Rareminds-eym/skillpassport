-- Anonymous clients must not enumerate the role map. Signed-in clients may
-- inspect only their own roles; trusted service lookups and sync retain access.
REVOKE ALL PRIVILEGES ON TABLE public.user_roles_shadow FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_roles_shadow TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_roles_shadow TO service_role;

ALTER TABLE public.user_roles_shadow ENABLE ROW LEVEL SECURITY;

CREATE POLICY user_roles_shadow_select_own
  ON public.user_roles_shadow
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));
