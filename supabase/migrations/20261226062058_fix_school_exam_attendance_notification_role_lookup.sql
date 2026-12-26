-- Preserve attendance validation and notification delivery while repairing the
-- invalid users.role reference. Roles belong to the school-scoped shadow table.
DO $migration$
DECLARE
  function_definition text;
BEGIN
  function_definition := pg_get_functiondef(
    'public.save_school_exam_attendance(uuid,uuid,uuid,jsonb)'::regprocedure
  );

  -- Already repaired databases need no further changes.
  IF position('u.role=''school_admin''' IN function_definition) > 0 THEN
    EXECUTE replace(
      function_definition,
      'u.role=''school_admin''',
      'EXISTS (
        SELECT 1 FROM public.user_roles_shadow notification_role
        WHERE notification_role.user_id = m.user_id
          AND notification_role.organization_id = m.organization_id
          AND notification_role.role_name = ''school_admin''
      )'
    );
  END IF;
END;
$migration$;
