-- school_educators.teacher_id is globally UNIQUE, but generate_teacher_id()
-- numbered IDs per school while prefixing them with only the first three
-- letters of the school name. Two schools sharing a prefix (e.g. "St. Mary's"
-- and "St. John's") therefore generated the same "STX-T-0001" and the second
-- school could not onboard its first teacher.
--
-- Number IDs per prefix (the scope of the uniqueness constraint) and serialize
-- generation for a prefix so concurrent inserts cannot pick the same number.
CREATE OR REPLACE FUNCTION public.generate_teacher_id() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  school_code VARCHAR(10);
  id_prefix TEXT;
  next_number INTEGER;
BEGIN
  SELECT COALESCE(UPPER(SUBSTRING(name FROM 1 FOR 3)), 'SCH')
  INTO school_code
  FROM public.organizations
  WHERE id = NEW.school_id AND organization_type = 'school';

  id_prefix := school_code || '-T-';
  PERFORM pg_advisory_xact_lock(hashtext('school_educators.teacher_id:' || id_prefix));

  SELECT COALESCE(MAX(CAST(SUBSTRING(teacher_id FROM '[0-9]+$') AS INTEGER)), 0) + 1
  INTO next_number
  FROM public.school_educators
  WHERE left(teacher_id, length(id_prefix)) = id_prefix;

  NEW.teacher_id := id_prefix || LPAD(next_number::TEXT, 4, '0');
  RETURN NEW;
END;
$$;
