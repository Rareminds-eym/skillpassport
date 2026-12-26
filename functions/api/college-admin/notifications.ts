/**
 * College Admin - Notifications & Approvals API
 * POST: Action-based dispatch for notifications, training/experience/project approvals
 */
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { getContextUser, withAuth } from '../../lib/auth';
import { resolveUserOrganization } from '../../lib/resolve-organization';
import { apiDbError, apiError, apiMethodNotAllowed, apiSuccess } from '../../lib/response';
import { getServiceClient } from '../../lib/supabase';

async function resolveCallerCollegeId(
  supabase: ReturnType<typeof getServiceClient>,
  user: { id: string; email?: string | null; role?: string | null; roles?: string[] | null }
): Promise<string | null> {
  const isCollegeAdmin = user.roles?.includes('college_admin') || user.role === 'college_admin';
  if (!isCollegeAdmin) return null;

  const resolved = await resolveUserOrganization(supabase, {
    userId: user.id,
    email: user.email ?? undefined,
    orgType: 'college',
  });
  return resolved?.organizationId ?? null;
}

// ── Local type definitions for certificate and skill DB rows with joined learner ──
interface LearnerJoin {
  id: string;
  name: string;
  email: string;
  school_id: string | null;
  university_college_id: string | null;
  college_id: string | null;
}

interface CertificateRow {
  id: string;
  learner_id: string;
  title: string;
  issuer: string | null;
  issued_on: string | null;
  approval_status: string;
  created_at: string;
  updated_at: string | null;
  learner: LearnerJoin | LearnerJoin[];
}

interface SkillRow {
  id: string;
  learner_id: string;
  name: string | null;
  skill_name: string | null;
  type: string | null;
  level: number | null;
  category: string | null;
  approval_status: string;
  created_at: string;
  updated_at: string | null;
  learner: LearnerJoin | LearnerJoin[];
}

/**
 * An approve/reject update is guarded by `.eq('approval_status', 'pending')` so two
 * admins (or a double-submit) can't process the same item twice. When that guard
 * excludes every row, PostgREST's `.single()` reports it as PGRST116, which
 * `apiDbError` would otherwise surface as a generic, misleading "Resource not found".
 * This gives that specific, already-processed case its own clear message instead.
 * (Same helper as functions/api/college-admin/school-admin.ts.)
 */
function handleApprovalDbError(
  error: { code?: string } | null,
  itemLabel: string,
  request?: Request,
  options?: { startTime?: number }
) {
  if (error?.code === 'PGRST116') {
    return apiError(409, 'ALREADY_PROCESSED', `This ${itemLabel} has already been approved or rejected.`, request, options);
  }
  return apiDbError(error, request, options);
}

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const user = getContextUser(context);
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  let body: Record<string, any>;
  try {
    body = await context.request.json() as any;
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', context.request);
  }

  const { action, ...params } = body;
  if (!action) return apiError(400, 'VALIDATION_ERROR', 'Missing action parameter', context.request);

  const startTime = Date.now();

  try {
    switch (action) {
      // ── Notifications ──
      case 'get-notifications': {
        const { college_id, unread_only } = params;
        if (!college_id) return apiError(400, 'VALIDATION_ERROR', 'Missing college_id', context.request, { startTime });

        let query = supabase
          .from('training_notifications')
          .select('*')
          .eq('recipient_type', 'college_admin')
          .eq('college_id', college_id)
          .order('created_at', { ascending: false });

        if (unread_only) {
          query = query.eq('is_read', false);
        }

        const { data: notifications, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });

        const trainingIds = new Set<string>();
        const experienceIds = new Set<string>();
        const projectIds = new Set<string>();

        for (const n of notifications || []) {
          if (n.training_id) trainingIds.add(n.training_id);
          if (n.experience_id) experienceIds.add(n.experience_id);
          if (n.project_id) projectIds.add(n.project_id);
        }

        const trainingMap = new Map<string, any>();
        const experienceMap = new Map<string, any>();
        const projectMap = new Map<string, any>();

        if (trainingIds.size > 0) {
          const ids = Array.from(trainingIds);
          const { data: trainings } = await supabase
            .from('trainings')
            .select('id, title, learner_id, learners!trainings_learner_id_fkey(id, name)')
            .in('id', ids);
          if (trainings) {
            for (const t of trainings) {
              trainingMap.set(t.id, t);
            }
          }
        }

        if (experienceIds.size > 0) {
          const ids = Array.from(experienceIds);
          const { data: experiences } = await supabase
            .from('experience')
            .select('id, role, organization, learner_id, learners!experience_learner_id_fkey(id, name)')
            .in('id', ids);
          if (experiences) {
            for (const e of experiences) {
              experienceMap.set(e.id, e);
            }
          }
        }

        if (projectIds.size > 0) {
          const ids = Array.from(projectIds);
          const { data: projects } = await supabase
            .from('projects')
            .select('id, title, learner_id, learners!projects_learner_id_fkey(id, name)')
            .in('id', ids);
          if (projects) {
            for (const p of projects) {
              projectMap.set(p.id, p);
            }
          }
        }

        const results = (notifications || []).map((n: any) => {
          let item_title = 'Unknown';
          let learner_name: string | null = null;
          let notification_type = 'unknown';

          if (n.training_id) {
            const t = trainingMap.get(n.training_id);
            item_title = t?.title || 'Unknown';
            notification_type = 'training';
            learner_name = t?.learners?.name || null;
          } else if (n.experience_id) {
            const e = experienceMap.get(n.experience_id);
            item_title = e ? `${e.role || ''} at ${e.organization || ''}` : 'Unknown';
            if (item_title === ' at ') item_title = 'Unknown';
            notification_type = 'experience';
            learner_name = e?.learners?.name || null;
          } else if (n.project_id) {
            const p = projectMap.get(n.project_id);
            item_title = p?.title || 'Unknown';
            notification_type = 'project';
            learner_name = p?.learners?.name || null;
          }

          return {
            notification_id: n.id,
            training_id: n.training_id,
            experience_id: n.experience_id,
            project_id: n.project_id,
            message: n.message,
            is_read: n.is_read,
            created_at: n.created_at,
            item_title,
            learner_name,
            notification_type,
          };
        });

        return apiSuccess(results, context.request, { startTime });
      }

      case 'get-unread-count': {
        const { college_id, admin_type } = params;
        if (!college_id) return apiError(400, 'VALIDATION_ERROR', 'Missing college_id', context.request, { startTime });

        if (admin_type === 'college_admin') {
          const { count, error } = await supabase
            .from('training_notifications')
            .select('*', { count: 'exact', head: true })
            .eq('recipient_type', 'college_admin')
            .eq('college_id', college_id)
            .eq('is_read', false);
          if (error) return apiDbError(error, context.request, { startTime });
          return apiSuccess(count || 0, context.request, { startTime });
        }

        return apiSuccess(0, context.request, { startTime });
      }

      case 'mark-notification-read': {
        const { notification_id } = params;
        if (!notification_id) return apiError(400, 'VALIDATION_ERROR', 'Missing notification_id', context.request, { startTime });

        const { error } = await supabase
          .from('training_notifications')
          .update({ is_read: true, updated_at: new Date().toISOString() })
          .eq('id', notification_id);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(true, context.request, { startTime });
      }

      // ── Training Approvals ──
      case 'get-pending-trainings': {
        const { college_id } = params;
        if (!college_id) return apiError(400, 'VALIDATION_ERROR', 'Missing college_id', context.request, { startTime });

        const { data, error } = await supabase
          .from('trainings')
          .select('*, learner:learners!trainings_learner_id_fkey(*)')
          .eq('approval_authority', 'college_admin')
          .order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });

        const filtered = (data || []).filter((t: any) => {
          const l = Array.isArray(t.learner) ? t.learner[0] : t.learner;
          return l?.university_college_id === college_id || l?.college_id === college_id;
        });

        const results = filtered.map((t: any) => {
          const l = Array.isArray(t.learner) ? t.learner[0] : t.learner;
          return {
            ...t,
            learner_name: l?.name || '',
            learner_email: l?.email || '',
            learner_school_id: l?.school_id || null,
            learner_college_id: l?.university_college_id || l?.college_id || null,
          };
        });

        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-training': {
        const { training_id, approver_id, notes } = params;
        if (!training_id) return apiError(400, 'VALIDATION_ERROR', 'Missing training_id', context.request, { startTime });

        const { data, error } = await supabase
          .from('trainings')
          .update({
            approval_status: 'approved',
            approved_by: approver_id || user.id,
            approved_at: new Date().toISOString(),
            approval_notes: notes || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', training_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'training', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Training approved', training_id }, context.request, { startTime });
      }

      case 'reject-training': {
        const { training_id, rejector_id, notes } = params;
        if (!training_id) return apiError(400, 'VALIDATION_ERROR', 'Missing training_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason (notes) is required', context.request, { startTime });

        const { data, error } = await supabase
          .from('trainings')
          .update({
            approval_status: 'rejected',
            rejected_by: rejector_id || user.id,
            rejected_at: new Date().toISOString(),
            approval_notes: notes,
            updated_at: new Date().toISOString(),
          })
          .eq('id', training_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'training', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Training rejected', training_id }, context.request, { startTime });
      }

      // ── Experience Approvals ──
      case 'get-pending-experiences': {
        const { college_id } = params;
        if (!college_id) return apiError(400, 'VALIDATION_ERROR', 'Missing college_id', context.request, { startTime });

        const { data, error } = await supabase
          .from('experience')
          .select('*, learner:learners!experience_learner_id_fkey(*)')
          .eq('approval_authority', 'college_admin')
          .order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });

        const filtered = (data || []).filter((e: any) => {
          const l = Array.isArray(e.learner) ? e.learner[0] : e.learner;
          return l?.university_college_id === college_id || l?.college_id === college_id;
        });

        const results = filtered.map((e: any) => {
          const l = Array.isArray(e.learner) ? e.learner[0] : e.learner;
          return {
            ...e,
            learner_name: l?.name || '',
            learner_email: l?.email || '',
            learner_school_id: l?.school_id || null,
            learner_college_id: l?.university_college_id || l?.college_id || null,
          };
        });

        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-experience': {
        const { experience_id, approver_id, notes } = params;
        if (!experience_id) return apiError(400, 'VALIDATION_ERROR', 'Missing experience_id', context.request, { startTime });

        const { data, error } = await supabase
          .from('experience')
          .update({
            approval_status: 'approved',
            verified: true,
            approved_by: approver_id || user.id,
            approved_at: new Date().toISOString(),
            approval_notes: notes || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', experience_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'experience', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Experience approved', experience_id }, context.request, { startTime });
      }

      case 'reject-experience': {
        const { experience_id, rejector_id, notes } = params;
        if (!experience_id) return apiError(400, 'VALIDATION_ERROR', 'Missing experience_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason (notes) is required', context.request, { startTime });

        const { data, error } = await supabase
          .from('experience')
          .update({
            approval_status: 'rejected',
            rejected_by: rejector_id || user.id,
            rejected_at: new Date().toISOString(),
            approval_notes: notes,
            updated_at: new Date().toISOString(),
          })
          .eq('id', experience_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'experience', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Experience rejected' }, context.request, { startTime });
      }

      // ── Project Approvals ──
      case 'get-pending-projects': {
        // Derive caller's college ID (not from request body)
        const callerCollegeId = await resolveCallerCollegeId(supabase, user);
        if (!callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'College admin access required', context.request, { startTime });
        }

        const { data, error } = await supabase
          .from('projects')
          .select('*, learner:learners!projects_learner_id_fkey(*), gallery:gallery_publications(gallery_cover_image, gallery_images, gallery_description, gallery_video_url, gallery_status, enable_gallery, id)')
          .eq('approval_authority', 'college_admin')
          .order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });

        const filtered = (data || []).filter((p: any) => {
          const l = Array.isArray(p.learner) ? p.learner[0] : p.learner;
          return l?.university_college_id === callerCollegeId || l?.college_id === callerCollegeId;
        });

        const results = filtered.map((p: any) => {
          const l = Array.isArray(p.learner) ? p.learner[0] : p.learner;
          const galleryRow = Array.isArray(p.gallery) ? p.gallery[0] : p.gallery;
          return {
            ...p,
            learner_name: l?.name || '',
            learner_email: l?.email || '',
            learner_school_id: l?.school_id || null,
            learner_college_id: l?.university_college_id || l?.college_id || null,
            // Flatten gallery fields (TSD-1)
            ...(galleryRow ? {
              gallery_cover_image: galleryRow.gallery_cover_image ?? null,
              gallery_images: galleryRow.gallery_images ?? [],
              gallery_description: galleryRow.gallery_description ?? null,
              gallery_video_url: galleryRow.gallery_video_url ?? null,
              gallery_status: galleryRow.gallery_status ?? null,
              gallery_publication_id: galleryRow.id ?? null,
            } : {}),
          };
        });

        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-project': {
        const { project_id, notes } = params;
        if (!project_id) return apiError(400, 'VALIDATION_ERROR', 'Missing project_id', context.request, { startTime });

        // Check if user is college_admin
        const callerCollegeId = await resolveCallerCollegeId(supabase, user);
        if (!callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'College admin access required', context.request, { startTime });
        }

        // Verify project belongs to caller's college
        const { data: existing, error: fetchErr } = await supabase
          .from('projects')
          .select('id, learner_id, learner:learners!projects_learner_id_fkey(university_college_id, college_id)')
          .eq('id', project_id)
          .maybeSingle();
        
        if (fetchErr) return apiDbError(fetchErr, context.request, { startTime });
        if (!existing) return apiError(404, 'NOT_FOUND', 'Project not found', context.request, { startTime });

        const learner = Array.isArray(existing.learner) ? existing.learner[0] : existing.learner;
        
        if (learner?.university_college_id !== callerCollegeId && learner?.college_id !== callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'Project does not belong to your college', context.request, { startTime });
        }

        // If not already approved, update approval status
        if ((existing as any).approval_status !== 'approved') {
          const { error } = await supabase
            .from('projects')
            .update({
              approval_status: 'approved',
              approved_by: user.id,
              approved_at: new Date().toISOString(),
              approval_notes: notes || null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', project_id)
            .eq('approval_status', 'pending')
            .select()
            .single();
          if (error) return handleApprovalDbError(error, 'project', context.request, { startTime });
        }

        // TSD-1: When institution admin approves, update gallery_publications (must succeed for data consistency)
        const { error: galleryError } = await supabase.from('gallery_publications')
          .update({
            gallery_status: 'pending',
            enable_gallery: true,
            gallery_consent_at: new Date().toISOString(),
            gallery_consent_by: user.id,
            updated_at: new Date().toISOString(),
          })
          .eq('content_type', 'project')
          .eq('project_id', project_id)
          .eq('gallery_status', 'none');
        if (galleryError) {
          console.error(`Gallery promotion failed for project ${project_id}: ${galleryError.message}`);
          return apiError(500, 'INTERNAL_ERROR', `Project approved but gallery promotion failed: ${galleryError.message}. Please retry the approval.`, context.request, { startTime });
        }

        return apiSuccess({ success: true, message: 'Project approved', project_id }, context.request, { startTime });
      }

      case 'reject-project': {
        const { project_id, rejector_id, notes } = params;
        if (!project_id) return apiError(400, 'VALIDATION_ERROR', 'Missing project_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason (notes) is required', context.request, { startTime });

        const { data, error } = await supabase
          .from('projects')
          .update({
            approval_status: 'rejected',
            rejected_by: rejector_id || user.id,
            rejected_at: new Date().toISOString(),
            approval_notes: notes,
            updated_at: new Date().toISOString(),
          })
          .eq('id', project_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'project', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Project rejected', project_id }, context.request, { startTime });
      }

      // ── Certificate Approvals ──
      case 'get-pending-certificates': {
        // Derive caller's college ID (not from request body)
        const callerCollegeId = await resolveCallerCollegeId(supabase, user);
        if (!callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'College admin access required', context.request, { startTime });
        }

        const { data, error } = await supabase
          .from('certificates')
          .select('*, learner:learners!certificates_learner_id_fkey(*), gallery:gallery_publications(gallery_cover_image, gallery_images, gallery_description, gallery_status, enable_gallery, id)')
          .order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });

        const filtered = (data || []).filter((c: CertificateRow) => {
          const l = Array.isArray(c.learner) ? c.learner[0] : c.learner;
          return l?.university_college_id === callerCollegeId || l?.college_id === callerCollegeId;
        });

        const results = filtered.map((c: CertificateRow) => {
          const l = Array.isArray(c.learner) ? c.learner[0] : c.learner;
          const galleryRow = Array.isArray((c as any).gallery) ? (c as any).gallery[0] : (c as any).gallery;
          return {
            ...c,
            learner_name: l?.name || '',
            learner_email: l?.email || '',
            learner_school_id: l?.school_id || null,
            learner_college_id: l?.university_college_id || l?.college_id || null,
            ...(galleryRow ? {
              gallery_cover_image: galleryRow.gallery_cover_image ?? null,
              gallery_images: galleryRow.gallery_images ?? [],
              gallery_description: galleryRow.gallery_description ?? null,
              gallery_status: galleryRow.gallery_status ?? null,
              gallery_publication_id: galleryRow.id ?? null,
            } : {}),
          };
        });

        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-certificate': {
        const { certificate_id, notes } = params;
        if (!certificate_id) return apiError(400, 'VALIDATION_ERROR', 'Missing certificate_id', context.request, { startTime });

        // Check if user is college_admin
        const callerCollegeId = await resolveCallerCollegeId(supabase, user);
        if (!callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'College admin access required', context.request, { startTime });
        }

        // Verify certificate belongs to caller's college
        const { data: existing, error: fetchErr } = await supabase
          .from('certificates')
          .select('id, learner_id, learner:learners!certificates_learner_id_fkey(university_college_id, college_id)')
          .eq('id', certificate_id)
          .maybeSingle();
        
        if (fetchErr) return apiDbError(fetchErr, context.request, { startTime });
        if (!existing) return apiError(404, 'NOT_FOUND', 'Certificate not found', context.request, { startTime });

        const learner = Array.isArray(existing.learner) ? existing.learner[0] : existing.learner;
        
        if (learner?.university_college_id !== callerCollegeId && learner?.college_id !== callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'Certificate does not belong to your college', context.request, { startTime });
        }

        // If not already approved, update approval status
        if ((existing as any).approval_status !== 'approved') {
          const { error } = await supabase
            .from('certificates')
            .update({
              approval_status: 'approved',
              approved_by: user.id,
              approved_at: new Date().toISOString(),
              approval_notes: notes || null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', certificate_id)
            .eq('approval_status', 'pending')
            .select()
            .single();
          if (error) return handleApprovalDbError(error, 'certificate', context.request, { startTime });
        }

        // TSD-1: Promote gallery on approval (must succeed for data consistency)
        const { error: galleryError } = await supabase.from('gallery_publications')
          .update({
            gallery_status: 'pending',
            enable_gallery: true,
            gallery_consent_at: new Date().toISOString(),
            gallery_consent_by: user.id,
            updated_at: new Date().toISOString(),
          })
          .eq('content_type', 'certificate')
          .eq('certificate_id', certificate_id)
          .eq('gallery_status', 'none');
        if (galleryError) {
          console.error(`Gallery promotion failed for certificate ${certificate_id}: ${galleryError.message}`);
          return apiError(500, 'INTERNAL_ERROR', `Certificate approved but gallery promotion failed: ${galleryError.message}. Please retry the approval.`, context.request, { startTime });
        }

        return apiSuccess({ success: true, message: 'Certificate approved', certificate_id }, context.request, { startTime });
      }

      case 'reject-certificate': {
        const { certificate_id, rejector_id, notes } = params;
        if (!certificate_id) return apiError(400, 'VALIDATION_ERROR', 'Missing certificate_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason (notes) is required', context.request, { startTime });

        const { error } = await supabase
          .from('certificates')
          .update({
            approval_status: 'rejected',
            rejected_by: rejector_id || user.id,
            rejected_at: new Date().toISOString(),
            approval_notes: notes,
            updated_at: new Date().toISOString(),
          })
          .eq('id', certificate_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'certificate', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Certificate rejected', certificate_id }, context.request, { startTime });
      }

      // ── Skill Approvals ──
      case 'get-pending-skills': {
        const { college_id } = params;
        if (!college_id) return apiError(400, 'VALIDATION_ERROR', 'Missing college_id', context.request, { startTime });

        const { data, error } = await supabase
          .from('skills')
          .select('*, learner:learners!skills_learner_id_fkey(*)')
          .order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });

        const filtered = (data || []).filter((s: SkillRow) => {
          const l = Array.isArray(s.learner) ? s.learner[0] : s.learner;
          return l?.university_college_id === college_id || l?.college_id === college_id;
        });

        const results = filtered.map((s: SkillRow) => {
          const l = Array.isArray(s.learner) ? s.learner[0] : s.learner;
          return {
            ...s,
            learner_name: l?.name || '',
            learner_email: l?.email || '',
            learner_school_id: l?.school_id || null,
            learner_college_id: l?.university_college_id || l?.college_id || null,
          };
        });

        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-skill': {
        const { skill_id, approver_id, notes } = params;
        if (!skill_id) return apiError(400, 'VALIDATION_ERROR', 'Missing skill_id', context.request, { startTime });

        const { error } = await supabase
          .from('skills')
          .update({
            approval_status: 'approved',
            approved_by: approver_id || user.id,
            approved_at: new Date().toISOString(),
            approval_notes: notes || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', skill_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'skill', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Skill approved', skill_id }, context.request, { startTime });
      }

      case 'reject-skill': {
        const { skill_id, rejector_id, notes } = params;
        if (!skill_id) return apiError(400, 'VALIDATION_ERROR', 'Missing skill_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason (notes) is required', context.request, { startTime });

        const { error } = await supabase
          .from('skills')
          .update({
            approval_status: 'rejected',
            rejected_by: rejector_id || user.id,
            rejected_at: new Date().toISOString(),
            approval_notes: notes,
            updated_at: new Date().toISOString(),
          })
          .eq('id', skill_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'skill', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Skill rejected', skill_id }, context.request, { startTime });
      }

      // ── Education Approvals ──
      case 'get-pending-education': {
        const callerCollegeId = await resolveCallerCollegeId(supabase, user);
        if (!callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'College admin access required', context.request, { startTime });
        }

        const baseSelect = '*, learner:learners!education_learner_id_fkey!inner(id, name, email, school_id, university_college_id, college_id)';
        const [pendingRes, reviewedRes] = await Promise.all([
          supabase
            .from('education')
            .select(baseSelect)
            .or(`university_college_id.eq.${callerCollegeId},college_id.eq.${callerCollegeId}`, { referencedTable: 'learner' })
            .eq('approval_status', 'pending')
            .order('created_at', { ascending: false }),
          supabase
            .from('education')
            .select(baseSelect)
            .or(`university_college_id.eq.${callerCollegeId},college_id.eq.${callerCollegeId}`, { referencedTable: 'learner' })
            .neq('approval_status', 'pending')
            .order('updated_at', { ascending: false })
            .limit(200),
        ]);
        if (pendingRes.error) return apiDbError(pendingRes.error, context.request, { startTime });
        if (reviewedRes.error) return apiDbError(reviewedRes.error, context.request, { startTime });

        const combined = [...(pendingRes.data || []), ...(reviewedRes.data || [])];
        const results = combined.map((e: any) => {
          const l = Array.isArray(e.learner) ? e.learner[0] : e.learner;
          const { learner: _learner, ...rest } = e;
          return {
            ...rest,
            learner_name: l?.name || '',
            learner_email: l?.email || '',
            learner_school_id: l?.school_id || null,
            learner_college_id: l?.university_college_id || l?.college_id || null,
          };
        });

        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-education': {
        const { education_id, notes } = params;
        if (!education_id) return apiError(400, 'VALIDATION_ERROR', 'Missing education_id', context.request, { startTime });

        const callerCollegeId = await resolveCallerCollegeId(supabase, user);
        if (!callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'College admin access required', context.request, { startTime });
        }

        const { data: existing, error: fetchErr } = await supabase
          .from('education')
          .select('id, learner_id, learner:learners!education_learner_id_fkey(university_college_id, college_id)')
          .eq('id', education_id)
          .maybeSingle();
        if (fetchErr) return apiDbError(fetchErr, context.request, { startTime });
        if (!existing) return apiError(404, 'NOT_FOUND', 'Education record not found', context.request, { startTime });

        const learner = Array.isArray((existing as any).learner) ? (existing as any).learner[0] : (existing as any).learner;
        if (learner?.university_college_id !== callerCollegeId && learner?.college_id !== callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'Education record does not belong to your college', context.request, { startTime });
        }

        const { error } = await supabase
          .from('education')
          .update({
            approval_status: 'approved',
            approved_by: user.id,
            approved_at: new Date().toISOString(),
            approval_notes: notes || null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', education_id)
          .eq('learner_id', (existing as any).learner_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'education', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Education approved', education_id }, context.request, { startTime });
      }

      case 'reject-education': {
        const { education_id, notes } = params;
        if (!education_id) return apiError(400, 'VALIDATION_ERROR', 'Missing education_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason (notes) is required', context.request, { startTime });

        const callerCollegeId = await resolveCallerCollegeId(supabase, user);
        if (!callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'College admin access required', context.request, { startTime });
        }

        const { data: existing, error: fetchErr } = await supabase
          .from('education')
          .select('id, learner_id, learner:learners!education_learner_id_fkey(university_college_id, college_id)')
          .eq('id', education_id)
          .maybeSingle();
        if (fetchErr) return apiDbError(fetchErr, context.request, { startTime });
        if (!existing) return apiError(404, 'NOT_FOUND', 'Education record not found', context.request, { startTime });

        const learner = Array.isArray((existing as any).learner) ? (existing as any).learner[0] : (existing as any).learner;
        if (learner?.university_college_id !== callerCollegeId && learner?.college_id !== callerCollegeId) {
          return apiError(403, 'FORBIDDEN', 'Education record does not belong to your college', context.request, { startTime });
        }

        const { error } = await supabase
          .from('education')
          .update({
            approval_status: 'rejected',
            rejected_by: user.id,
            rejected_at: new Date().toISOString(),
            approval_notes: notes,
            updated_at: new Date().toISOString(),
          })
          .eq('id', education_id)
          .eq('learner_id', (existing as any).learner_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'education', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Education rejected', education_id }, context.request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request, { startTime });
    }
  } catch (error: any) {
    console.error(`[notifications POST] action=${action}:`, error?.message || error);
    return apiDbError(error, context.request, { startTime });
  }
});

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => {
  return apiMethodNotAllowed(context.request);
});
