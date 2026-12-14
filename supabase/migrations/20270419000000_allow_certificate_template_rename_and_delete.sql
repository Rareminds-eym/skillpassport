-- Custom certificate designs, part 2: admins can rename and delete designs in the admin dashboard (sp-dash-2).
--
-- Rename: only the name column. A design's HTML, size and labels still never change.
-- Delete: the foreign keys keep this safe. A design that certificate rules or issued certificates point to
-- cannot be deleted (ON DELETE RESTRICT); the dashboard then hides it (status 'retired') instead, so issued
-- certificates keep their design reference. Learners view issued certificates from their saved image, not the design.

GRANT UPDATE (name) ON public.certificate_templates TO service_role;
GRANT DELETE ON public.certificate_templates TO service_role;

COMMENT ON TABLE public.certificate_templates IS
'Certificate designs, from seed files or uploaded in the admin dashboard. A saved row never changes except its name and status. Retired = deleted in the dashboard but still referenced by issued certificates.';
