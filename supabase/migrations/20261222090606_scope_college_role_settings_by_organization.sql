-- College role settings were one global matrix: any college admin's save rewrote it for
-- every college. Each organization now owns its rows. Existing rows keep a NULL
-- organization_id and are no longer read, so every college starts with empty settings
-- (owner decision); they stay in place so this change can be reverted.
ALTER TABLE public.college_role_module_permissions
  ADD COLUMN organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE;
ALTER TABLE public.college_role_scope_rules
  ADD COLUMN organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE;

ALTER TABLE public.college_role_module_permissions
  DROP CONSTRAINT college_role_module_permissions_role_code_module_permission_key,
  ADD CONSTRAINT college_role_module_permissions_org_role_module_permission_key
    UNIQUE (organization_id, role_code, module_id, permission_id);
ALTER TABLE public.college_role_scope_rules
  DROP CONSTRAINT college_role_scope_rules_role_code_scope_type_scope_value_key,
  ADD CONSTRAINT college_role_scope_rules_org_role_scope_key
    UNIQUE (organization_id, role_code, scope_type, scope_value);

-- Default settings, copied into every college so each one starts with an editable set
-- (owner decision): college admins get every permission on the admin modules, college
-- educators view on the educator modules plus edit on Classroom Management. Rows are
-- matched by name against the existing catalog, so an environment without that catalog
-- gets nothing rather than an error, and existing rows are never overwritten.
CREATE OR REPLACE FUNCTION public.copy_default_college_role_settings(p_organization_id uuid)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  INSERT INTO public.college_role_module_permissions (organization_id, role_code, module_id, permission_id)
  SELECT p_organization_id, d.role_code, m.id, p.id
  FROM (VALUES
    ('college_admin', 'Dashboard', NULL), ('college_admin', 'Learners', NULL),
    ('college_admin', 'Departments & Faculty', NULL), ('college_admin', 'Academics', NULL),
    ('college_admin', 'Examinations', NULL), ('college_admin', 'Placements & Skills', NULL),
    ('college_admin', 'Operations', NULL), ('college_admin', 'Administration', NULL),
    ('college_admin', 'Settings', NULL),
    ('college_educator', 'Dashboard', 'view'), ('college_educator', 'Teaching Intelligence', 'view'),
    ('college_educator', 'Courses', 'view'), ('college_educator', 'Classroom Management', 'view'),
    ('college_educator', 'Classroom Management', 'edit'), ('college_educator', 'Learning & Evaluation', 'view'),
    ('college_educator', 'Skill & Co-Curriculm', 'view'), ('college_educator', 'Digital Portfolio', 'view'),
    ('college_educator', 'Analytics', 'view'), ('college_educator', 'Reports', 'view'),
    ('college_educator', 'Media Manager', 'view'), ('college_educator', 'Communication', 'view'),
    ('college_educator', 'Settings', 'view')
  ) AS d(role_code, module_name, permission_name)
  JOIN public.school_internal_roles r ON r.code = d.role_code
  JOIN public.college_setting_modules m ON m.module_name = d.module_name AND m.is_active IS NOT FALSE
  JOIN public.college_setting_permissions p ON p.permission_name = coalesce(d.permission_name, p.permission_name)
  ON CONFLICT ON CONSTRAINT college_role_module_permissions_org_role_module_permission_key DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION public.copy_default_college_role_settings_trigger()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.organization_type = 'college'
     AND (TG_OP = 'INSERT' OR OLD.organization_type IS DISTINCT FROM NEW.organization_type) THEN
    PERFORM public.copy_default_college_role_settings(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER copy_default_college_role_settings
  AFTER INSERT OR UPDATE OF organization_type ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.copy_default_college_role_settings_trigger();

REVOKE ALL ON FUNCTION public.copy_default_college_role_settings(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.copy_default_college_role_settings_trigger() FROM PUBLIC, anon, authenticated;

-- Existing colleges get the same copy.
SELECT public.copy_default_college_role_settings(id) FROM public.organizations WHERE organization_type = 'college';
