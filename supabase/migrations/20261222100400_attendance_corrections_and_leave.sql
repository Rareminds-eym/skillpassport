-- Attendance PRD v1.2, step M5: corrections (with revision history), learner leave requests, decision_code.
-- Needs M2 (nothing here points to it) and M3 (registers are not referenced, but records are).
-- decision_code is free text until the PRD approves the decision codes (D-04).

-- 1) decision_code on both record tables. Nullable: nothing is assumed (PRD 7.3).
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS decision_code text;
ALTER TABLE public.college_attendance_records
  ADD COLUMN IF NOT EXISTS decision_code text;

-- 2) Corrections. Also the revision history: old and new values are kept forever (PRD 8.3, 13).
CREATE TABLE IF NOT EXISTS public.attendance_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_record_id uuid REFERENCES public.attendance_records(id) ON DELETE RESTRICT,
  college_record_id uuid REFERENCES public.college_attendance_records(id) ON DELETE RESTRICT,
  old_status text,
  new_status text,
  old_decision text,
  new_decision text,
  reason text NOT NULL,
  evidence_ref text,
  requested_by uuid NOT NULL REFERENCES public.users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  approver_id uuid REFERENCES public.users(id),
  decided_at timestamptz,
  status text NOT NULL DEFAULT 'pending',
  CONSTRAINT attendance_corrections_one_record
    CHECK ((school_record_id IS NOT NULL) <> (college_record_id IS NOT NULL)),
  CONSTRAINT attendance_corrections_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'applied')),
  CONSTRAINT attendance_corrections_status_values
    CHECK (
      (old_status IS NULL OR old_status IN ('present', 'absent', 'late', 'excused'))
      AND (new_status IS NULL OR new_status IN ('present', 'absent', 'late', 'excused'))
    ),
  CONSTRAINT attendance_corrections_reason_not_blank
    CHECK (btrim(reason) <> ''),
  -- Nobody approves their own request.
  CONSTRAINT attendance_corrections_no_self_approval
    CHECK (approver_id IS NULL OR approver_id <> requested_by),
  -- A decided correction always says who decided and when.
  CONSTRAINT attendance_corrections_decided_has_approver
    CHECK (status = 'pending' OR (approver_id IS NOT NULL AND decided_at IS NOT NULL))
);

COMMENT ON TABLE public.attendance_corrections IS
  'Correction requests and revision history for attendance records. Old and new values are never edited after a decision and rows are never deleted (PRD v1.2 8.3, 13).';

CREATE INDEX IF NOT EXISTS attendance_corrections_school_record
  ON public.attendance_corrections (school_record_id) WHERE school_record_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS attendance_corrections_college_record
  ON public.attendance_corrections (college_record_id) WHERE college_record_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS attendance_corrections_status
  ON public.attendance_corrections (status);
-- Only one request per record can wait for a decision, even when two arrive at the same moment.
CREATE UNIQUE INDEX IF NOT EXISTS attendance_corrections_one_pending_school
  ON public.attendance_corrections (school_record_id) WHERE school_record_id IS NOT NULL AND status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS attendance_corrections_one_pending_college
  ON public.attendance_corrections (college_record_id) WHERE college_record_id IS NOT NULL AND status = 'pending';

-- After a decision the content of a correction cannot change. Only status may still move
-- (for example approved -> applied), and that is controlled by the decide/apply functions.
CREATE OR REPLACE FUNCTION public.guard_attendance_correction_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'INVALID_STATE: attendance corrections are never deleted' USING ERRCODE = '55000';
  END IF;
  IF OLD.decided_at IS NOT NULL AND (
       NEW.school_record_id IS DISTINCT FROM OLD.school_record_id
    OR NEW.college_record_id IS DISTINCT FROM OLD.college_record_id
    OR NEW.old_status IS DISTINCT FROM OLD.old_status
    OR NEW.new_status IS DISTINCT FROM OLD.new_status
    OR NEW.old_decision IS DISTINCT FROM OLD.old_decision
    OR NEW.new_decision IS DISTINCT FROM OLD.new_decision
    OR NEW.reason IS DISTINCT FROM OLD.reason
    OR NEW.evidence_ref IS DISTINCT FROM OLD.evidence_ref
    OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
    OR NEW.requested_at IS DISTINCT FROM OLD.requested_at
    OR NEW.approver_id IS DISTINCT FROM OLD.approver_id
    OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE: a decided correction cannot be edited' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER attendance_corrections_guard
  BEFORE UPDATE OR DELETE ON public.attendance_corrections
  FOR EACH ROW EXECUTE FUNCTION public.guard_attendance_correction_change();

-- Needed by the leave overlap rule below (equality on a uuid together with a date range).
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- 3) Learner leave requests. Leave changes credit or exemption, never the factual mark (PRD 7.3).
CREATE TABLE IF NOT EXISTS public.attendance_leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  college_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  learner_id uuid NOT NULL REFERENCES public.learners(id),
  requested_by uuid NOT NULL REFERENCES public.users(id),
  from_date date NOT NULL,
  to_date date NOT NULL,
  reason text,
  evidence_ref text,
  status text NOT NULL DEFAULT 'pending',
  approver_id uuid REFERENCES public.users(id),
  decided_at timestamptz,
  decision_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  withdrawn_by uuid REFERENCES public.users(id),
  CONSTRAINT attendance_leave_one_institution
    CHECK ((school_id IS NOT NULL) <> (college_id IS NOT NULL)),
  CONSTRAINT attendance_leave_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  CONSTRAINT attendance_leave_dates_check
    CHECK (to_date >= from_date),
  -- Nobody approves their own request.
  CONSTRAINT attendance_leave_no_self_approval
    CHECK (approver_id IS NULL OR approver_id <> requested_by),
  -- An approved or rejected request always says who decided and when.
  CONSTRAINT attendance_leave_decided_has_approver
    CHECK (status IN ('pending', 'withdrawn') OR (approver_id IS NOT NULL AND decided_at IS NOT NULL)),
  -- A withdrawn request always says who withdrew it and when; no other status carries those two values.
  CONSTRAINT attendance_leave_withdrawn_has_actor
    CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL)
           AND (status = 'withdrawn' OR (withdrawn_at IS NULL AND withdrawn_by IS NULL))),
  -- One learner cannot have two live requests (pending or approved) that share a day. Rejected and
  -- withdrawn requests do not count. The API checks first and words the message; this closes the race.
  CONSTRAINT attendance_leave_no_overlap
    EXCLUDE USING gist (learner_id WITH =, daterange(from_date, to_date, '[]') WITH &&)
    WHERE (status IN ('pending', 'approved'))
);

COMMENT ON TABLE public.attendance_leave_requests IS
  'Learner leave requests. Approval can set decision_code on held units; the factual attendance status is never changed (PRD v1.2 7.3).';
COMMENT ON COLUMN public.attendance_leave_requests.decision_code IS
  'Free text until the PRD approves decision codes (D-04). Null means no credit change.';

CREATE INDEX IF NOT EXISTS attendance_leave_learner_dates
  ON public.attendance_leave_requests (learner_id, from_date, to_date);
CREATE INDEX IF NOT EXISTS attendance_leave_school_status
  ON public.attendance_leave_requests (school_id, status) WHERE school_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS attendance_leave_college_status
  ON public.attendance_leave_requests (college_id, status) WHERE college_id IS NOT NULL;

-- Leave history is never deleted or rewritten (PRD v1.2 section 13, Auditability). While a request is pending only its
-- status may move (to approved, rejected or withdrawn, together with the decision or withdrawal values). After a
-- decision or a withdrawal nothing on the row can change. The decide function and the withdraw actions still work.
CREATE OR REPLACE FUNCTION public.guard_attendance_leave_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'INVALID_STATE: attendance leave requests are never deleted' USING ERRCODE = '55000';
  END IF;
  IF OLD.status <> 'pending' THEN
    IF to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
      RAISE EXCEPTION 'INVALID_STATE: a decided or withdrawn leave request cannot be edited' USING ERRCODE = '55000';
    END IF;
  ELSIF NEW.learner_id IS DISTINCT FROM OLD.learner_id
     OR NEW.school_id IS DISTINCT FROM OLD.school_id
     OR NEW.college_id IS DISTINCT FROM OLD.college_id
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.from_date IS DISTINCT FROM OLD.from_date
     OR NEW.to_date IS DISTINCT FROM OLD.to_date
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.evidence_ref IS DISTINCT FROM OLD.evidence_ref
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'INVALID_STATE: a leave request cannot be edited; withdraw it and ask again' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER attendance_leave_guard
  BEFORE UPDATE OR DELETE ON public.attendance_leave_requests
  FOR EACH ROW EXECUTE FUNCTION public.guard_attendance_leave_change();

-- 4) Access is through the API service client only. New tables grant ALL to anon and authenticated
--    by default in this project, so remove that explicitly.
ALTER TABLE public.attendance_corrections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.attendance_corrections FROM PUBLIC;
REVOKE ALL ON TABLE public.attendance_corrections FROM anon;
REVOKE ALL ON TABLE public.attendance_corrections FROM authenticated;
GRANT ALL ON TABLE public.attendance_corrections TO service_role;

ALTER TABLE public.attendance_leave_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.attendance_leave_requests FROM PUBLIC;
REVOKE ALL ON TABLE public.attendance_leave_requests FROM anon;
REVOKE ALL ON TABLE public.attendance_leave_requests FROM authenticated;
GRANT ALL ON TABLE public.attendance_leave_requests TO service_role;
