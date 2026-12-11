BEGIN;

-- Align college_mentor_periods.college_id with organizations(id) used across college_* tables
ALTER TABLE public.college_mentor_periods
  DROP CONSTRAINT IF EXISTS college_mentor_periods_college_id_fkey;

ALTER TABLE public.college_mentor_periods
  ADD CONSTRAINT college_mentor_periods_college_id_fkey
  FOREIGN KEY (college_id) REFERENCES public.organizations(id) ON DELETE CASCADE;

COMMIT;
