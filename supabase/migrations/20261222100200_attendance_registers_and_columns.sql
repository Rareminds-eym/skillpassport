-- Attendance PRD v1.2, step M3: school registers, new columns on existing tables, triggers.
-- All changes are additive. Existing rows stay valid (new columns are nullable or backfilled).
--
-- PART 1 of 3: the attendance_registers table.
-- A school register is one class on one date in one unit (PRD 8.1): a period (has slot_id),
-- a whole day (no slot, no part) or an AM or PM half (has session_part).
-- PART 2 (columns on existing tables) and PART 3 (triggers) are added below in later edits.

CREATE TABLE IF NOT EXISTS public.attendance_registers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  class_id uuid NOT NULL REFERENCES public.school_classes(id),
  attendance_unit text NOT NULL,
  slot_id uuid REFERENCES public.timetable_slots(id) ON DELETE RESTRICT,
  session_part text,
  register_date date NOT NULL,
  assigned_educator_id uuid REFERENCES public.school_educators(id),
  actual_educator_id uuid REFERENCES public.school_educators(id),
  state text NOT NULL DEFAULT 'scheduled',
  draft_marks jsonb,
  locked_at timestamptz,
  cancelled_by uuid REFERENCES public.users(id),
  cancelled_reason text,
  policy_id uuid REFERENCES public.attendance_policies(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attendance_registers_unit_check
    CHECK (attendance_unit IN ('period', 'daily', 'am_pm')),
  CONSTRAINT attendance_registers_part_check
    CHECK (session_part IS NULL OR session_part IN ('am', 'pm')),
  CONSTRAINT attendance_registers_state_check
    CHECK (state IN ('scheduled', 'open', 'draft', 'submitted', 'locked', 'revised', 'cancelled')),
  -- period needs a slot and no part; daily has neither; am_pm needs a part and no slot.
  CONSTRAINT attendance_registers_unit_shape
    CHECK (
      (attendance_unit = 'period' AND slot_id IS NOT NULL AND session_part IS NULL)
      OR (attendance_unit = 'daily' AND slot_id IS NULL AND session_part IS NULL)
      OR (attendance_unit = 'am_pm' AND slot_id IS NULL AND session_part IS NOT NULL)
    ),
  -- A cancelled register always says who cancelled it and why (PRD 8.3).
  CONSTRAINT attendance_registers_cancel_needs_reason
    CHECK (state <> 'cancelled' OR (cancelled_by IS NOT NULL AND cancelled_reason IS NOT NULL)),
  -- One register per class, slot, part and date. NULLS NOT DISTINCT makes two daily registers
  -- (both slot and part empty) clash. Needs PostgreSQL 15 or later: supabase/config.toml says 17.
  -- Production version was not checked. On an older version, replace with three partial unique indexes.
  CONSTRAINT attendance_registers_one_per_unit
    UNIQUE NULLS NOT DISTINCT (class_id, slot_id, session_part, register_date)
);

COMMENT ON TABLE public.attendance_registers IS
  'School attendance register: one class, date and unit (period, daily or am_pm). Registers of different units may coexist and are never added together (PRD 7.2, 8.1).';

CREATE INDEX IF NOT EXISTS attendance_registers_school_date
  ON public.attendance_registers (school_id, register_date, state);
CREATE INDEX IF NOT EXISTS attendance_registers_educator_date
  ON public.attendance_registers (assigned_educator_id, register_date);

CREATE OR REPLACE TRIGGER attendance_registers_set_updated_at
  BEFORE UPDATE ON public.attendance_registers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Access is through the API service client only (see attendance_policies for the same reasoning).
ALTER TABLE public.attendance_registers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.attendance_registers FROM PUBLIC;
REVOKE ALL ON TABLE public.attendance_registers FROM anon;
REVOKE ALL ON TABLE public.attendance_registers FROM authenticated;
GRANT ALL ON TABLE public.attendance_registers TO service_role;

-- PART 2 of 3: new columns on existing tables.

-- School marks point to their register. Nullable: old rows have no register and stay "legacy"
-- (excluded from official numbers until history is reconciled, PRD FR-08).
-- Required because daily and AM/PM marks have no slot, so the existing unique key
-- (learner_id, date, slot_id) cannot stop duplicates for them.
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS register_id uuid REFERENCES public.attendance_registers(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS attendance_records_register_learner_key
  ON public.attendance_records (register_id, learner_id) WHERE register_id IS NOT NULL;

-- College sessions get a lifecycle state next to the existing status (status is left unchanged:
-- many places read 'completed'). The sync trigger in part 3 keeps the two in step.
ALTER TABLE public.college_attendance_sessions
  ADD COLUMN IF NOT EXISTS state text,
  ADD COLUMN IF NOT EXISTS draft_marks jsonb,
  ADD COLUMN IF NOT EXISTS policy_id uuid REFERENCES public.attendance_policies(id),
  ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES public.users(id),
  ADD COLUMN IF NOT EXISTS cancelled_reason text;

-- Backfill state for existing sessions. This runs BEFORE the sync trigger exists (part 3),
-- so it changes only state and never rewrites status.
-- Order: cancelled first, then a set locked_at, then the status mapping.
-- Check after running: SELECT count(*) FROM public.college_attendance_sessions
--   WHERE locked_at IS NOT NULL AND status IS DISTINCT FROM 'completed';
-- Those rows become state 'locked' by the rule below; review them if the count is not zero.
UPDATE public.college_attendance_sessions
SET state = CASE
  WHEN status = 'cancelled' THEN 'cancelled'
  WHEN locked_at IS NOT NULL THEN 'locked'
  WHEN status = 'completed' THEN 'submitted'
  WHEN status = 'ongoing' THEN 'open'
  ELSE 'scheduled'
END
WHERE state IS NULL;

ALTER TABLE public.college_attendance_sessions ALTER COLUMN state SET NOT NULL;
-- No default on purpose: the part 3 trigger fills state from status when an insert leaves it empty,
-- which is how the existing create-session code keeps working.
ALTER TABLE public.college_attendance_sessions
  ADD CONSTRAINT college_attendance_sessions_state_check
  CHECK (state IN ('scheduled', 'open', 'draft', 'submitted', 'locked', 'revised', 'cancelled'));

-- Dated educator assignment (PRD 8.1). Null means open-ended, so every existing row stays valid.
ALTER TABLE public.school_educator_class_assignments
  ADD COLUMN IF NOT EXISTS valid_from date,
  ADD COLUMN IF NOT EXISTS valid_to date;

-- Learner enrollment end date (PRD 8.2). Null means still enrolled.
ALTER TABLE public.learner_enrollments
  ADD COLUMN IF NOT EXISTS enrollment_end_date date;

-- PART 3 of 3: triggers.

-- 1) Keep college_attendance_sessions.state and .status in step for EVERY writer, including the four
--    database functions that set status directly (external_educator_action, external_educator_combined_action,
--    import_college_attendance_records, import_training_attendance_records). Those functions are unchanged.
--    Rule 1: if state is set (insert) or changed (update), status is derived from state.
--    Rule 2: otherwise state is derived from status, keeping a finer state that already fits
--            (completed keeps submitted/locked/revised, ongoing keeps draft).
--    Rule 3: locked_at going from empty to a value on a submitted session makes it locked.
--    State wins if both change in one statement. status 'cancelled' maps straight to state 'cancelled'.
CREATE OR REPLACE FUNCTION public.sync_college_session_state()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  state_given boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    state_given := NEW.state IS NOT NULL;
  ELSE
    state_given := NEW.state IS DISTINCT FROM OLD.state;
  END IF;

  IF state_given THEN
    NEW.status := CASE NEW.state
      WHEN 'scheduled' THEN 'scheduled'
      WHEN 'open' THEN 'ongoing'
      WHEN 'draft' THEN 'ongoing'
      WHEN 'submitted' THEN 'completed'
      WHEN 'locked' THEN 'completed'
      WHEN 'revised' THEN 'completed'
      WHEN 'cancelled' THEN 'cancelled'
    END;
  ELSE
    NEW.state := CASE
      WHEN NEW.status = 'cancelled' THEN 'cancelled'
      WHEN NEW.status = 'completed' THEN
        CASE WHEN NEW.state IN ('submitted', 'locked', 'revised') THEN NEW.state ELSE 'submitted' END
      WHEN NEW.status = 'ongoing' THEN
        CASE WHEN NEW.state = 'draft' THEN 'draft' ELSE 'open' END
      ELSE 'scheduled'
    END;
    IF TG_OP = 'UPDATE' AND OLD.locked_at IS NULL AND NEW.locked_at IS NOT NULL AND NEW.state = 'submitted' THEN
      NEW.state := 'locked';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Trigger order is alphabetical by name. This name sorts before guard_combined_session_changes on purpose:
-- a cancel written as state = 'cancelled' must reach that guard as a status change, so combined
-- sessions are still blocked from being cancelled one by one.
CREATE OR REPLACE TRIGGER college_session_state_sync
  BEFORE INSERT OR UPDATE ON public.college_attendance_sessions
  FOR EACH ROW EXECUTE FUNCTION public.sync_college_session_state();

-- 2) Delete guard (PRD 8.3, 13: accepted attendance history is not deleted).
--    A college session or a school register can be deleted only while it is scheduled and has no marks.
--    Everything else is cancelled with a reason and actor. Covers every delete path, including SQL.
--    Note: this also stops an organization delete from cascading into non-scheduled sessions or registers.
CREATE OR REPLACE FUNCTION public.guard_attendance_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  has_marks boolean;
BEGIN
  IF TG_TABLE_NAME = 'college_attendance_sessions' THEN
    SELECT EXISTS (SELECT 1 FROM public.college_attendance_records WHERE session_id = OLD.id) INTO has_marks;
  ELSE
    SELECT EXISTS (SELECT 1 FROM public.attendance_records WHERE register_id = OLD.id) INTO has_marks;
  END IF;

  IF OLD.state <> 'scheduled' OR has_marks THEN
    RAISE EXCEPTION 'INVALID_STATE: only a scheduled % with no marks can be deleted; cancel it instead', TG_TABLE_NAME
      USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END;
$$;

CREATE OR REPLACE TRIGGER college_attendance_sessions_delete_guard
  BEFORE DELETE ON public.college_attendance_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_attendance_delete();

CREATE OR REPLACE TRIGGER attendance_registers_delete_guard
  BEFORE DELETE ON public.attendance_registers
  FOR EACH ROW EXECUTE FUNCTION public.guard_attendance_delete();
