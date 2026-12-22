import { resolveCurriculumSchool } from '../../lib/school-curriculum';
/**
 * School Admin API
 * POST: Action-based dispatch for school-level admin operations
 */
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { getContextUser, withAuth } from '../../lib/auth';
import { resolveUserOrganization } from '../../lib/resolve-organization';
import { apiDbError, apiError, apiMethodNotAllowed, apiSuccess } from '../../lib/response';
import { getServiceClient } from '../../lib/supabase';
import { getShadowRoles, pickPrimaryRole } from '../../lib/user-roles';

// ── Teacher bulk CSV import ──
/** SSO worker RPC methods used by the teacher bulk import (service binding SSO_SERVICE). */
interface TeacherBulkImportRpc {
  queueBulkTeacherUpload(data: { csv_data: string; organization_id: string; admin_id: string }): Promise<{ success: boolean; batch_id?: string; error?: string }>;
  getBulkUploadStatus(batchId: string): Promise<{
    batch_id: string;
    organization_id: string;
    status: 'pending' | 'processing' | 'completed' | 'failed';
    total_rows: number;
    processed_rows: number;
    success_count: number;
    failed_count: number;
    created_at?: string;
    completed_at?: string;
    errors?: Array<{ row: number; email: string; error: string }>;
  } | null>;
}

const MAX_TEACHER_IMPORT_ROWS = 500;
const MAX_TEACHER_IMPORT_BYTES = 1024 * 1024;

/**
 * The caller's school, resolved server-side (never from the request body).
 * Same resolver as /user/create-teacher, so bulk and manual teachers land in the same school.
 */
async function resolveCallerSchoolId(supabase: ReturnType<typeof getServiceClient>, user: { id: string; email?: string | null }): Promise<string | null> {
  const resolved = await resolveUserOrganization(supabase, { userId: user.id, email: user.email ?? undefined, orgType: 'school' });
  return resolved?.organizationId ?? null;
}

/** Strings only, trimmed, de-duplicated, capped. */
function stringList(value: unknown, lowercase = false): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_TEACHER_IMPORT_ROWS || value.some((v) => typeof v !== 'string')) return null;
  return [...new Set((value as string[]).map((v) => (lowercase ? v.trim().toLowerCase() : v.trim())).filter(Boolean))];
}

// ── Type Definitions ──
interface LearnerSnapshot {
  id: string;
  name: string;
  email: string;
  school_id: string | null;
  university_college_id: string | null;
  learner_type?: string;
}

interface RecordWithLearner {
  id: string;
  approval_status: string;
  approval_authority?: string;
  created_at: string;
  updated_at?: string;
  learner: LearnerSnapshot | LearnerSnapshot[];
  organization?: string;
  [key: string]: unknown;
}

interface FlattenedRecord extends Omit<RecordWithLearner, 'learner'> {
  learner_name: string;
  learner_email: string;
  learner_school_id: string | null;
  learner_college_id: string | null;
  learner_type?: string;
  _needsApprovalAuthorityFix?: true;
}

// ── Helper Functions ──
function isRecordWithLearner(item: unknown): item is RecordWithLearner {
  if (typeof item !== 'object' || item === null) {
    return false;
  }
  
  const record = item as Record<string, unknown>;
  
  if (!('id' in record) || !('learner' in record)) {
    return false;
  }
  
  const { learner } = record;
  
  // Learner must be either an object or an array
  return (
    (typeof learner === 'object' && learner !== null && !Array.isArray(learner)) ||
    (Array.isArray(learner) && learner.length > 0)
  );
}

function filterAndFlattenBySchool(
  data: RecordWithLearner[],
  school_id: string,
  extra?: ((l: LearnerSnapshot | null) => Partial<FlattenedRecord>) | null,
  flattenGallery = false
): FlattenedRecord[] {
  return data
    .filter((item) => {
      const l = Array.isArray(item.learner) ? (item.learner[0] ?? null) : item.learner;
      return l?.school_id === school_id;
    })
    .map((item) => {
      const l = Array.isArray(item.learner) ? (item.learner[0] ?? null) : item.learner;
      const { learner: _, gallery, ...rest } = item as any;

      // Flatten gallery_publications data if present (TSD-1)
      const galleryRow = flattenGallery
        ? (Array.isArray(gallery) ? gallery[0] : gallery) ?? null
        : null;

      return {
        ...rest,
        learner_name: l?.name ?? '',
        learner_email: l?.email ?? '',
        learner_school_id: l?.school_id ?? null,
        learner_college_id: l?.university_college_id ?? null,
        ...(extra ? extra(l) : {}),
        // Flatten gallery fields onto the project record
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
}

/**
 * An approve/reject update is guarded by `.eq('approval_status', 'pending')` so two
 * admins (or a double-submit) can't process the same item twice. When that guard
 * excludes every row, PostgREST's `.single()` reports it as PGRST116, which
 * `apiDbError` would otherwise surface as a generic, misleading "Resource not found".
 * This gives that specific, already-processed case its own clear message instead.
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

/** Promote a B2B gallery publication from 'none' to 'pending' once an institution admin approves the item. */
async function promoteGalleryOnApproval(
  supabase: ReturnType<typeof getServiceClient>,
  contentType: 'project' | 'certificate',
  itemId: string,
  actorId: string
): Promise<{ success: boolean; error?: string }> {
  const fkColumn = contentType === 'project' ? 'project_id' : 'certificate_id';
  const nowIso = new Date().toISOString();
  const { error } = await supabase
    .from('gallery_publications')
    .update({
      gallery_status: 'pending',
      enable_gallery: true,
      gallery_consent_at: nowIso,
      gallery_consent_by: actorId,
      updated_at: nowIso,
    })
    .eq('content_type', contentType)
    .eq(fkColumn, itemId)
    .eq('gallery_status', 'none');
  
  if (error) {
    return { success: false, error: error.message || 'Unknown database error' };
  }
  return { success: true };
}

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const user = getContextUser(context);
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env);

  let body: Record<string, unknown>;
  try {
    body = (await context.request.json()) as Record<string, unknown>;
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', context.request);
  }

  const { action, ...params } = body;
  if (!action) return apiError(400, 'VALIDATION_ERROR', 'Missing action parameter', context.request);

  const startTime = Date.now();

  try {
    switch (action) {
      // ── School ID Resolution ──
      case 'get-school-id': {
        const { email, user_id } = params;
        const lookupEmail = email || user?.email;
        if (!lookupEmail && !user_id) return apiError(400, 'VALIDATION_ERROR', 'Missing email or user_id', context.request, { startTime });

        const eData = await supabase.from('school_educators').select('school_id').eq('email', lookupEmail).maybeSingle();
        if (eData.data?.school_id) return apiSuccess({ school_id: eData.data.school_id }, context.request, { startTime });

        const uid = user_id || user?.id;
        if (uid) {
          const oData = await supabase.from('organizations').select('id').eq('organization_type', 'school').or(`admin_id.eq.${uid},email.eq.${lookupEmail}`).maybeSingle();
          if (oData.data?.id) return apiSuccess({ school_id: oData.data.id }, context.request, { startTime });
        }
        return apiSuccess({ school_id: null }, context.request, { startTime });
      }

      // ── School Info ──
      case 'get-school-by-owner': {
        const { user_id } = params;
        const uid = user_id || user?.id;
        if (!uid) return apiError(400, 'VALIDATION_ERROR', 'Missing user_id', context.request, { startTime });
        const { data, error } = await supabase.from('organizations').select('*').eq('organization_type', 'school').eq('admin_id', uid).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'get-school-by-id': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.from('organizations').select('*').eq('id', school_id).eq('organization_type', 'school').single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'get-all-schools': {
        const { data, error } = await supabase.from('organizations').select('*').eq('organization_type', 'school').order('name');
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'check-school-code': {
        const { name } = params;
        if (!name) return apiError(400, 'VALIDATION_ERROR', 'Missing name', context.request, { startTime });
        const { data, error } = await supabase.from('organizations').select('id').eq('organization_type', 'school').ilike('name', name).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ isUnique: !data }, context.request, { startTime });
      }

      case 'get-school-by-email': {
        const { email } = params;
        if (!email) return apiError(400, 'VALIDATION_ERROR', 'Missing email', context.request, { startTime });
        const { data, error } = await supabase.from('organizations').select('*').eq('organization_type', 'school').eq('email', email).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      // ── Notifications ──
      case 'get-notifications': {
        const { school_id, unread_only } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });

        const { data, error } = await supabase.rpc('get_school_admin_notifications', { admin_school_id: school_id, unread_only: unread_only || false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'get-unread-count': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.rpc('get_unread_notification_count', { admin_school_id: school_id, admin_type: 'school_admin' });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || 0, context.request, { startTime });
      }

      case 'mark-notification-read': {
        const { notification_id } = params;
        if (!notification_id) return apiError(400, 'VALIDATION_ERROR', 'Missing notification_id', context.request, { startTime });
        const { error } = await supabase.rpc('mark_notification_read', { notification_id });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(true, context.request, { startTime });
      }

      // ── Training Approvals ──
      case 'get-pending-trainings': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });

        const { data, error } = await supabase.from('trainings').select('*, learner:learners!trainings_learner_id_fkey(*)').eq('approval_authority', 'school_admin').order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });

        const validatedData = Array.isArray(data) && data.every(isRecordWithLearner) ? data : [];
        let results = filterAndFlattenBySchool(validatedData, school_id);

        if (results.length === 0) {
          const { data: fb } = await supabase.from('trainings').select('*, learner:learners!trainings_learner_id_fkey(*)').order('created_at', { ascending: false });
          if (fb) {
            const fallback = (fb as RecordWithLearner[]).filter((t) => {
              const l = Array.isArray(t.learner) ? t.learner[0] : t.learner;
              const org = (t.organization || '').toLowerCase();
              return org === 'rareminds' && l?.school_id === school_id && l?.learner_type !== 'learner';
            });
            results = filterAndFlattenBySchool(fallback, school_id).map(r => ({ ...r, _needsApprovalAuthorityFix: true as const }));
          }
        }

        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-training': {
        const { training_id, approver_id, notes } = params;
        if (!training_id) return apiError(400, 'VALIDATION_ERROR', 'Missing training_id', context.request, { startTime });
        const { error } = await supabase.from('trainings').update({ approval_status: 'approved', approved_by: approver_id || user.id, approved_at: new Date().toISOString(), approval_notes: notes || null, updated_at: new Date().toISOString() }).eq('id', training_id).eq('approval_status', 'pending').select().single();
        if (error) return handleApprovalDbError(error, 'training', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Training approved', training_id }, context.request, { startTime });
      }

      case 'reject-training': {
        const { training_id, rejector_id, notes } = params;
        if (!training_id) return apiError(400, 'VALIDATION_ERROR', 'Missing training_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason is required', context.request, { startTime });
        const { error } = await supabase.from('trainings').update({ approval_status: 'rejected', rejected_by: rejector_id || user.id, rejected_at: new Date().toISOString(), approval_notes: notes, updated_at: new Date().toISOString() }).eq('id', training_id).eq('approval_status', 'pending').select().single();
        if (error) return handleApprovalDbError(error, 'training', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Training rejected', training_id, reason: notes }, context.request, { startTime });
      }

      // ── Experience Approvals ──
      case 'get-pending-experiences': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.from('experience').select('*, learner:learners!experience_learner_id_fkey(*)').eq('approval_authority', 'school_admin').order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        const validatedData = Array.isArray(data) && data.every(isRecordWithLearner) ? data : [];
        const results = filterAndFlattenBySchool(validatedData, school_id, (l) => ({
          learner_type: l?.learner_type
        }));
        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-experience': {
        const { experience_id, approver_id, notes } = params;
        if (!experience_id) return apiError(400, 'VALIDATION_ERROR', 'Missing experience_id', context.request, { startTime });
        const { error } = await supabase.from('experience').update({ approval_status: 'approved', verified: true, approved_by: approver_id || user.id, approved_at: new Date().toISOString(), approval_notes: notes || null, updated_at: new Date().toISOString() }).eq('id', experience_id).eq('approval_status', 'pending').select().single();
        if (error) return handleApprovalDbError(error, 'experience', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Experience approved', experience_id }, context.request, { startTime });
      }

      case 'reject-experience': {
        const { experience_id, rejector_id, notes } = params;
        if (!experience_id) return apiError(400, 'VALIDATION_ERROR', 'Missing experience_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason is required', context.request, { startTime });
        const { error } = await supabase.from('experience').update({ approval_status: 'rejected', verified: false, rejected_by: rejector_id || user.id, rejected_at: new Date().toISOString(), approval_notes: notes, updated_at: new Date().toISOString() }).eq('id', experience_id).eq('approval_status', 'pending').select().single();
        if (error) return handleApprovalDbError(error, 'experience', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Experience rejected', experience_id, reason: notes }, context.request, { startTime });
      }

      // ── Certificate Approvals ──
      case 'get-pending-certificates': {
        // Derive caller's school ID (not from request body)
        const callerSchoolId = await resolveCallerSchoolId(supabase, user);
        if (!callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'School admin access required', context.request, { startTime });
        }

        const { data, error } = await supabase
          .from('certificates')
          .select('*, learner:learners!certificates_learner_id_fkey(*), gallery:gallery_publications(gallery_cover_image, gallery_images, gallery_description, gallery_status, enable_gallery, id)')
          .order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        const validatedData = Array.isArray(data) && data.every(isRecordWithLearner) ? data : [];
        const results = filterAndFlattenBySchool(validatedData, callerSchoolId, null, true);
        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-certificate': {
        const { certificate_id, notes } = params;
        if (!certificate_id) return apiError(400, 'VALIDATION_ERROR', 'Missing certificate_id', context.request, { startTime });

        // Verify caller is a school admin
        const isSchoolAdmin = user.roles?.includes('school_admin') || user.role === 'school_admin';
        if (!isSchoolAdmin) {
          return apiError(403, 'FORBIDDEN', 'School admin access required', context.request, { startTime });
        }

        // Resolve caller's school ID (returns null if not a school admin)
        const callerSchoolId = await resolveCallerSchoolId(supabase, user);
        if (!callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'School admin access required', context.request, { startTime });
        }

        // Verify certificate belongs to caller's school
        const { data: existing, error: fetchErr } = await supabase
          .from('certificates')
          .select('id, learner_id, learner:learners!certificates_learner_id_fkey(school_id)')
          .eq('id', certificate_id)
          .maybeSingle();
        
        if (fetchErr) return apiDbError(fetchErr, context.request, { startTime });
        if (!existing) return apiError(404, 'NOT_FOUND', 'Certificate not found', context.request, { startTime });

        const learner = Array.isArray((existing as any).learner) ? (existing as any).learner[0] : (existing as any).learner;
        
        if (learner?.school_id !== callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'Certificate does not belong to your school', context.request, { startTime });
        }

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
          .eq('learner_id', (existing as any).learner_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'certificate', context.request, { startTime });

        // TSD-1: Promote gallery on approval (must succeed for data consistency)
        const galleryResult = await promoteGalleryOnApproval(supabase, 'certificate', certificate_id, user.id);
        if (!galleryResult.success) {
          console.error(`Gallery promotion failed for certificate ${certificate_id}: ${galleryResult.error}`);
          return apiError(500, 'INTERNAL_ERROR', `Certificate approved but gallery promotion failed: ${galleryResult.error}. Please retry the approval.`, context.request, { startTime });
        }

        return apiSuccess({ success: true, message: 'Certificate approved', certificate_id }, context.request, { startTime });
      }

      case 'reject-certificate': {
        const { certificate_id, rejector_id, notes } = params;
        if (!certificate_id) return apiError(400, 'VALIDATION_ERROR', 'Missing certificate_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason is required', context.request, { startTime });
        const { error } = await supabase.from('certificates').update({ approval_status: 'rejected', rejected_by: rejector_id || user.id, rejected_at: new Date().toISOString(), approval_notes: notes, updated_at: new Date().toISOString() }).eq('id', certificate_id).eq('approval_status', 'pending').select().single();
        if (error) return handleApprovalDbError(error, 'certificate', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Certificate rejected', certificate_id, reason: notes }, context.request, { startTime });
      }

      // ── Education Approvals ──
      case 'get-pending-education': {
        const isSchoolAdmin = user.roles?.includes('school_admin') || user.role === 'school_admin';
        const callerSchoolId = isSchoolAdmin ? await resolveCallerSchoolId(supabase, user) : null;
        if (!callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'School admin access required', context.request, { startTime });
        }

        const baseSelect = '*, learner:learners!education_learner_id_fkey!inner(id, name, email, school_id, university_college_id)';
        const [pendingRes, reviewedRes] = await Promise.all([
          supabase
            .from('education')
            .select(baseSelect)
            .eq('learner.school_id', callerSchoolId)
            .eq('approval_status', 'pending')
            .order('created_at', { ascending: false }),
          supabase
            .from('education')
            .select(baseSelect)
            .eq('learner.school_id', callerSchoolId)
            .neq('approval_status', 'pending')
            .order('updated_at', { ascending: false })
            .limit(200),
        ]);
        if (pendingRes.error) return apiDbError(pendingRes.error, context.request, { startTime });
        if (reviewedRes.error) return apiDbError(reviewedRes.error, context.request, { startTime });
        const combined = [...(pendingRes.data || []), ...(reviewedRes.data || [])];
        const validatedData = combined.filter(isRecordWithLearner);
        const results = filterAndFlattenBySchool(validatedData, callerSchoolId);
        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-education': {
        const { education_id, notes } = params;
        if (!education_id) return apiError(400, 'VALIDATION_ERROR', 'Missing education_id', context.request, { startTime });

        const isSchoolAdmin = user.roles?.includes('school_admin') || user.role === 'school_admin';
        const callerSchoolId = isSchoolAdmin ? await resolveCallerSchoolId(supabase, user) : null;
        if (!callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'School admin access required', context.request, { startTime });
        }

        const { data: existing, error: fetchErr } = await supabase
          .from('education')
          .select('id, learner_id, learner:learners!education_learner_id_fkey(school_id)')
          .eq('id', education_id)
          .maybeSingle();
        if (fetchErr) return apiDbError(fetchErr, context.request, { startTime });
        if (!existing) return apiError(404, 'NOT_FOUND', 'Education record not found', context.request, { startTime });

        const learner = Array.isArray((existing as any).learner) ? (existing as any).learner[0] : (existing as any).learner;
        if (learner?.school_id !== callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'Education record does not belong to your school', context.request, { startTime });
        }

        const { error } = await supabase.from('education').update({ approval_status: 'approved', approved_by: user.id, approved_at: new Date().toISOString(), approval_notes: notes || null, updated_at: new Date().toISOString() }).eq('id', education_id).eq('learner_id', (existing as any).learner_id).eq('approval_status', 'pending').select().single();
        if (error) return handleApprovalDbError(error, 'education', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Education approved', education_id }, context.request, { startTime });
      }

      case 'reject-education': {
        const { education_id, notes } = params;
        if (!education_id) return apiError(400, 'VALIDATION_ERROR', 'Missing education_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason is required', context.request, { startTime });

        const isSchoolAdmin = user.roles?.includes('school_admin') || user.role === 'school_admin';
        const callerSchoolId = isSchoolAdmin ? await resolveCallerSchoolId(supabase, user) : null;
        if (!callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'School admin access required', context.request, { startTime });
        }

        const { data: existing, error: fetchErr } = await supabase
          .from('education')
          .select('id, learner_id, learner:learners!education_learner_id_fkey(school_id)')
          .eq('id', education_id)
          .maybeSingle();
        if (fetchErr) return apiDbError(fetchErr, context.request, { startTime });
        if (!existing) return apiError(404, 'NOT_FOUND', 'Education record not found', context.request, { startTime });

        const learner = Array.isArray((existing as any).learner) ? (existing as any).learner[0] : (existing as any).learner;
        if (learner?.school_id !== callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'Education record does not belong to your school', context.request, { startTime });
        }

        const { error } = await supabase.from('education').update({ approval_status: 'rejected', rejected_by: user.id, rejected_at: new Date().toISOString(), approval_notes: notes, updated_at: new Date().toISOString() }).eq('id', education_id).eq('learner_id', (existing as any).learner_id).eq('approval_status', 'pending').select().single();
        if (error) return handleApprovalDbError(error, 'education', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Education rejected', education_id, reason: notes }, context.request, { startTime });
      }

      // ── Skill Approvals ──
      case 'get-pending-skills': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.from('skills').select('*, learner:learners!skills_learner_id_fkey(*)').order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        const validatedData = Array.isArray(data) && data.every(isRecordWithLearner) ? data : [];
        const results = filterAndFlattenBySchool(validatedData, school_id);
        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-skill': {
        const { skill_id, approver_id, notes } = params;
        if (!skill_id) return apiError(400, 'VALIDATION_ERROR', 'Missing skill_id', context.request, { startTime });
        const { error } = await supabase.from('skills').update({ approval_status: 'approved', approved_by: approver_id || user.id, approved_at: new Date().toISOString(), approval_notes: notes || null, updated_at: new Date().toISOString() }).eq('id', skill_id).eq('approval_status', 'pending').select().single();
        if (error) return handleApprovalDbError(error, 'skill', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Skill approved', skill_id }, context.request, { startTime });
      }

      case 'reject-skill': {
        const { skill_id, rejector_id, notes } = params;
        if (!skill_id) return apiError(400, 'VALIDATION_ERROR', 'Missing skill_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason is required', context.request, { startTime });
        const { error } = await supabase.from('skills').update({ approval_status: 'rejected', rejected_by: rejector_id || user.id, rejected_at: new Date().toISOString(), approval_notes: notes, updated_at: new Date().toISOString() }).eq('id', skill_id).eq('approval_status', 'pending').select().single();
        if (error) return handleApprovalDbError(error, 'skill', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Skill rejected', skill_id, reason: notes }, context.request, { startTime });
      }

      // ── Achievement Approvals ──
      case 'get-pending-achievements': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.from('achievements').select('*, learner:learners!achievements_learner_id_fkey(*)').eq('approval_status', 'pending').order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        const validatedData = Array.isArray(data) && data.every(isRecordWithLearner) ? data : [];
        const results = filterAndFlattenBySchool(validatedData, school_id);
        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-achievement': {
        const { achievement_id, approver_id, notes } = params;
        if (!achievement_id) return apiError(400, 'VALIDATION_ERROR', 'Missing achievement_id', context.request, { startTime });
        const { error } = await supabase.from('achievements').update({ approval_status: 'approved', approved_by: approver_id || user.id, approved_at: new Date().toISOString(), approval_notes: notes || null, updated_at: new Date().toISOString() }).eq('id', achievement_id).eq('approval_status', 'pending').select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true, message: 'Achievement approved', achievement_id }, context.request, { startTime });
      }

      case 'reject-achievement': {
        const { achievement_id, rejector_id, notes } = params;
        if (!achievement_id) return apiError(400, 'VALIDATION_ERROR', 'Missing achievement_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason is required', context.request, { startTime });
        const { error } = await supabase.from('achievements').update({ approval_status: 'rejected', rejected_by: rejector_id || user.id, rejected_at: new Date().toISOString(), approval_notes: notes, updated_at: new Date().toISOString() }).eq('id', achievement_id).eq('approval_status', 'pending').select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true, message: 'Achievement rejected', achievement_id, reason: notes }, context.request, { startTime });
      }

      // ── Project Approvals ──
      case 'get-pending-projects': {
        // Derive caller's school ID (not from request body)
        const callerSchoolId = await resolveCallerSchoolId(supabase, user);
        if (!callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'School admin access required', context.request, { startTime });
        }

        const { data, error } = await supabase.from('projects').select('*, learner:learners!projects_learner_id_fkey(*), gallery:gallery_publications(gallery_cover_image, gallery_images, gallery_description, gallery_video_url, gallery_status, enable_gallery, id)').eq('approval_authority', 'school_admin').order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });

        const validatedData = Array.isArray(data) && data.every(isRecordWithLearner) ? data : [];
        let results = filterAndFlattenBySchool(validatedData, callerSchoolId, null, true);

        if (results.length === 0) {
          const { data: fb } = await supabase.from('projects').select('*, learner:learners!projects_learner_id_fkey(*), gallery:gallery_publications(gallery_cover_image, gallery_images, gallery_description, gallery_video_url, gallery_status, enable_gallery, id)').order('created_at', { ascending: false });
          if (fb) {
            const fallback = (fb as RecordWithLearner[]).filter((p) => {
              const l = Array.isArray(p.learner) ? p.learner[0] : p.learner;
              return l?.school_id === callerSchoolId && l?.learner_type !== 'learner';
            });
            results = filterAndFlattenBySchool(fallback, callerSchoolId, null, true).map(r => ({ ...r, _needsApprovalAuthorityFix: true as const }));
          }
        }
        return apiSuccess(results, context.request, { startTime });
      }

      case 'approve-project': {
        const { project_id, notes } = params;
        if (!project_id) return apiError(400, 'VALIDATION_ERROR', 'Missing project_id', context.request, { startTime });

        // Verify caller is a school admin
        const isSchoolAdmin = user.roles?.includes('school_admin') || user.role === 'school_admin';
        if (!isSchoolAdmin) {
          return apiError(403, 'FORBIDDEN', 'School admin access required', context.request, { startTime });
        }

        // Resolve caller's school ID (returns null if not a school admin)
        const callerSchoolId = await resolveCallerSchoolId(supabase, user);
        if (!callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'School admin access required', context.request, { startTime });
        }

        // Verify project belongs to caller's school
        const { data: existing, error: fetchErr } = await supabase
          .from('projects')
          .select('id, learner_id, learner:learners!projects_learner_id_fkey(school_id)')
          .eq('id', project_id)
          .maybeSingle();
        
        if (fetchErr) return apiDbError(fetchErr, context.request, { startTime });
        if (!existing) return apiError(404, 'NOT_FOUND', 'Project not found', context.request, { startTime });

        const learner = Array.isArray((existing as any).learner) ? (existing as any).learner[0] : (existing as any).learner;
        
        if (learner?.school_id !== callerSchoolId) {
          return apiError(403, 'FORBIDDEN', 'Project does not belong to your school', context.request, { startTime });
        }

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
          .eq('learner_id', (existing as any).learner_id)
          .eq('approval_status', 'pending')
          .select()
          .single();
        if (error) return handleApprovalDbError(error, 'project', context.request, { startTime });

        // TSD-1: When institution admin approves, update gallery_publications (must succeed for data consistency)
        const galleryResult = await promoteGalleryOnApproval(supabase, 'project', project_id, user.id);
        if (!galleryResult.success) {
          console.error(`Gallery promotion failed for project ${project_id}: ${galleryResult.error}`);
          return apiError(500, 'INTERNAL_ERROR', `Project approved but gallery promotion failed: ${galleryResult.error}. Please retry the approval.`, context.request, { startTime });
        }

        return apiSuccess({ success: true, message: 'Project approved', project_id }, context.request, { startTime });
      }

      case 'reject-project': {
        const { project_id, rejector_id, notes } = params;
        if (!project_id) return apiError(400, 'VALIDATION_ERROR', 'Missing project_id', context.request, { startTime });
        if (!notes?.trim()) return apiError(400, 'VALIDATION_ERROR', 'Rejection reason is required', context.request, { startTime });
        const { error } = await supabase.from('projects').update({ approval_status: 'rejected', rejected_by: rejector_id || user.id, rejected_at: new Date().toISOString(), approval_notes: notes, updated_at: new Date().toISOString() }).eq('id', project_id).eq('approval_status', 'pending').select().single();
        if (error) return handleApprovalDbError(error, 'project', context.request, { startTime });
        return apiSuccess({ success: true, message: 'Project rejected', project_id, reason: notes }, context.request, { startTime });
      }

      // ── Curriculum ──
      case 'copy-curriculum-template': {
        const scope = await resolveCurriculumSchool(supabase, user);
        if (!scope.isAdmin || params.target_school_id !== scope.schoolId)
          return apiError(403, 'FORBIDDEN', 'Curricula can only be copied within your own school.', context.request);
        const source = await supabase.from('curriculums').select('id').eq('id', params.source_curriculum_id).eq('school_id', scope.schoolId).maybeSingle();
        if (source.error) return apiDbError(source.error, context.request);
        if (!source.data) return apiError(404, 'NOT_FOUND', 'Source curriculum not found in your school.', context.request);
        params.created_by = user.id;
        const { source_curriculum_id, target_school_id, target_subject, target_class, target_academic_year, created_by } = params;
        if (!source_curriculum_id) return apiError(400, 'VALIDATION_ERROR', 'Missing source_curriculum_id', context.request, { startTime });
        const { data, error } = await supabase.rpc('copy_curriculum_template', {
          p_source_curriculum_id: source_curriculum_id,
          p_target_school_id: target_school_id,
          p_target_subject: target_subject,
          p_target_class: target_class,
          p_target_academic_year: target_academic_year,
          p_created_by: created_by || user.id,
        });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      // ── Timetable Operations ──
      case 'create-timetable-slot': {
        const { slot_data } = params;
        if (!slot_data) return apiError(400, 'VALIDATION_ERROR', 'Missing slot_data', context.request, { startTime });
        const { error } = await supabase.from('timetable_slots').insert(slot_data);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'delete-timetable-slot': {
        const { slot_id } = params;
        if (!slot_id) return apiError(400, 'VALIDATION_ERROR', 'Missing slot_id', context.request, { startTime });
        const { error } = await supabase.from('timetable_slots').delete().eq('id', slot_id);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'calculate-teacher-workload': {
        const { teacher_id, timetable_id } = params;
        if (!teacher_id || !timetable_id) return apiError(400, 'VALIDATION_ERROR', 'Missing teacher_id or timetable_id', context.request, { startTime });
        const { data, error } = await supabase.rpc('calculate_teacher_workload', { p_teacher_id: teacher_id, p_timetable_id: timetable_id });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data && data.length > 0 ? data[0] : null, context.request, { startTime });
      }

      case 'get-timetable-slots': {
        const { timetable_id, educator_id, class_id } = params;
        let query = supabase.from('timetable_slots').select('*, school_classes:class_id(*), school_educators:educator_id(*)');
        if (timetable_id) query = query.eq('timetable_id', timetable_id);
        if (educator_id) query = query.eq('educator_id', educator_id);
        if (class_id) query = query.eq('class_id', class_id);
        query = query.order('day_of_week').order('period_number');
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'get-timetable-conflicts': {
        const { timetable_id, teacher_id, resolved } = params;
        let query = supabase.from('timetable_conflicts').select('*');
        if (timetable_id) query = query.eq('timetable_id', timetable_id);
        if (teacher_id) query = query.eq('teacher_id', teacher_id);
        if (resolved !== undefined) query = query.eq('resolved', resolved);
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'get-or-create-timetable': {
        const { academic_year, status, school_id, ...createParams } = params;
        const year = academic_year || `${new Date().getFullYear()}-${new Date().getFullYear() + 1}`;
        let query = supabase.from('timetables').select('id, status').eq('academic_year', year);
        if (school_id) query = query.eq('school_id', school_id);
        query = query.order('status', { ascending: false }).order('created_at', { ascending: false }).limit(1).maybeSingle();
        const { data: existing } = await query;
        if (existing) return apiSuccess(existing, context.request, { startTime });
        const { data: newTimetable, error } = await supabase.from('timetables').insert({ school_id, academic_year: year, term: createParams.term || 'Term 1', start_date: createParams.start_date, end_date: createParams.end_date, status: status || 'draft' }).select('id, status').single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(newTimetable, context.request, { startTime });
      }

      case 'update-timetable-slot': {
        const { id, ...slotUpdates } = params;
        if (!id) return apiError(400, 'VALIDATION_ERROR', 'Missing slot id', context.request, { startTime });
        const { error } = await supabase.from('timetable_slots').update(slotUpdates).eq('id', id);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'batch-create-slots': {
        const { slots } = params;
        if (!slots || !Array.isArray(slots) || slots.length === 0) return apiError(400, 'VALIDATION_ERROR', 'Missing or invalid slots array', context.request, { startTime });
        const { error } = await supabase.from('timetable_slots').insert(slots);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true, count: slots.length }, context.request, { startTime });
      }

      case 'publish-timetable': {
        const { timetable_id } = params;
        if (!timetable_id) return apiError(400, 'VALIDATION_ERROR', 'Missing timetable_id', context.request, { startTime });
        const { error } = await supabase.from('timetables').update({ status: 'published' }).eq('id', timetable_id);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      // ── Teachers ──
      case 'get-teachers': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.from('school_educators').select('*').eq('school_id', school_id).order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'get-teachers-dropdown': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.from('school_educators').select('id, teacher_id, first_name, last_name').eq('school_id', school_id).eq('account_status', 'active').order('first_name');
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'update-teacher-status': {
        const { teacher_id, onboarding_status } = params;
        if (!teacher_id || !onboarding_status) return apiError(400, 'VALIDATION_ERROR', 'Missing teacher_id or onboarding_status', context.request, { startTime });
        const { error } = await supabase.from('school_educators').update({ onboarding_status }).eq('id', teacher_id);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'update-teacher-document-urls': {
        const { teacher_id, degree_certificate_url, id_proof_url, experience_letters_url } = params;
        if (!teacher_id) return apiError(400, 'VALIDATION_ERROR', 'Missing teacher_id', context.request, { startTime });
        // Only teachers of the caller's own school can be updated.
        const callerSchoolId = await resolveCallerSchoolId(supabase, user);
        if (!callerSchoolId) return apiError(403, 'FORBIDDEN', 'School not found for admin', context.request, { startTime });
        const updates: Record<string, unknown> = {};
        if (degree_certificate_url !== undefined) updates.degree_certificate_url = degree_certificate_url;
        if (id_proof_url !== undefined) updates.id_proof_url = id_proof_url;
        if (experience_letters_url !== undefined) updates.experience_letters_url = experience_letters_url;
        const { data: updated, error } = await supabase.from('school_educators').update(updates)
          .eq('id', teacher_id).eq('school_id', callerSchoolId).select('id');
        if (error) return apiDbError(error, context.request, { startTime });
        if (!updated?.length) return apiError(404, 'NOT_FOUND', 'Teacher not found in your school', context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      // ── Teacher bulk CSV import (rows are re-validated by the SSO worker) ──
      case 'bulk-teacher-precheck': {
        const emails = stringList(params.emails, true);
        const employeeIds = stringList(params.employee_ids);
        if (!emails || !employeeIds) return apiError(400, 'VALIDATION_ERROR', `emails and employee_ids must be lists of at most ${MAX_TEACHER_IMPORT_ROWS} strings`, context.request, { startTime });
        const schoolId = await resolveCallerSchoolId(supabase, user);
        if (!schoolId) return apiError(403, 'FORBIDDEN', 'School not found for admin', context.request, { startTime });

        const existingEmails = new Set<string>();
        const existingEmployeeIds = new Set<string>();
        if (emails.length > 0) {
          // One teacher profile per account, so an email used at any school (or by any user) is taken.
          const [educators, users] = await Promise.all([
            supabase.from('school_educators').select('email').in('email', emails),
            supabase.from('users').select('email').in('email', emails),
          ]);
          if (educators.error) return apiDbError(educators.error, context.request, { startTime });
          if (users.error) return apiDbError(users.error, context.request, { startTime });
          for (const row of [...(educators.data ?? []), ...(users.data ?? [])]) {
            if (typeof row.email === 'string') existingEmails.add(row.email.toLowerCase());
          }
        }
        if (employeeIds.length > 0) {
          const { data, error } = await supabase.from('school_educators').select('employee_id')
            .eq('school_id', schoolId).in('employee_id', employeeIds);
          if (error) return apiDbError(error, context.request, { startTime });
          for (const row of data ?? []) if (typeof row.employee_id === 'string') existingEmployeeIds.add(row.employee_id);
        }
        return apiSuccess({
          existing_emails: emails.filter((e) => existingEmails.has(e)),
          existing_employee_ids: employeeIds.filter((id) => existingEmployeeIds.has(id)),
        }, context.request, { startTime });
      }

      case 'bulk-upload-teacher-csv': {
        const csvData = params.csv_data;
        if (typeof csvData !== 'string' || !csvData.trim()) return apiError(400, 'VALIDATION_ERROR', 'Missing csv_data', context.request, { startTime });
        if (new TextEncoder().encode(csvData).length > MAX_TEACHER_IMPORT_BYTES) return apiError(400, 'VALIDATION_ERROR', 'CSV is larger than 1 MB', context.request, { startTime });
        const dataRows = csvData.trim().split(/\r?\n/).filter((line) => line.trim()).length - 1;
        if (dataRows < 1) return apiError(400, 'VALIDATION_ERROR', 'CSV has no teacher rows', context.request, { startTime });
        if (dataRows > MAX_TEACHER_IMPORT_ROWS) return apiError(400, 'VALIDATION_ERROR', `CSV exceeds the ${MAX_TEACHER_IMPORT_ROWS} row limit`, context.request, { startTime });

        const schoolId = await resolveCallerSchoolId(supabase, user);
        if (!schoolId) return apiError(403, 'FORBIDDEN', 'School not found for admin', context.request, { startTime });
        const { data: school, error: schoolError } = await supabase.from('organizations').select('id')
          .eq('id', schoolId).eq('organization_type', 'school').maybeSingle();
        if (schoolError) return apiDbError(schoolError, context.request, { startTime });
        if (!school) return apiError(403, 'FORBIDDEN', 'School not found for admin', context.request, { startTime });

        const sso = (context.env as Record<string, unknown>).SSO_SERVICE as TeacherBulkImportRpc | undefined;
        if (!sso?.queueBulkTeacherUpload) return apiError(500, 'SSO_ERROR', 'Teacher bulk import is not available yet', context.request, { startTime });
        let result: Awaited<ReturnType<TeacherBulkImportRpc['queueBulkTeacherUpload']>>;
        try {
          result = await sso.queueBulkTeacherUpload({ csv_data: csvData, organization_id: schoolId, admin_id: user.id });
        } catch {
          return apiError(500, 'QUEUE_ERROR', 'Failed to queue the teacher import. Please try again.', context.request, { startTime });
        }
        if (!result.success || !result.batch_id) return apiError(500, 'QUEUE_ERROR', result.error || 'Failed to queue the teacher import', context.request, { startTime });
        return apiSuccess({ batch_id: result.batch_id, status: 'processing' }, context.request, { startTime });
      }

      case 'bulk-upload-teacher-status':
      case 'bulk-upload-teacher-errors': {
        const batchId = params.batch_id;
        if (typeof batchId !== 'string' || !batchId) return apiError(400, 'VALIDATION_ERROR', 'Missing batch_id', context.request, { startTime });
        const schoolId = await resolveCallerSchoolId(supabase, user);
        if (!schoolId) return apiError(403, 'FORBIDDEN', 'School not found for admin', context.request, { startTime });
        const sso = (context.env as Record<string, unknown>).SSO_SERVICE as TeacherBulkImportRpc | undefined;
        if (!sso?.getBulkUploadStatus) return apiError(500, 'SSO_ERROR', 'SSO_SERVICE not configured', context.request, { startTime });
        let batch: Awaited<ReturnType<TeacherBulkImportRpc['getBulkUploadStatus']>>;
        try {
          batch = await sso.getBulkUploadStatus(batchId);
        } catch {
          return apiError(500, 'SSO_ERROR', 'Failed to check the import status', context.request, { startTime });
        }
        // Ownership check: another school's batch looks exactly like a missing one.
        if (!batch || batch.organization_id !== schoolId) return apiError(404, 'NOT_FOUND', 'Import not found', context.request, { startTime });
        const errors = batch.errors ?? [];
        if (action === 'bulk-upload-teacher-errors') {
          return apiSuccess({ batch_id: batch.batch_id, errors, total_errors: errors.length }, context.request, { startTime });
        }
        const total = batch.total_rows || 0;
        const processed = batch.processed_rows || 0;
        const successCount = batch.success_count || 0;
        // Logins are created first; the school_educators rows arrive a little later through
        // auth-sync-consumer (teacher.created). Count the rows that exist so the UI can wait for them.
        let profilesReady: number | null = null;
        if (batch.status === 'completed' && successCount > 0 && batch.created_at) {
          const { count, error } = await supabase.from('school_educators')
            .select('id', { count: 'exact', head: true })
            .eq('school_id', schoolId)
            .eq('metadata->>source', 'bulk_teacher_import')
            .gte('created_at', batch.created_at);
          if (!error && typeof count === 'number') profilesReady = Math.min(count, successCount);
        }
        return apiSuccess({
          batch_id: batch.batch_id,
          status: batch.status,
          total_rows: total,
          processed_rows: processed,
          success_count: successCount,
          failed_count: batch.failed_count || 0,
          pending_count: Math.max(0, total - processed),
          progress_percentage: total > 0 ? Math.round((processed / total) * 100) : 0,
          created_at: batch.created_at,
          completed_at: batch.completed_at ?? null,
          errors_count: errors.length,
          profiles_ready: profilesReady,
        }, context.request, { startTime });
      }

      // ── Subjects ──
      case 'get-subjects': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.from('curriculum_subjects').select('id, name, description').eq('school_id', school_id).eq('is_active', true).order('display_order').order('name');
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      // ── Classes ──
      case 'get-classes': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.from('school_classes').select('id, name, grade, section, academic_year, room_no').eq('school_id', school_id).eq('account_status', 'active').order('grade').order('section');
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      // ── User role lookup ──
      case 'get-user-role': {
        // TODO(§7.5/7.10 frontend-resolver reconciliation): lookup endpoint returning
        // `users.role` by arbitrary user_id — NOT an in-handler authz decision, so not
        // a JWT replacement. Deferred (out of scope for 12.1).
        const { user_id } = params;
        const uid = (user_id || user?.id) as string;
        if (!uid) return apiError(400, 'VALIDATION_ERROR', 'Missing user_id', context.request, { startTime });
        const shadowRoles = await getShadowRoles(supabase, uid).catch(() => []);
        return apiSuccess({ role: pickPrimaryRole(shadowRoles) }, context.request, { startTime });
      }

      // ── School Educators by email ──
      case 'get-educator-by-email': {
        const { email } = params;
        if (!email) return apiError(400, 'VALIDATION_ERROR', 'Missing email', context.request, { startTime });
        const { data, error } = await supabase.from('school_educators').select('school_id, user_id').eq('email', email).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      // ── Organizations lookup ──
      case 'get-organization-by-admin': {
        const { admin_id, org_type, email } = params;
        const uid = admin_id || user?.id;
        let query = supabase.from('organizations').select('id, name, email').eq('organization_type', org_type || 'school');
        if (uid && email) {
          query = query.or(`admin_id.eq.${uid},email.ilike.${email}`);
        } else if (uid) {
          query = query.eq('admin_id', uid);
        } else if (email) {
          query = query.eq('email', email);
        }
        const { data, error } = await query.maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request, { startTime });
    }
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`[school-admin POST] action=${action}:`, errorMessage);
    return apiDbError(error, context.request, { startTime });
  }
});

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => {
  return apiMethodNotAllowed(context.request);
});
