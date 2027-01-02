-- public.certificates was open to the public anon key: RLS was off, anon/authenticated had every
-- privilege, and its four policies allowed everything. Anyone could read, forge or delete certificates.
--
-- All application access goes through backend APIs using service_role, which keeps its grants and
-- bypasses RLS, so no policies are needed.

-- One transaction; give up after 5s instead of queueing behind a long query on the live certificates table.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS "Enable delete for users based on user_id" ON public.certificates;
DROP POLICY IF EXISTS "Enable insert for authenticated users only" ON public.certificates;
DROP POLICY IF EXISTS "Enable read access for all users" ON public.certificates;
DROP POLICY IF EXISTS "Policy with table joins" ON public.certificates;

ALTER TABLE public.certificates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.certificates FROM PUBLIC, anon, authenticated;

COMMIT;
