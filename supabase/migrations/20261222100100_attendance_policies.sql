-- Attendance PRD v1.2, step M2: attendance_policies.
-- A policy holds the approved attendance rules for one institution and scope, for a date range.
-- Every rule value the PRD has not approved is nullable with no default (PRD 7.1, 7.3).
--
-- Left out on purpose:
--   * a foreign key on scope_ref_id: it waits for the answer on what "cohort" means (open question Q2).
--     scope_ref_text holds a school grade as text (school_classes.grade is free text; there is no grade table).
--     This is the proposed meaning for schools; the PM has not confirmed it.
--   * the lifecycle (draft -> in_review -> approved): the functions that move a policy between states
--     come with the API step. The table only enforces what must always hold.
--
-- Scope levels (PRD 7.1): offering, then cohort or program, then institution default. A more specific level
-- overrides a less specific one. What "cohort" and "offering" point at is not decided (open question Q2), so
-- scope_ref_id and scope_ref_text stay loose. resolve_attendance_policy() (in the functions migration) uses
-- the institution level only for now.
--
-- Approval: normally a different person approves (approval_path = 'reviewed'). An institution admin may publish
-- the policy they created (approval_path = 'admin_direct'). The API decides who gets that path; the table only
-- records it. This relaxes the PRD no-self-approval rule and needs Product sign-off (decision D-05).

-- Overlap (INTERIM, until open question Q5 says what makes two rules compatible): two approved policies of the
-- same institution, level and target can never share a day (attendance_policies_no_overlap, below).
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS public.attendance_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  college_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  scope_level text NOT NULL,
  scope_ref_id uuid,
  scope_ref_text text,
  effective_from date NOT NULL,
  effective_to date,
  timezone text,
  attendance_unit text,
  status_rules jsonb,
  lock_rules jsonb,
  state text NOT NULL DEFAULT 'draft',
  created_by uuid NOT NULL REFERENCES public.users(id),
  approved_by uuid REFERENCES public.users(id),
  approved_at timestamptz,
  approval_path text,
  -- Set when an admin ends a published policy early (the only change allowed after publishing).
  ended_by uuid REFERENCES public.users(id),
  ended_at timestamptz,
  CONSTRAINT attendance_policies_one_institution
    CHECK ((school_id IS NOT NULL) <> (college_id IS NOT NULL)),
  -- A policy points at a thing by id (scope_ref_id) or by text (scope_ref_text), never both.
  -- A text value is never blank or padded with spaces.
  CONSTRAINT attendance_policies_one_scope_ref
    CHECK (scope_ref_id IS NULL OR scope_ref_text IS NULL),
  CONSTRAINT attendance_policies_scope_text_clean
    CHECK (scope_ref_text IS NULL OR (scope_ref_text <> '' AND scope_ref_text = btrim(scope_ref_text))),
  CONSTRAINT attendance_policies_unit_check
    CHECK (attendance_unit IS NULL OR attendance_unit IN ('period', 'daily', 'am_pm')),
  CONSTRAINT attendance_policies_state_check
    CHECK (state IN ('draft', 'in_review', 'approved', 'retired')),
  CONSTRAINT attendance_policies_dates_check
    CHECK (effective_to IS NULL OR effective_to >= effective_from),
  -- Nobody approves their own policy (PRD 7.1 approval, FR-04), except on the direct-publish path.
  CONSTRAINT attendance_policies_approver_rule
    CHECK (approved_by IS NULL OR approved_by <> created_by OR approval_path = 'admin_direct'),
  CONSTRAINT attendance_policies_approval_path_check
    CHECK (approval_path IS NULL OR approval_path IN ('reviewed', 'admin_direct')),
  -- A policy has one of three levels. An institution policy has no target; the other two have exactly one.
  CONSTRAINT attendance_policies_scope_level_check
    CHECK (scope_level IN ('institution', 'cohort', 'offering')),
  CONSTRAINT attendance_policies_scope_target_check
    CHECK (
      (scope_level = 'institution' AND scope_ref_id IS NULL AND scope_ref_text IS NULL)
      OR (scope_level IN ('cohort', 'offering') AND (scope_ref_id IS NOT NULL OR scope_ref_text IS NOT NULL))
    ),
  -- An approved policy always says who approved it, when, and how.
  CONSTRAINT attendance_policies_approved_has_approver
    CHECK (state <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CONSTRAINT attendance_policies_approved_has_path
    CHECK (state <> 'approved' OR approval_path IS NOT NULL),
  -- Start and end days both count; no end date means no end. Text targets ignore case, as the API does.
  -- Drafts and policies in review may overlap. The API checks first and words the message; this closes the race.
  CONSTRAINT attendance_policies_no_overlap
    EXCLUDE USING gist (
      (coalesce(school_id, college_id)) WITH =,
      ((school_id IS NULL)::int) WITH =,
      scope_level WITH =,
      (coalesce(scope_ref_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
      (lower(coalesce(scope_ref_text, ''))) WITH =,
      daterange(effective_from, effective_to, '[]') WITH &&
    )
    WHERE (state = 'approved')
);

COMMENT ON TABLE public.attendance_policies IS
  'Approved attendance rules per institution and scope with effective dates. Rule values are nullable until approved (PRD v1.2 7.1).';
COMMENT ON COLUMN public.attendance_policies.approval_path IS
  'How the policy was approved: reviewed (a different person approved it) or admin_direct (the creating admin published it). Null until approved.';
COMMENT ON COLUMN public.attendance_policies.ended_by IS
  'Admin who last shortened the end date of this published policy. Null if the end date was never changed after publishing.';
COMMENT ON COLUMN public.attendance_policies.scope_ref_id IS
  'Offering, cohort or program the policy applies to, by id. No foreign key until the cohort meaning is decided (Q2).';
COMMENT ON COLUMN public.attendance_policies.scope_ref_text IS
  'Scope by text, for a whole school grade (for example ''9'', matching school_classes.grade). There is no grade table, so grade is text. Proposed for Q2; match case-insensitively. Needs PM confirmation.';

CREATE INDEX IF NOT EXISTS attendance_policies_school_lookup
  ON public.attendance_policies (school_id, state, effective_from) WHERE school_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS attendance_policies_college_lookup
  ON public.attendance_policies (college_id, state, effective_from) WHERE college_id IS NOT NULL;

-- New tables in this project grant ALL to anon and authenticated by default (baseline default privileges),
-- so remove that explicitly. Access is through the API service client only.
ALTER TABLE public.attendance_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.attendance_policies FROM PUBLIC;
REVOKE ALL ON TABLE public.attendance_policies FROM anon;
REVOKE ALL ON TABLE public.attendance_policies FROM authenticated;
GRANT ALL ON TABLE public.attendance_policies TO service_role;
