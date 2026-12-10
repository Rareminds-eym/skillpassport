-- Migration: widen organization_invitations.invited_by_role check constraint
-- Phase: Expand (relax-only; no data change, backward compatible)
-- Breaking: No
-- Rollback: Safe — restore the previous *_admin-only check.
--
-- Context: invited_by_role is audit metadata recording the inviter's primary
-- role. Permission-based delegation (permission-based-access feature) lets
-- non-admin members (e.g. a school_educator granted member.invite) send
-- invitations; the *_admin-only check rejected those rows with a 500 after
-- authorization had already passed. Accept the full SSO role universe.
-- Remote apply requires explicit approval (fleet rollout gate).

ALTER TABLE public.organization_invitations
  DROP CONSTRAINT organization_invitations_invited_by_role_check;

ALTER TABLE public.organization_invitations
  ADD CONSTRAINT organization_invitations_invited_by_role_check
  CHECK (invited_by_role = ANY (ARRAY[
    'admin'::text, 'college_admin'::text, 'college_educator'::text,
    'company_admin'::text, 'educator'::text, 'hr'::text, 'learner'::text,
    'member'::text, 'owner'::text, 'recruiter'::text, 'rm_admin'::text,
    'rm_manager'::text, 'school_admin'::text, 'school_educator'::text,
    'super_admin'::text, 'university_admin'::text
  ]));
