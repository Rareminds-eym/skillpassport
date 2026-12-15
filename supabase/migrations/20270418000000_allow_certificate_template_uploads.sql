-- Custom certificate designs: admins upload designs in the admin dashboard (sp-dash-2), which saves them with the
-- service_role key. Before this, designs could only come from seed files (see 20270412030000).
--
-- The dashboard checks every design against the same safety rules SkillPassport applies when it renders one
-- (renderCertificateTemplate.ts), and SkillPassport still checks again at every render.
--
-- A saved design never changes: only its status can be updated (draft -> published -> retired, or back to published).
-- To change a design, upload a new one. DELETE stays revoked, so issued certificates keep their design.

GRANT INSERT ON public.certificate_templates TO service_role;
GRANT UPDATE (status) ON public.certificate_templates TO service_role;

COMMENT ON TABLE public.certificate_templates IS
'Certificate designs, from seed files or uploaded in the admin dashboard. A saved row never changes except its status: to change a design, add a new row, retire the old one and point its assignments at the new row.';
