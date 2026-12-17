-- Migration: Seat member removal honors the member.remove permission.
-- Depends on: 20270412000000_fresh_chain_final_state (current definition).
--
-- What/Why:
--   remove_organization_seat_member asserted a hardcoded administrator role list
--   (assert_seat_admin), so a member granted member.remove through the member
--   permissions panel still could not remove members. Authorization now lives in
--   functions/api/organization/handler.ts (removeMemberHandler), which requires
--   member.remove from the verified token for the same organization. This
--   function keeps the tenant check: the actor must be an active member of the
--   organization. Body otherwise identical to the current definition.
--
-- Compatibility: CREATE OR REPLACE with the same signature; existing
--   REVOKE/GRANT (service_role only) are preserved. Other seat operations still
--   use assert_seat_admin. Rollback: re-apply the definition from
--   20270412000000_fresh_chain_final_state.
--
-- APPROVAL-GATED: written to disk only; apply with
--   `npx supabase migration up` after explicit approval.

CREATE OR REPLACE FUNCTION public.remove_organization_seat_member(p_actor uuid, p_organization uuid, p_member uuid, p_member_type text, p_organization_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE target uuid;
BEGIN
 -- Authorization (member.remove) is enforced by the calling Pages Function from the
 -- verified token; this function is service_role-only. Keep the tenant check here.
 IF NOT EXISTS (SELECT 1 FROM public.organization_members WHERE user_id=p_actor
   AND organization_id=p_organization AND status='active') THEN
  RAISE EXCEPTION 'Organization membership required' USING ERRCODE='42501';
 END IF;
 -- Match the seat lock order before revoking rows/counters.
 PERFORM 1 FROM public.subscription_capacity_snapshots WHERE organization_id=p_organization ORDER BY subscription_id FOR UPDATE;
 PERFORM 1 FROM public.license_pools WHERE organization_id=p_organization ORDER BY id FOR UPDATE;
 IF p_member_type='learner' AND p_organization_type='school' THEN
  UPDATE public.learners SET school_id=NULL WHERE id=p_member AND school_id=p_organization RETURNING user_id INTO target;
 ELSIF p_member_type='learner' AND p_organization_type IN ('college','university') THEN
  UPDATE public.learners SET college_id=NULL WHERE id=p_member AND college_id=p_organization RETURNING user_id INTO target;
 ELSIF p_member_type='educator' AND p_organization_type='school' THEN
  UPDATE public.school_educators SET school_id=NULL WHERE id=p_member AND school_id=p_organization RETURNING user_id INTO target;
 ELSIF p_member_type='educator' AND p_organization_type='college' THEN
  UPDATE public.college_lecturers SET "collegeId"=NULL WHERE id=p_member AND "collegeId"=p_organization RETURNING user_id INTO target;
 ELSE RAISE EXCEPTION 'Unsupported member type' USING ERRCODE='22023'; END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Member not found in organization' USING ERRCODE='P0002'; END IF;
 IF target IS NOT NULL THEN
  UPDATE public.license_assignments SET status='revoked',revoked_at=now(),revoked_by=p_actor,
   revocation_reason='Member removed from organization',updated_at=now()
   WHERE user_id=target AND status='active' AND license_pool_id IN (SELECT id FROM public.license_pools WHERE organization_id=p_organization);
  -- Profile-first members may not have a synced membership yet. Record the
  -- removal explicitly so stale organization claims cannot restore app scope.
  INSERT INTO public.organization_members(user_id,organization_id,role,status)
   VALUES(target,p_organization,'member','inactive')
   ON CONFLICT(user_id,organization_id) DO UPDATE SET status='inactive';
  UPDATE public.users SET "organizationId"=NULL WHERE id=target AND "organizationId"=p_organization;
 END IF;
 RETURN jsonb_build_object('success',true,'message','Member removed from organization');
END $function$;
