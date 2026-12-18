-- Role checks must not trust role records writable by public database clients.
-- Preserve read access; only the trusted service backend may synchronize roles.
REVOKE ALL PRIVILEGES ON TABLE public.user_roles_shadow FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_roles_shadow TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_roles_shadow TO service_role;
