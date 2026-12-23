import type { AuthenticatedPagesContext } from '../../lib/types';
import {authorizeProfileAction, ProfileAccessError} from '../../lib/learner-profile-access';

import { getContextUser, withAuth } from '../../lib/auth';
import { createLogger } from '../../lib/logger';
import { notifyRealtime } from '../../lib/realtime';
import { apiDbError, apiError, apiSuccess } from '../../lib/response';
import { getServiceClient } from '../../lib/supabase';
import { getShadowRoles, pickPrimaryRole } from '../../lib/user-roles';

const logger = createLogger('learner-profile-actions');

const REPORT_TYPE_SKILL_ASSESSMENT = 'skill_assessment';
const REPORT_TITLE_CAREER_ASSESSMENT = 'Career Assessment Report';

type GalleryContentType = 'project' | 'certificate';

function normalizeNullableText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeImageList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter(Boolean)
    .slice(0, 10); // Cap at 10 images
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((val, idx) => val === b[idx]);
}

/**
 * Validate gallery URL is from authorized storage origin.
 * Allows:
 * - https:// URLs to configured storage domain or /api/storage/document-access
 * - For document-access, requires key parameter to start with uploads/{userId}/gallery/
 */
function isValidGalleryUrl(url: string, userId: string): boolean {
  if (!url) return true; // null/empty is ok
  
  try {
    const parsed = new URL(url);
    
    // Require HTTPS
    if (parsed.protocol !== 'https:') {
      return false;
    }
    
    // Check for storage domain or document-access path
    // Accept: https://r2-bucket-domain/uploads/{userId}/gallery/...
    // Accept: https://app-domain/api/storage/document-access?key=uploads/{userId}/gallery/...
    const isDocAccessPath = parsed.pathname.includes('/api/storage/document-access');
    
    if (isDocAccessPath) {
      // Extract and validate key parameter
      const key = parsed.searchParams.get('key');
      if (!key) return false;
      // Key must start with uploads/{userId}/gallery/
      return key.startsWith(`uploads/${userId}/gallery/`);
    }
    
    // For direct R2 URLs, check if path starts with uploads/{userId}/gallery/
    return parsed.pathname.includes(`uploads/${userId}/gallery/`);
  } catch {
    return false; // Invalid URL
  }
}

/**
 * Validate gallery description length (max 1000 characters)
 */
function isValidGalleryDescription(text: string | null): boolean {
  if (!text) return true;
  return text.length <= 1000;
}

/**
 * Whitelist editable fields for projects on updates (strips restricted fields
 * like approval_status, enabled, verified_data, pending_edit_data, has_pending_edit, etc.)
 */
function whitelistProjectEditableFields(data: Record<string, any>): Record<string, any> {
  const editableFields = [
    'title',
    'description',
    'status',
    'start_date',
    'end_date',
    'duration',
    'tech_stack',
    'demo_link',
    'github_link',
    'certificate_url',
    'video_url',
    'ppt_url',
    'organization',
    'role',
  ];

  const result: Record<string, any> = {};
  for (const field of editableFields) {
    if (field in data) {
      result[field] = data[field];
    }
  }
  return result;
}

/**
 * Whitelist editable fields for certificates on updates (strips restricted fields
 * like approval_status, enabled, verified_data, pending_edit_data, has_pending_edit, etc.)
 */
function whitelistCertificateEditableFields(data: Record<string, any>): Record<string, any> {
  const editableFields = [
    'title',
    'issuer',
    'level',
    'credential_id',
    'link',
    'issued_on',
    'description',
    'status',
    'platform',
    'instructor',
    'category',
    'expiry_date',
  ];

  const result: Record<string, any> = {};
  for (const field of editableFields) {
    if (field in data) {
      result[field] = data[field];
    }
  }
  return result;
}

/**
 * Sync gallery_publications for a project or certificate without resetting
 * existing approval/withdrawal status when its gallery fields are unchanged.
 */
async function upsertGalleryPublicationRecord(params: {
  database: ReturnType<typeof getServiceClient>;
  contentType: GalleryContentType;
  itemId: string;
  userId: string;
  isB2C: boolean;
  galleryData?: Record<string, any>;
}): Promise<{ galleryPublicationId: string | null; galleryStatus: string; error: any }> {
  const { database, contentType, itemId, userId, isB2C, galleryData } = params;
  const fkColumn = contentType === 'project' ? 'project_id' : 'certificate_id';

  const nextCover = normalizeNullableText(galleryData?.galleryCoverImage);
  const nextImages = normalizeImageList(galleryData?.galleryImages);
  const nextDescription = normalizeNullableText(galleryData?.galleryDescription);
  const nextVideo =
    contentType === 'project' ? normalizeNullableText(galleryData?.galleryVideoUrl) : null;

  // Validate gallery URLs for security: must be from storage origin or document-access path
  if (nextCover && !isValidGalleryUrl(nextCover, userId)) {
    return { galleryPublicationId: null, galleryStatus: 'none', error: new Error('Invalid gallery cover image URL') };
  }
  for (const img of nextImages) {
    if (!isValidGalleryUrl(img, userId)) {
      return { galleryPublicationId: null, galleryStatus: 'none', error: new Error('Invalid gallery image URL') };
    }
  }
  if (nextVideo && !isValidGalleryUrl(nextVideo, userId)) {
    return { galleryPublicationId: null, galleryStatus: 'none', error: new Error('Invalid gallery video URL') };
  }
  
  // Validate gallery description length (max 1000 characters)
  if (!isValidGalleryDescription(nextDescription)) {
    return { galleryPublicationId: null, galleryStatus: 'none', error: new Error('Gallery description exceeds 1000 character limit') };
  }

  const hasGalleryContent = Boolean(
    nextCover || nextDescription || nextImages.length > 0 || nextVideo,
  );

  // Look up existing gallery row early - we need it for both content and no-content cases
  const { data: existingGallery, error: lookupErr } = await database
    .from('gallery_publications')
    .select(
      'id, gallery_cover_image, gallery_images, gallery_description, gallery_video_url, gallery_status, enable_gallery',
    )
    .eq('content_type', contentType)
    .eq(fkColumn, itemId)
    .eq('user_id', userId)
    .maybeSingle();

  if (lookupErr) {
    return { galleryPublicationId: null, galleryStatus: 'none', error: lookupErr };
  }

  // Handle case where learner cleared all gallery content
  if (!hasGalleryContent) {
    if (existingGallery) {
      // Row exists but content was cleared: update to withdrawn state
      const { error: withdrawErr } = await database
        .from('gallery_publications')
        .update({
          gallery_cover_image: null,
          gallery_images: [],
          gallery_description: null,
          gallery_video_url: null,
          enable_gallery: false,
          gallery_status: 'withdrawn',
          updated_at: new Date().toISOString(),
        })
        .eq('id', existingGallery.id);
      
      if (withdrawErr) {
        return { galleryPublicationId: null, galleryStatus: 'none', error: withdrawErr };
      }
    }
    // Return success whether row existed or not
    return { galleryPublicationId: existingGallery?.id || null, galleryStatus: 'withdrawn', error: null };
  }

  if (existingGallery) {
    const prevCover = normalizeNullableText(existingGallery.gallery_cover_image);
    const prevImages = normalizeImageList(existingGallery.gallery_images);
    const prevDescription = normalizeNullableText(existingGallery.gallery_description);
    const prevVideo =
      contentType === 'project' ? normalizeNullableText(existingGallery.gallery_video_url) : null;

    const unchanged =
      prevCover === nextCover &&
      prevDescription === nextDescription &&
      prevVideo === nextVideo &&
      arraysEqual(prevImages, nextImages);

    if (unchanged) {
      return {
        galleryPublicationId: existingGallery.id,
        galleryStatus: existingGallery.gallery_status || 'none',
        error: null,
      };
    }
  }

  const nowIso = new Date().toISOString();
  const isWithdrawn = Boolean(
    existingGallery &&
      (existingGallery.enable_gallery === false ||
        existingGallery.gallery_status === 'withdrawn'),
  );
  const nextEnableGallery = !isWithdrawn;
  const nextStatus = isWithdrawn ? 'withdrawn' : isB2C ? 'pending' : 'none';

  const galleryPayload: Record<string, any> = {
    content_type: contentType,
    [fkColumn]: itemId,
    user_id: userId,
    gallery_cover_image: nextCover,
    gallery_images: nextImages,
    gallery_description: nextDescription,
    gallery_video_url: nextVideo,
    enable_gallery: nextEnableGallery,
    gallery_status: nextStatus,
    gallery_approved_at: null,
    gallery_approved_by: null,
    gallery_rejection_reason: null,
    updated_at: nowIso,
  };

  if (nextEnableGallery && isB2C) {
    galleryPayload.gallery_consent_at = nowIso;
    galleryPayload.gallery_consent_by = userId;
  } else {
    galleryPayload.gallery_consent_at = null;
    galleryPayload.gallery_consent_by = null;
  }

  if (existingGallery) {
    const { error: galleryErr } = await database
      .from('gallery_publications')
      .update(galleryPayload)
      .eq('id', existingGallery.id);
    if (galleryErr) {
      return { galleryPublicationId: null, galleryStatus: 'none', error: galleryErr };
    }
    return {
      galleryPublicationId: existingGallery.id,
      galleryStatus: nextStatus,
      error: null,
    };
  }

  galleryPayload.created_at = nowIso;
  
  try {
    const { data: newGallery, error: galleryErr } = await database
      .from('gallery_publications')
      .insert(galleryPayload)
      .select('id')
      .single();
    
    if (galleryErr) {
      // Check if error is a unique constraint violation (PostgreSQL error code 23505)
      // This can happen with concurrent saves: both threads pass the maybeSingle() check
      // and both try to insert, but only one succeeds. The other needs to handle this gracefully.
      if (galleryErr.code === '23505') {
        // Re-read the gallery record that was just created by the concurrent thread
        const { data: existingGallery, error: retryErr } = await database
          .from('gallery_publications')
          .select('id, gallery_status')
          .eq('content_type', contentType)
          .eq(fkColumn, itemId)
          .eq('user_id', userId)
          .maybeSingle();
        
        if (retryErr) {
          return { galleryPublicationId: null, galleryStatus: 'none', error: retryErr };
        }
        
        if (existingGallery) {
          // Update the existing record with our data instead
          const { error: updateErr } = await database
            .from('gallery_publications')
            .update(galleryPayload)
            .eq('id', existingGallery.id);
          
          if (updateErr) {
            return { galleryPublicationId: null, galleryStatus: 'none', error: updateErr };
          }
          
          return {
            galleryPublicationId: existingGallery.id,
            galleryStatus: nextStatus,
            error: null,
          };
        }
      }
      
      return { galleryPublicationId: null, galleryStatus: 'none', error: galleryErr };
    }
    
    return {
      galleryPublicationId: newGallery.id,
      galleryStatus: nextStatus,
      error: null,
    };
  } catch (err) {
    return { 
      galleryPublicationId: null, 
      galleryStatus: 'none', 
      error: err instanceof Error ? err : new Error(String(err)) 
    };
  }
}

const handleProfileAction = async (context: AuthenticatedPagesContext) => {
  const env = context.env as Record<string, string>;
  const database = getServiceClient(env as any);

  let body: Record<string, any>;
  try { body = await context.request.json() as any; } catch { return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON', context.request); }

  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError(400, 'VALIDATION_ERROR', 'Invalid request', context.request);
  const { action, ...input } = body;
  if (typeof action !== 'string' || !action) return apiError(400, 'VALIDATION_ERROR', 'Missing action', context.request);

  const startTime = Date.now();

  try {
    const {client: supabase, params} = await authorizeProfileAction(database, getContextUser(context), action, input);
    switch (action) {

      // ──────────────────────────────────────────────
      // PROFILE DATA — batched overview for admin profile drawer
      // ──────────────────────────────────────────────

      case 'fetch-learner-overview': {
        const { learnerId, userId, email, schoolId, collegeId } = params;
        if (!learnerId && !userId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId or userId', context.request, { startTime });

        const id = learnerId || userId;

        const [
          experienceRes, trainingsRes, appliedJobsRes, savedJobsRes,
          skillPassportsRes, learnerStreaksRes, learnerAssignmentsRes,
          attendanceRecordsRes, collegeEventsRes, skillsRes, educationRes,
          internshipsRes, clubCertsRes, competitionRes, skillBadgesRes,
          courseProgressRes, quizProgressRes, careerConvRes, searchHistoryRes,
          profileViewsRes, notificationsRes, conversationsRes, placementsRes,
          pipelineRes, interviewsRes, personalAssessRes,
        ] = await Promise.allSettled([
          supabase.from('experience').select('*').eq('learner_id', id).order('start_date', { ascending: false }),
          supabase.from('trainings').select('*').eq('learner_id', id).order('created_at', { ascending: false }),
          supabase.from('applied_jobs').select('*, opportunity:opportunities(title, company_name, location, employment_type)').eq('learner_id', userId || id).order('applied_at', { ascending: false }).limit(10),
          supabase.from('saved_jobs').select('*, opportunity:opportunities(title, company_name, location)').eq('learner_id', userId || id).order('saved_at', { ascending: false }).limit(10),
          supabase.from('skill_passports').select('*').eq('learnerId', userId || id).maybeSingle(),
          supabase.from('learner_streaks').select('*').eq('learner_id', id).maybeSingle(),
          supabase.from('learner_assignments').select('*, assignment:assignments(title, course_name, due_date, total_points)').eq('learner_id', userId || id).order('assigned_date', { ascending: false }).limit(10),
          schoolId ? supabase.from('attendance_records').select('*').is('assessment_id',null).eq('learner_id', id).order('date', { ascending: false }).limit(30) : Promise.resolve({ data: [] }),
          collegeId ? supabase.from('college_event_registrations').select('*, event:college_events(title, event_type, start_date, end_date, venue)').eq('learner_id', id).order('registered_at', { ascending: false }) : Promise.resolve({ data: [] }),
          supabase.from('skills').select('*').eq('learner_id', id).order('created_at', { ascending: false }),
          supabase.from('education').select('*').eq('learner_id', id).order('year_of_passing', { ascending: false }),
          supabase.from('internships').select('*').eq('learner_id', userId || id).order('start_date', { ascending: false }),
          supabase.from('club_certificates').select('*, club:clubs(name), competition:competitions(name)').eq('learner_email', email || '').order('issued_date', { ascending: false }),
          supabase.from('competition_results').select('*, competition:competitions(name, level, category, competition_date)').eq('learner_email', email || '').order('recorded_at', { ascending: false }),
          supabase.from('learner_skill_badges').select('*, badge:skill_badges(name, description, icon, category, level)').eq('learner_email', email || '').order('earned_at', { ascending: false }),
          supabase.from('learner_course_progress').select('*, course:courses(title, code), lesson:lessons(title)').eq('learner_id', userId || id).order('last_accessed', { ascending: false }).limit(20),
          supabase.from('learner_quiz_progress').select('*').eq('learner_id', userId || id).order('started_at', { ascending: false }).limit(10),
          supabase.from('career_ai_conversations').select('id, title, created_at, updated_at').eq('learner_id', userId || id).order('updated_at', { ascending: false }).limit(10),
          supabase.from('search_history').select('*').eq('learner_id', userId || id).order('last_searched_at', { ascending: false }).limit(10),
          supabase.from('profile_views').select('*').eq('learner_id', userId || id).order('viewed_at', { ascending: false }).limit(20),
          supabase.from('notifications').select('*').eq('recipient_id', userId || id).order('created_at', { ascending: false }).limit(20),
          supabase.from('conversations').select('*').eq('learner_id', userId || id).order('last_message_at', { ascending: false }).limit(10),
          supabase.from('placements').select('*, recruiter:recruiters(name)').eq('learnerId', userId || id).order('hiredDate', { ascending: false }),
          supabase.from('pipeline_candidates').select('*, opportunity:opportunities(title, company_name)').eq('learner_id', userId || id).order('stage_changed_at', { ascending: false }),
          supabase.from('interviews').select('*').eq('learner_id', userId || id).order('date', { ascending: false }),
          supabase.from('personal_assessment_results').select('*').eq('learner_id', id).order('created_at', { ascending: false }),
        ]);

        const extract = (r: PromiseSettledResult<any>) => r.status === 'fulfilled' ? (r.value.data || []) : [];

        return apiSuccess({
          experience: extract(experienceRes),
          trainings: extract(trainingsRes),
          appliedJobs: extract(appliedJobsRes),
          savedJobs: extract(savedJobsRes),
          skillPassports: skillPassportsRes.status === 'fulfilled' ? skillPassportsRes.value.data || null : null,
          learnerStreaks: learnerStreaksRes.status === 'fulfilled' ? learnerStreaksRes.value.data || null : null,
          learnerAssignments: extract(learnerAssignmentsRes),
          attendanceRecords: extract(attendanceRecordsRes),
          collegeEventRegistrations: extract(collegeEventsRes),
          skills: extract(skillsRes),
          education: extract(educationRes),
          internships: extract(internshipsRes),
          clubCertificates: extract(clubCertsRes),
          competitionResults: extract(competitionRes),
          learnerSkillBadges: extract(skillBadgesRes),
          learnerCourseProgress: extract(courseProgressRes),
          learnerQuizProgress: extract(quizProgressRes),
          careerAiConversations: extract(careerConvRes),
          searchHistory: extract(searchHistoryRes),
          profileViews: extract(profileViewsRes),
          notifications: extract(notificationsRes),
          conversations: extract(conversationsRes),
          placements: extract(placementsRes),
          pipelineCandidates: extract(pipelineRes),
          interviews: extract(interviewsRes),
          personalAssessmentResults: extract(personalAssessRes),
        }, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER PROFILE DATA (individual table reads)
      // ──────────────────────────────────────────────

      case 'fetch-trainings': {
        const { learnerId, filters } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        let query = supabase.from('trainings').select('*').eq('learner_id', learnerId);
        if (filters?.status) query = query.eq('status', filters.status);
        if (filters?.approval_status) {
          if (Array.isArray(filters.approval_status)) {
            query = query.in('approval_status', filters.approval_status);
          } else {
            query = query.eq('approval_status', filters.approval_status);
          }
        }
        if (filters?.search) query = query.or(`title.ilike.%${filters.search}%,organization.ilike.%${filters.search}%`);
        if (filters?.sortField) query = query.order(filters.sortField, { ascending: filters.sortAsc !== false });
        else query = query.order('created_at', { ascending: false });
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-course-enrollments': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('course_enrollments').select('*').eq('learner_id', learnerId).order('enrolled_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-learner-course-progress': {
        const { learnerId, userId } = params;
        const ids = [...new Set([userId, learnerId].filter(Boolean))];
        if (!ids.length) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId or userId', context.request, { startTime });
        const { data, error } = await supabase
          .from('learner_course_progress')
          .select('*, course:courses(title, code, duration), lesson:lessons(lesson_id, title)')
          .in('learner_id', ids)
          .order('last_accessed', { ascending: false })
          .limit(50);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-course-modules': {
        const { courseIds } = params;
        if (!courseIds?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing courseIds', context.request, { startTime });
        const { data, error } = await supabase.from('course_modules').select('course_id, lessons:lessons(lesson_id)').in('course_id', courseIds);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-certificates-by-training': {
        const { trainingIds } = params;
        if (!trainingIds?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing trainingIds', context.request, { startTime });
        const { data, error } = await supabase.from('certificates').select('training_id, link').in('training_id', trainingIds).eq('enabled', true);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-certificates': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('certificates').select('*').eq('learner_id', learnerId).is('training_id', null).order('issued_on', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });

        // TSD-1: Merge gallery_publications data into each certificate
        const certs = data || [];
        if (certs.length > 0) {
          const certIds = certs.map((c: any) => c.id);
          const { data: galleryData, error: galleryError } = await database
            .from('gallery_publications')
            .select('certificate_id, gallery_cover_image, gallery_images, gallery_description, gallery_status, enable_gallery, id')
            .eq('content_type', 'certificate')
            .in('certificate_id', certIds);

          if (galleryError) {
            logger.error('certificate gallery query error', galleryError, { learnerId });
          }

          if (galleryData && galleryData.length > 0) {
            const galleryMap: Record<string, any> = {};
            galleryData.forEach((g: any) => { galleryMap[g.certificate_id] = g; });

            const merged = certs.map((c: any) => {
              const g = galleryMap[c.id];
              if (!g) return c;
              return {
                ...c,
                galleryCoverImage: g.gallery_cover_image || null,
                galleryImages: g.gallery_images || [],
                galleryDescription: g.gallery_description || null,
                gallery_status: g.gallery_status || null,
                enable_gallery: g.enable_gallery ?? true,
                gallery_publication_id: g.id || null,
              };
            });
            return apiSuccess(merged, context.request, { startTime });
          }
        }

        return apiSuccess(certs, context.request, { startTime });
      }

      case 'fetch-skills-by-training': {
        const { trainingIds } = params;
        if (!trainingIds?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing trainingIds', context.request, { startTime });
        const { data, error } = await supabase.from('skills').select('training_id, name, type, level, description').in('training_id', trainingIds).eq('enabled', true);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-learner-skills': {
        const { learnerId, skillType } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        let query = supabase.from('skills').select('*').eq('learner_id', learnerId);
        if (skillType) query = query.eq('type', skillType);
        const { data, error } = await query.order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-projects': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('projects').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });

        // TSD-1: Merge gallery_publications data into each project
        const projects = data || [];
        if (projects.length > 0) {
          const projectIds = projects.map((p: any) => p.id);
          const { data: galleryData, error: galleryError } = await database
            .from('gallery_publications')
            .select('project_id, gallery_cover_image, gallery_images, gallery_description, gallery_video_url, gallery_status, enable_gallery, id')
            .eq('content_type', 'project')
            .in('project_id', projectIds);

          if (galleryError) {
            logger.error('project gallery query error', galleryError, { learnerId });
          }

          if (galleryData && galleryData.length > 0) {
            const galleryMap: Record<string, any> = {};
            galleryData.forEach((g: any) => { galleryMap[g.project_id] = g; });

            const merged = projects.map((p: any) => {
              const g = galleryMap[p.id];
              if (!g) return p;
              return {
                ...p,
                galleryCoverImage: g.gallery_cover_image || null,
                galleryImages: g.gallery_images || [],
                galleryDescription: g.gallery_description || null,
                galleryVideoUrl: g.gallery_video_url || null,
                gallery_status: g.gallery_status || null,
                enable_gallery: g.enable_gallery ?? true,
                gallery_publication_id: g.id || null,
              };
            });
            return apiSuccess(merged, context.request, { startTime });
          }
        }

        return apiSuccess(projects, context.request, { startTime });
      }

      case 'fetch-learner-projects': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('learner_projects').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-learner-certificates': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('learner_certificates').select('*').eq('learner_id', learnerId).order('issued_on', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-skills': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('skills').select('*').eq('learner_id', learnerId).is('training_id', null).order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-education': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('education').select('*').eq('learner_id', learnerId).order('year_of_passing', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-experience': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('experience').select('*').eq('learner_id', learnerId).order('start_date', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-personal-assessment-results': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        let query = supabase.from('personal_assessment_results').select('*').eq('learner_id', learnerId);
        if (params.completedOnly === true) query = query.eq('status', 'completed');
        query = query.order('created_at', { ascending: false }).order('id', {ascending: false});
        if (params.completedOnly === true) query = query.limit(1);
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-learner-streaks': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('learner_streaks').select('*').eq('learner_id', learnerId).maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-skill-passports': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('skill_passports').select('*').eq('learnerId', learnerId).maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-applied-jobs': {
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data, error } = await supabase.from('applied_jobs').select('*, opportunity:opportunities(title, company_name, location, employment_type)').eq('learner_id', userId).order('applied_at', { ascending: false }).limit(10);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-saved-jobs': {
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data, error } = await supabase.from('saved_jobs').select('*, opportunity:opportunities(title, company_name, location)').eq('learner_id', userId).order('saved_at', { ascending: false }).limit(10);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-learner-assignments': {
        const { userId, limit: queryLimit } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        let query = supabase.from('learner_assignments').select('*, assignment:assignments(title, course_name, due_date, total_points)').eq('learner_id', userId).order('assigned_date', { ascending: false });
        if (queryLimit) query = query.limit(queryLimit);
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-attendance-records': {
        const { learnerId, startDate, endDate } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        let query = supabase.from('attendance_records').select('*').is('assessment_id',null).eq('learner_id', learnerId);
        if (startDate) query = query.gte('date', startDate);
        if (endDate) query = query.lte('date', endDate);
        const { data, error } = await query.order('date', { ascending: false }).limit(30);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-school-classes': {
        const { schoolId, grade, section } = params;
        if (!schoolId) return apiError(400, 'VALIDATION_ERROR', 'Missing schoolId', context.request, { startTime });
        let query = supabase.from('school_classes').select('id, grade, academic_year, school_id, section').eq('school_id', schoolId);
        if (grade) query = query.eq('grade', grade);
        if (section) query = query.eq('section', section);
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-school-class-by-id': {
        const { classId } = params;
        if (!classId) return apiError(400, 'VALIDATION_ERROR', 'Missing classId', context.request, { startTime });
        const { data, error } = await supabase.from('school_classes').select('grade, section, academic_year, school_id').eq('id', classId).single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'fetch-lesson-plans': {
        const { classId, schoolId } = params;
        if (!classId && !schoolId) return apiError(400, 'VALIDATION_ERROR', 'Missing classId or schoolId', context.request, { startTime });
        let query = supabase.from('lesson_plans').select('*, curriculum_chapters!inner(id, curriculum_id, curriculums!inner(id, school_id))');
        if (classId) query = query.eq('class_id', classId);
        if (schoolId) query = query.eq('curriculum_chapters.curriculums.school_id', schoolId);
        query = query.eq('status', 'approved');
        const { data, error } = await query.order('date', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-curriculums': {
        const { grade, schoolId } = params;
        if (!grade) return apiError(400, 'VALIDATION_ERROR', 'Missing grade', context.request, { startTime });
        let query = supabase.from('curriculums').select('*, curriculum_chapters(*, curriculum_learning_outcomes(*))').eq('class', grade).eq('status', 'approved');
        if (schoolId) query = query.eq('school_id', schoolId);
        const { data, error } = await query.order('academic_year', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // TABS — clubs, competitions, events, exams
      // ──────────────────────────────────────────────

      case 'fetch-club-memberships': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('club_memberships').select('*').eq('learner_id', learnerId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-competition-registrations': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('competition_registrations').select('*').eq('learner_id', learnerId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-college-events': {
        const { collegeId } = params;
        if (!collegeId) return apiError(400, 'VALIDATION_ERROR', 'Missing collegeId', context.request, { startTime });
        const { data, error } = await supabase.from('college_events').select('*').eq('college_id', collegeId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-exam-results': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('exam_results').select('*').eq('learner_id', learnerId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-assessment-results': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('assessment_results').select('*').eq('learner_id', learnerId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-mark-entries': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('mark_entries').select('*').eq('learner_id', learnerId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-exam-timetable': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('exam_timetable').select('*').eq('learner_id', learnerId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER ACADEMICS
      // ──────────────────────────────────────────────

      case 'fetch-curriculum': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('curriculum').select('*').eq('learner_id', learnerId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER PORTFOLIO
      // ──────────────────────────────────────────────

      case 'fetch-learner-portfolio': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const [projectsRes, certsRes, trainingsRes, enrollmentsRes, skillsRes] = await Promise.allSettled([
          supabase.from('projects').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false }),
          supabase.from('certificates').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false }),
          supabase.from('trainings').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false }),
          supabase.from('course_enrollments').select('*').eq('learner_id', learnerId).order('enrolled_at', { ascending: false }),
          supabase.from('skills').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false }),
        ]);
        const extract = (r: PromiseSettledResult<any>) => r.status === 'fulfilled' ? (r.value.data || []) : [];
        return apiSuccess({
          projects: extract(projectsRes),
          certificates: extract(certsRes),
          trainings: extract(trainingsRes),
          courseEnrollments: extract(enrollmentsRes),
          skills: extract(skillsRes),
        }, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // ADMISSION NOTE MODALS
      // ──────────────────────────────────────────────

      case 'fetch-school-educators': {
        const { email, userId } = params;
        if (!email && !userId) return apiError(400, 'VALIDATION_ERROR', 'Missing email or userId', context.request, { startTime });
        let sq = supabase.from('school_educators').select('id, first_name, last_name, email, school_id');
        if (userId) sq = sq.eq('user_id', userId);
        else sq = sq.eq('email', email);
        const { data, error } = await sq.maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-college-lecturers': {
        const { userId, email } = params;
        if (!userId && !email) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or email', context.request, { startTime });
        let query = supabase.from('college_lecturers').select('id, first_name, last_name, email, user_id');
        if (userId) query = query.eq('user_id', userId);
        if (email) query = query.eq('email', email);
        const { data, error } = await query.maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-organization': {
        const { orgId, type, adminId } = params;
        if (!orgId && !adminId) return apiError(400, 'VALIDATION_ERROR', 'Missing orgId or adminId', context.request, { startTime });
        let query = supabase.from('organizations').select('id, name, code, city, state, country, email, admin_id');
        if (type) query = query.eq('organization_type', type);
        if (orgId) query = query.eq('id', orgId);
        else query = query.eq('admin_id', adminId);
        const { data, error } = await query.maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'create-message': {
        const { conversationId, senderId, senderRole, messageContent, messageType } = params;
        if (!conversationId || !senderId || !messageContent) return apiError(400, 'VALIDATION_ERROR', 'Missing conversationId, senderId, or messageContent', context.request, { startTime });
        const { data, error } = await supabase.from('messages').insert({
          conversation_id: conversationId, sender_id: senderId,
          sender_role: senderRole || 'educator',
          message_content: messageContent, message_type: messageType || 'text',
          sent_at: new Date().toISOString(),
        }).select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        context.waitUntil(notifyRealtime(env as any, 'messages', 'INSERT', data));
        return apiSuccess(data, context.request, { startTime });
      }

      case 'update-conversation-last-message': {
        const { conversationId } = params;
        if (!conversationId) return apiError(400, 'VALIDATION_ERROR', 'Missing conversationId', context.request, { startTime });
        const lastMessageAt = new Date().toISOString();
        const { error } = await supabase.from('conversations').update({ last_message_at: lastMessageAt }).eq('id', conversationId);
        if (error) return apiDbError(error, context.request, { startTime });
        context.waitUntil(notifyRealtime(env as any, 'conversations', 'UPDATE', { id: conversationId, last_message_at: lastMessageAt }));
        return apiSuccess({ updated: true }, context.request, { startTime });
      }

      case 'create-conversation': {
        const { conversationData } = params;
        if (!conversationData) return apiError(400, 'VALIDATION_ERROR', 'Missing conversationData', context.request, { startTime });
        const { data, error } = await supabase.from('conversations').insert(conversationData).select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        context.waitUntil(notifyRealtime(env as any, 'conversations', 'INSERT', data));
        return apiSuccess(data, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER SETTINGS SERVICE
      // ──────────────────────────────────────────────

      case 'fetch-learner': {
        const { id, userId, email } = params;
        if (!id && !userId && !email) return apiError(400, 'VALIDATION_ERROR', 'Missing id, userId, or email', context.request, { startTime });
        let query = supabase.from('learners').select('*');
        if (id) query = query.eq('id', id);
        else if (userId) query = query.eq('user_id', userId);
        else if (email) query = query.eq('email', email);
        const { data, error } = await query.maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'update-learner': {
        const { id, userId, updates } = params;
        if ((!id && !userId) || !updates) return apiError(400, 'VALIDATION_ERROR', 'Missing id/userId or updates', context.request, { startTime });
        let query = supabase.from('learners').update({ ...updates, updated_at: new Date().toISOString() });
        if (id) query = query.eq('id', id);
        else query = query.eq('user_id', userId);
        const { data, error } = await query.select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'fetch-programs': {
        const { data, error } = await supabase.from('programs').select('*');
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER ADMIN MESSAGES
      // ──────────────────────────────────────────────

      case 'fetch-learner-admin-message': {
        const { userId, learnerId } = params;
        if (!userId && !learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or learnerId', context.request, { startTime });
        let query = supabase.from('learners').select('name');
        if (learnerId) query = query.eq('id', learnerId);
        else query = query.eq('user_id', userId);
        const { data, error } = await query.maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-learners': {
        const { filters } = params;
        let query = supabase.from('learners').select('*');
        if (filters) {
          if (filters.schoolId) query = query.eq('school_id', filters.schoolId);
          if (filters.collegeId) query = query.eq('college_id', filters.collegeId);
          if (filters.grade) query = query.eq('grade', filters.grade);
          if (filters.search) query = query.or(`name.ilike.%${filters.search}%,email.ilike.%${filters.search}%`);
          if (filters.limit) query = query.limit(filters.limit);
          if (filters.orderBy) query = query.order(filters.orderBy, { ascending: filters.orderAsc !== false });
        }
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER CLASS SERVICE
      // ──────────────────────────────────────────────

      case 'fetch-timetable-slots': {
        const { classId } = params;
        if (!classId) return apiError(400, 'VALIDATION_ERROR', 'Missing classId', context.request, { startTime });
        const { data, error } = await supabase.from('timetable_slots').select('*').eq('class_id', classId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-educator-class-assignments': {
        const { educatorId } = params;
        if (!educatorId) return apiError(400, 'VALIDATION_ERROR', 'Missing educatorId', context.request, { startTime });
        const { data, error } = await supabase.from('school_educator_class_assignments').select('class_id').eq('educator_id', educatorId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess((data || []).map((a: any) => a.class_id), context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER ENROLLMENT SERVICE (entities)
      // ──────────────────────────────────────────────

      case 'enroll-learner': {
        const { enrollmentData } = params;
        if (!enrollmentData) return apiError(400, 'VALIDATION_ERROR', 'Missing enrollmentData', context.request, { startTime });
        const { data, error } = await supabase.from('learners').insert({
          ...enrollmentData, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        }).select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'update-enrollment': {
        const { learnerId, enrollmentData } = params;
        if (!learnerId || !enrollmentData) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId or enrollmentData', context.request, { startTime });
        const payload: Record<string, any> = { ...enrollmentData };
        // If the enrolled program has specializations, carry them onto the
        // learner row (varchar free-text, comma-joined like "hr, marketing").
        // Programs without specializations leave the learner value untouched.
        if (enrollmentData.program_id) {
          try {
            const { data: prog, error: progError } = await supabase
              .from('programs')
              .select('specializations')
              .eq('id', enrollmentData.program_id)
              .maybeSingle();
            if (progError) {
              logger.warn('[update-enrollment] specializations lookup failed; learner specialization left unchanged', {
                learnerId,
                program_id: enrollmentData.program_id,
                message: progError.message,
              });
            } else {
              const specs = Array.isArray((prog as any)?.specializations)
                ? (prog as any).specializations.map((s: unknown) => String(s).trim()).filter(Boolean)
                : String((prog as any)?.specializations ?? '')
                    .split(',')
                    .map((s: string) => s.trim())
                    .filter(Boolean);
              if (specs.length > 0) {
                payload.specialization = specs.join(', ');
              }
              // No specializations on the program: learner row untouched,
              // manual specialization (if any) is preserved.
            }
          } catch (err) {
            logger.warn('[update-enrollment] specializations lookup threw; learner specialization left unchanged', {
              learnerId,
              program_id: enrollmentData.program_id,
              message: err instanceof Error ? err.message : String(err),
            });
          }
        }
        const { data, error } = await supabase.from('learners').update({ ...payload, updated_at: new Date().toISOString() }).eq('id', learnerId).select().single();
        if (error) return apiDbError(error, context.request, { startTime });

        // ALSO insert/update learner_enrollments table if we have program enrollment data
        if (enrollmentData.program_id && enrollmentData.semester) {
          let sectionId = null;

          // Find the program_sections row ID if section is provided
          if (enrollmentData.section) {
            const { data: sectionData, error: sectionError } = await supabase
              .from('program_sections')
              .select('id')
              .eq('program_id', enrollmentData.program_id)
              .eq('semester', enrollmentData.semester)
              .eq('section', enrollmentData.section)
              .maybeSingle();
            
            if (sectionError) {
              logger.error('[update-enrollment] Failed to query program_sections', {
                learnerId,
                programId: enrollmentData.program_id,
                semester: enrollmentData.semester,
                section: enrollmentData.section,
                error: sectionError.message
              });
              return apiDbError(sectionError, context.request, { startTime });
            }
            
            sectionId = sectionData?.id || null;
          }

          // Get current academic year
          const currentYear = new Date().getFullYear();
          const nextYear = (currentYear + 1).toString().slice(-2);
          const academicYear = `${currentYear}-${nextYear}`;

          // Check if enrollment record exists
          const { data: existingEnrollment, error: enrollmentCheckError } = await supabase
            .from('learner_enrollments')
            .select('id')
            .eq('learner_id', learnerId)
            .eq('program_id', enrollmentData.program_id)
            .eq('semester', enrollmentData.semester)
            .maybeSingle();
          
          if (enrollmentCheckError) {
            logger.error('[update-enrollment] Failed to check existing learner_enrollments', {
              learnerId,
              programId: enrollmentData.program_id,
              semester: enrollmentData.semester,
              error: enrollmentCheckError.message
            });
            return apiDbError(enrollmentCheckError, context.request, { startTime });
          }

          if (existingEnrollment) {
            // Update existing enrollment
            const { error: updateError } = await supabase
              .from('learner_enrollments')
              .update({
                section_id: sectionId,
                updated_at: new Date().toISOString()
              })
              .eq('id', existingEnrollment.id);
            
            if (updateError) {
              logger.error('[update-enrollment] Failed to update learner_enrollments', {
                learnerId,
                enrollmentId: existingEnrollment.id,
                error: updateError.message
              });
              return apiDbError(updateError, context.request, { startTime });
            }
          } else {
            // Insert new enrollment record
            const { error: insertError } = await supabase
              .from('learner_enrollments')
              .insert({
                learner_id: learnerId,
                program_id: enrollmentData.program_id,
                semester: enrollmentData.semester,
                section_id: sectionId,
                academic_year: academicYear,
                enrollment_status: 'active',
                enrollment_date: enrollmentData.enrollmentDate || new Date().toISOString().split('T')[0]
              });
            
            if (insertError) {
              logger.error('[update-enrollment] Failed to insert learner_enrollments', {
                learnerId,
                programId: enrollmentData.program_id,
                error: insertError.message
              });
              return apiDbError(insertError, context.request, { startTime });
            }
          }
        }

        return apiSuccess(data, context.request, { startTime });
      }

      case 'delete-profile-section': {
        const { learnerId, userId } = params;
        // For entity service delete operations
        const updatePayload: Record<string, any> = { updated_at: new Date().toISOString() };
        if (params.data) updatePayload.data = params.data;
        if (params.profile) updatePayload.profile = params.profile;
        if (params.deleted_at) updatePayload.deleted_at = params.deleted_at;

        let query = supabase.from('learners').update(updatePayload);
        if (learnerId) query = query.eq('id', learnerId);
        else if (userId) query = query.eq('user_id', userId);
        else return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId or userId', context.request, { startTime });

        const { error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ deleted: true }, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER AUTHENTICATED
      // ──────────────────────────────────────────────

      case 'fetch-authenticated-learner': {
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data, error } = await supabase.from('learners').select('*').eq('user_id', userId).maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-learner-by-id': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });

        // Fetch learner data
        const { data: learnerData, error: learnerError } = await supabase.from('learners').select('*').eq('id', learnerId).maybeSingle();

        if (learnerError && learnerError.code !== 'PGRST116') return apiDbError(learnerError, context.request, { startTime });
        if (!learnerData) return apiSuccess(null, context.request, { startTime });

        // Fetch privacy settings from user_settings table using learner's user_id
        let privacySettings = { profileVisibility: 'public' };

        if (learnerData.user_id) {
          const { data: userSettings, error: settingsError } = await supabase
            .from('user_settings')
            .select('privacy_settings')
            .eq('user_id', learnerData.user_id)
            .maybeSingle();

          if (!settingsError && userSettings?.privacy_settings) {
            privacySettings = userSettings.privacy_settings;
          }
        }

        return apiSuccess({
          ...learnerData,
          privacySettings
        }, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // ADMISSION APPLICATIONS (duplicate check)
      // ──────────────────────────────────────────────

      case 'check-duplicate-application': {
        const { name, dateOfBirth, phone } = params;
        if (!name || !dateOfBirth || !phone) return apiError(400, 'VALIDATION_ERROR', 'Missing name, dateOfBirth, or phone', context.request, { startTime });
        const { data, error } = await supabase.from('admission_applications').select('id').eq('learner_name', name).eq('date_of_birth', dateOfBirth).eq('phone', phone).limit(1);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ isDuplicate: (data || []).length > 0 }, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // PORTFOLIO TOAST — profile section data
      // ──────────────────────────────────────────────

      case 'fetch-profile-section-data': {
        const { learnerId, sections } = params;
        if (!learnerId || !sections?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId or sections', context.request, { startTime });
        const results: Record<string, any[]> = {};
        const sectionTableMap: Record<string, string> = {
          skills: 'skills', education: 'education', projects: 'projects',
          experience: 'experience', certificates: 'certificates', learners: 'learners',
        };
        for (const section of sections) {
          const table = sectionTableMap[section];
          if (!table) continue;
          const { data } = await supabase.from(table).select('*').eq('learner_id', learnerId);
          results[section] = data || [];
        }
        return apiSuccess(results, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER WEEKLY TRACKER (WeeklyLearningTracker.jsx)
      // ──────────────────────────────────────────────

      case 'fetch-weekly-learning': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const [streakRes, progressRes, enrollmentsRes] = await Promise.allSettled([
          supabase.from('learner_streaks').select('*').eq('learner_id', learnerId).maybeSingle(),
          supabase.from('learner_course_progress').select('*, course:courses(*), lesson:lessons(*)').eq('learner_id', learnerId),
          supabase.from('course_enrollments').select('*, course:courses(*), module:course_modules(*), lesson:lessons(*)').eq('learner_id', learnerId),
        ]);
        const extract = (r: PromiseSettledResult<any>) => r.status === 'fulfilled' ? (r.value.data || []) : [];
        const streak = streakRes.status === 'fulfilled' ? streakRes.value.data || null : null;
        return apiSuccess({
          streak,
          courseProgress: extract(progressRes),
          enrollments: extract(enrollmentsRes),
        }, context.request, { startTime });
      }

      case 'fetch-courses-by-ids': {
        const { courseIds } = params;
        if (!courseIds?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing courseIds', context.request, { startTime });
        const { data, error } = await supabase.from('courses').select('course_id, title').in('course_id', courseIds);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-lessons-by-module-ids': {
        const { moduleIds } = params;
        if (!moduleIds?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing moduleIds', context.request, { startTime });
        const { data, error } = await supabase.from('lessons').select('module_id, lesson_id').in('module_id', moduleIds);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-course-modules-by-course-ids': {
        const { courseIds } = params;
        if (!courseIds?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing courseIds', context.request, { startTime });
        const { data, error } = await supabase.from('course_modules').select('module_id, course_id').in('course_id', courseIds);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-lesson-counts-by-module-ids': {
        const { moduleIds } = params;
        if (!moduleIds?.length) return apiError(400, 'VALIDATION_ERROR', 'Missing moduleIds', context.request, { startTime });
        const { data, error } = await supabase.from('lessons').select('module_id').in('module_id', moduleIds);
        if (error) return apiDbError(error, context.request, { startTime });
        const counts: Record<string, number> = {};
        (data || []).forEach((l: any) => { counts[l.module_id] = (counts[l.module_id] || 0) + 1; });
        return apiSuccess(counts, context.request, { startTime });
      }

      case 'fetch-achievement-stats': {
        const { userId, learnerDbId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const dbId = learnerDbId || userId;
        const [streakRes, progressRes, enrollRes] = await Promise.allSettled([
          supabase.from('learner_streaks').select('current_streak, longest_streak').eq('learner_id', dbId).maybeSingle(),
          supabase.from('learner_course_progress').select('time_spent_seconds, status').eq('learner_id', userId),
          supabase.from('course_enrollments').select('completed_at').eq('learner_id', dbId).not('completed_at', 'is', null),
        ]);
        const extract = (r: PromiseSettledResult<any>) => r.status === 'fulfilled' ? (r.value.data || []) : [];
        const streak = streakRes.status === 'fulfilled' ? streakRes.value.data || { current_streak: 0, longest_streak: 0 } : { current_streak: 0, longest_streak: 0 };
        return apiSuccess({
          currentStreak: streak.current_streak || 0,
          longestStreak: streak.longest_streak || 0,
          timeProgress: extract(progressRes),
          completedEnrollments: extract(enrollRes),
        }, context.request, { startTime });
      }

      case 'fetch-certificate-url': {
        const { userId, courseId } = params;
        if (!userId || !courseId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or courseId', context.request, { startTime });
        const { data, error } = await supabase.from('course_enrollments').select('certificate_url').eq('learner_id', userId).eq('course_id', courseId).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data?.certificate_url || null, context.request, { startTime });
      }

      case 'fetch-enrolled-learners': {
        const { filters } = params;
        let query = supabase.from('learners').select(`
          id, name, roll_number, email, contact_number, college_id, program_id, semester, section, enrollmentDate, created_at, updated_at,
          programs!learners_program_id_fkey(id, name, code, department_id, departments!programs_department_id_fkey(id, name, code))
        `).eq('is_deleted', false).not('program_id', 'is', null).order('name', { ascending: true });
        if (filters?.college_id) query = query.eq('college_id', filters.college_id);
        if (filters?.program_id) query = query.eq('program_id', filters.program_id);
        if (filters?.semester) query = query.eq('semester', filters.semester);
        if (filters?.search) query = query.or(`name.ilike.%${filters.search}%,roll_number.ilike.%${filters.search}%,email.ilike.%${filters.search}%`);
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-unenrolled-learners': {
        const { data, error } = await supabase.from('learners').select('id, name, roll_number, email, contact_number, college_id').eq('is_deleted', false).is('program_id', null);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-enrollment-stats': {
        const { filters } = params;
        let query = supabase.from('learners').select(`
          id, program_id, semester,
          programs!learners_program_id_fkey(name, department_id, departments!programs_department_id_fkey(id, name))
        `).eq('is_deleted', false).not('program_id', 'is', null);
        if (filters?.program_id) query = query.eq('program_id', filters.program_id);
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER SETTINGS
      // ──────────────────────────────────────────────

      case 'fetch-learner-settings-by-email': {
        const { email } = params;
        if (!email) return apiError(400, 'VALIDATION_ERROR', 'Missing email', context.request, { startTime });
        const { data, error } = await supabase.from('learners').select(`
          id, email, name, age, date_of_birth, dateOfBirth, contact_number, contactNumber, alternate_number,
          district_name, city, state, country, pincode, address, university, branch_field,
          college_school_name, school_name, specialization, registration_number, enrollmentNumber, github_link, linkedin_link,
          twitter_link, facebook_link, instagram_link, portfolio_link, other_social_links,
          resumeUrl, profilePicture, bio, gender, bloodGroup, guardianName, guardianPhone,
          guardianEmail, guardianRelation, currentCgpa, grade, grade_start_date, universityId,
          university_college_id, school_id, school_class_id, college_id, program_id,
          program_section_id, semester, section, expectedGraduationDate, enrollmentDate, user_id,
          approval_status, created_at, updated_at, gap_in_studies, gap_years, gap_reason,
          work_experience, aadhar_number, backlogs_history, current_backlogs, interests,
          languages, hobbies, learner_type,
          school:organizations!learners_school_id_fkey(id, name, code, city, state, organization_type),
          college:organizations!learners_college_id_fkey(id, name, code, city, state, organization_type),
          universityOrganization:organizations!learners_universityid_fkey(id, name, code, city, state, organization_type),
          users!inner(user_roles_shadow!inner(role_name))
        `).eq('email', email).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        if (!data) return apiSuccess(null, context.request, { startTime });
        // Preserve the legacy response shape (users.role) from the shadow rows.
        const shadowRows = (data as any).users?.user_roles_shadow;
        if (Array.isArray(shadowRows)) {
          (data as any).users = { role: shadowRows[0]?.role_name ?? null, user_roles_shadow: shadowRows };
        }
        return apiSuccess(data, context.request, { startTime });
      }

      case 'fetch-user-settings': {
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data, error } = await supabase.from('user_settings').select('notification_preferences, privacy_settings').eq('user_id', userId).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-learner-id-by-email': {
        const { email } = params;
        if (!email) return apiError(400, 'VALIDATION_ERROR', 'Missing email', context.request, { startTime });
        const { data, error } = await supabase.from('learners').select('id, user_id').eq('email', email).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-program-name-by-id': {
        const { programId } = params;
        if (!programId) return apiError(400, 'VALIDATION_ERROR', 'Missing programId', context.request, { startTime });
        const { data, error } = await supabase.from('programs').select('name, code').eq('id', programId).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'upsert-user-settings': {
        const { userId, notificationPreferences, privacySettings } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data: existing } = await supabase.from('user_settings').select('id').eq('user_id', userId).maybeSingle();
        const payload: Record<string, any> = { updated_at: new Date().toISOString() };
        if (notificationPreferences) payload.notification_preferences = notificationPreferences;
        if (privacySettings) payload.privacy_settings = privacySettings;
        if (existing) {
          const { error } = await supabase.from('user_settings').update(payload).eq('user_id', userId);
          if (error) return apiDbError(error, context.request, { startTime });
        } else {
          const { error } = await supabase.from('user_settings').insert({ user_id: userId, ...payload });
          if (error) return apiDbError(error, context.request, { startTime });
        }
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'update-learner-by-id': {
        const { learnerId, updates } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        if (!updates || typeof updates !== 'object') return apiError(400, 'VALIDATION_ERROR', 'Missing updates', context.request, { startTime });
        updates.updated_at = new Date().toISOString();
        const { data, error } = await supabase.from('learners').update(updates).eq('id', learnerId).select().maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // LEARNER LIST / ADMIN QUERIES
      // ──────────────────────────────────────────────

      case 'fetch-user-by-id': {
        // TODO(§7.5/7.10 frontend-resolver reconciliation): lookup endpoint returning
        // `users.role`/`organizationId` by arbitrary userId — NOT an in-handler authz
        // decision; deferred (out of scope for 12.1).
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data, error } = await supabase.from('users').select('organizationId').eq('id', userId).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        if (!data) return apiSuccess(null, context.request, { startTime });
        const shadowRoles = await getShadowRoles(supabase, userId);
        return apiSuccess({ role: pickPrimaryRole(shadowRoles), organizationId: data.organizationId }, context.request, { startTime });
      }

      case 'fetch-org-by-admin': {
        const { userId, email, orgType } = params;
        if (!orgType) return apiError(400, 'VALIDATION_ERROR', 'Missing orgType', context.request, { startTime });
        let query = supabase.from('organizations').select('id, name').eq('organization_type', orgType);
        if (userId) query = query.or(`admin_id.eq.${userId},email.ilike.${email || ''}`);
        const { data, error } = await query.maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-school-educator-by-user': {
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data, error } = await supabase.from('school_educators').select('id, school_id').eq('user_id', userId).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || null, context.request, { startTime });
      }

      case 'fetch-orgs-by-type': {
        const { orgType } = params;
        if (!orgType) return apiError(400, 'VALIDATION_ERROR', 'Missing orgType', context.request, { startTime });
        const { data, error } = await supabase.from('organizations').select('id').eq('organization_type', orgType);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-learners-rich': {
        const { schoolId, collegeId, classIds, educatorType, sortBy, sortOrder, limit } = params;
        let query = supabase.from('learners').select(`
          id, user_id, learner_id, name, email, contact_number, alternate_number, contact_dial_code,
          date_of_birth, age, gender, bloodGroup, district_name, university, university_main,
          branch_field, specialization, college_school_name, course_name, registration_number, enrollmentNumber,
          github_link, linkedin_link, twitter_link, facebook_link, instagram_link, portfolio_link,
          youtube_link, other_social_links, approval_status, trainer_name, bio, address, city,
          state, country, pincode, resumeUrl, profilePicture, contactNumber, dateOfBirth,
          created_at, createdAt, updated_at, updatedAt, imported_at, school_id, college_id,
          school_class_id, grade, section, roll_number, admission_number, currentCgpa, semester,
          admission_academic_year,
          guardianName, guardianPhone, guardianEmail, guardianRelation, enrollmentDate,
          expectedGraduationDate, hobbies, languages, interests, category, quota, metadata,
          notification_settings,
          college:organizations!learners_college_id_fkey(id, name, code, city, state, country, organization_type),
          school_classes:school_class_id(id, name, grade, section, academic_year),
          skills!skills_learner_id_fkey(id, name, type, level, description, verified, enabled, approval_status, created_at, updated_at),
          projects!projects_learner_id_fkey(id, title, description, status, start_date, end_date, duration, tech_stack, demo_link, github_link, approval_status, certificate_url, video_url, ppt_url, organization, enabled, created_at, updated_at),
          certificates!certificates_learner_id_fkey(id, title, issuer, level, credential_id, link, issued_on, description, status, approval_status, document_url, enabled, created_at, updated_at),
          education!education_learner_id_fkey(id, level, degree, department, university, year_of_passing, cgpa, status, approval_status, created_at, updated_at),
          experience!experience_learner_id_fkey(id, organization, role, start_date, end_date, duration, verified, approval_status, created_at, updated_at),
          trainings!trainings_learner_id_fkey(id, title, organization, start_date, end_date, duration, description, approval_status, created_at, updated_at)
        `).eq('is_deleted', false);
        if (classIds?.length && educatorType === 'school') query = query.in('school_class_id', classIds);
        else if (classIds?.length && educatorType === 'college') query = query.in('college_class_id', classIds);
        else if (schoolId) query = query.eq('school_id', schoolId);
        else if (collegeId) query = query.eq('college_id', collegeId);
        const s = sortBy || 'updated_at';
        const o = sortOrder === 'asc' ? { ascending: true } : { ascending: false };
        const { data, error } = await query.order(s, o).limit(limit || 500);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-learners-admin': {
        const { schoolId, collegeId, universityId, searchTerm, page, pageSize, useSimple } = params;
        const pg = page || 1;
        const ps = pageSize || 500;
        const startIndex = (pg - 1) * ps;
        const endIndex = startIndex + ps - 1;

        let query;
        if (useSimple) {
          query = supabase.from('learners').select('*').order('updatedAt', { ascending: false }).limit(500);
        } else {
          query = supabase.from('learners').select(`
            *,
            skills!skills_learner_id_fkey(id,name,type,level,description,verified,enabled,approval_status,created_at,updated_at),
            projects!projects_learner_id_fkey(id,title,description,status,start_date,end_date,duration,tech_stack,demo_link,github_link,approval_status,certificate_url,video_url,ppt_url,organization,enabled,created_at,updated_at),
            certificates!certificates_learner_id_fkey(id,title,issuer,level,credential_id,link,issued_on,description,status,approval_status,document_url,enabled,created_at,updated_at),
            education!education_learner_id_fkey(id,level,degree,department,university,year_of_passing,cgpa,status,approval_status,created_at,updated_at),
            experience!experience_learner_id_fkey(id,organization,role,start_date,end_date,duration,verified,approval_status,created_at,updated_at),
            trainings!trainings_learner_id_fkey(id,title,organization,start_date,end_date,duration,description,approval_status,created_at,updated_at)
          `).order('updatedAt', { ascending: false }).range(startIndex, endIndex);
        }
        if (schoolId) query = query.eq('school_id', schoolId);
        else if (collegeId) query = query.eq('college_id', collegeId);
        else if (universityId) query = query.eq('universityId', universityId);
        if (searchTerm?.trim()) {
          query = query.or(`name.ilike.%${searchTerm}%,email.ilike.%${searchTerm}%,contact_number.ilike.%${searchTerm}%,grade.ilike.%${searchTerm}%,section.ilike.%${searchTerm}%,roll_number.ilike.%${searchTerm}%`);
        }
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'fetch-learner-count': {
        const { schoolId, collegeId, universityId, searchTerm } = params;
        let countQuery = supabase.from('learners').select('id', { count: 'exact', head: true });
        if (schoolId) countQuery = countQuery.eq('school_id', schoolId);
        else if (collegeId) countQuery = countQuery.eq('college_id', collegeId);
        else if (universityId) countQuery = countQuery.eq('universityId', universityId);
        if (searchTerm?.trim()) {
          countQuery = countQuery.or(`name.ilike.%${searchTerm}%,email.ilike.%${searchTerm}%,contact_number.ilike.%${searchTerm}%,grade.ilike.%${searchTerm}%,section.ilike.%${searchTerm}%,roll_number.ilike.%${searchTerm}%`);
        }
        const { count, error } = await countQuery;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ count: count || 0 }, context.request, { startTime });
      }

      case 'send-learner-message': {
        const { conversationId, senderId, senderType, receiverId, receiverType, messageText, subject } = params;
        if (!conversationId || !senderId || !receiverId || !messageText) {
          return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request, { startTime });
        }
        const { data, error } = await supabase.from('messages').insert({
          conversation_id: conversationId,
          sender_id: senderId,
          sender_type: senderType || 'educator',
          receiver_id: receiverId,
          receiver_type: receiverType || 'learner',
          message_text: messageText,
          subject: subject || null,
        }).select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        context.waitUntil(notifyRealtime(env as any, 'messages', 'INSERT', data));
        return apiSuccess(data, context.request, { startTime });
      }

      case 'lookup-learner-by-email': {
        const { email } = params;
        if (!email) return apiError(400, 'VALIDATION_ERROR', 'Missing email', context.request, { startTime });
        const { data, error } = await supabase.from('learners').select('id').eq('email', email).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ id: data?.id ?? null }, context.request, { startTime });
      }

      case 'fetch-user-college-lecturer': {
        const { userId: ulId } = params;
        if (!ulId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data: ulData, error: ulError } = await supabase.from('college_lecturers').select('id, collegeId, designation, user_id').eq('user_id', ulId).maybeSingle();
        if (ulError) return apiDbError(ulError, context.request, { startTime });
        return apiSuccess(ulData || null, context.request, { startTime });
      }

      case 'fetch-learner-documents': {
        const { learnerId: docLearnerId } = params;
        if (!docLearnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data: docData, error: docError } = await supabase.from('learners').select('documents').eq('id', docLearnerId).single();
        if (docError) return apiDbError(docError, context.request, { startTime });
        return apiSuccess(docData?.documents || [], context.request, { startTime });
      }

      case 'update-learner-documents': {
        const { learnerId: updLearnerId, documents } = params;
        if (!updLearnerId || !Array.isArray(documents)) {
          return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId or documents array', context.request, { startTime });
        }
        const { data: updDocData, error: updDocError } = await supabase.from('learners').update({ documents }).eq('id', updLearnerId).select('documents').single();
        if (updDocError) return apiDbError(updDocError, context.request, { startTime });
        return apiSuccess(updDocData?.documents || [], context.request, { startTime });
      }

      case 'fetch-learner-exam-data': {
        const { learnerId: examLearnerId } = params;
        if (!examLearnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data: examLearner, error: examLearnerErr } = await supabase.from('learners').select('school_class_id, school_id, grade, section').eq('id', examLearnerId).single();
        if (examLearnerErr) return apiSuccess({ learner: null, timetable: [] }, context.request, { startTime });
        if (!examLearner?.school_class_id) return apiSuccess({ learner: examLearner, timetable: [] }, context.request, { startTime });
        const { data: publishedExams, error: examTTErr } = await supabase.from('assessments').select('id,assessment_code,type,total_marks,pass_marks,instructions,status,school_id,target_classes,published_timetable').eq('school_id', examLearner.school_id).not('timetable_published_at','is',null);
        const examTimetable = (publishedExams || []).filter((exam: any) => exam.target_classes?.class_ids?.includes(examLearner.school_class_id)).flatMap((exam: any) => (exam.published_timetable || []).map((entry: any) => ({...entry, assessments:exam})));
        if (examTTErr) return apiDbError(examTTErr, context.request, { startTime });
        return apiSuccess({ learner: examLearner, timetable: examTimetable || [] }, context.request, { startTime });
      }

      case 'fetch-learner-result-data': {
        const { learnerId: resultLearnerId, userId: resultUserId } = params;
        if (!resultLearnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const resultIds = [...new Set([resultUserId, resultLearnerId].filter(Boolean))];
        const [learnerRes, markEntriesRes] = await Promise.allSettled([
          supabase.from('learners').select('school_class_id, school_id, grade, section').eq('id', resultLearnerId).single(),
          supabase
            .from('mark_entries')
            .select('*, assessments!inner(id, assessment_code, type, course_name, academic_year, start_date, end_date, target_classes, status, pass_marks, school_id, syllabus_coverage, published_timetable)')
            .or(`learner_id.in.(${resultIds.join(',')}),learner_record_id.eq.${resultLearnerId}`),
        ]);
        const resultLearnerData = learnerRes.status === 'fulfilled' ? learnerRes.value.data : null;
        const markEntriesData = markEntriesRes.status === 'fulfilled' ? markEntriesRes.value.data : [];
        const assessmentIds = [...new Set((markEntriesData || []).map(r => r.assessment_id).filter(Boolean))];
        let timetableData: any[] = [];
        if (assessmentIds.length > 0) {
          const ttRes = await supabase.from('exam_timetable').select('assessment_id, exam_date, course_name').in('assessment_id', assessmentIds);
          timetableData = ttRes.data || [];
        }
        return apiSuccess({ learner: resultLearnerData, markEntries: markEntriesData || [], timetable: timetableData }, context.request, { startTime });
      }

      case 'fetch-learner-class-data': {
        const { learnerId: classLearnerId } = params;
        if (!classLearnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data: classLearner, error: classLearnerErr } = await supabase.from('learners').select('school_class_id, school_id').eq('id', classLearnerId).single();
        if (classLearnerErr || !classLearner) return apiSuccess({ learner: null, classmates: [], timetable: [], educatorAssignments: [] }, context.request, { startTime });
        const { data: schoolClass, error: schoolClassError } = classLearner.school_class_id
          ? await supabase.from('school_classes').select('id,school_id,name,grade,section,academic_year,current_learners,max_learners')
            .eq('id', classLearner.school_class_id).eq('school_id', classLearner.school_id).maybeSingle()
          : { data: null, error: null };
        if (schoolClassError) return apiDbError(schoolClassError, context.request, { startTime });
        const [classmatesRes, assignmentsRes, timetableSlotsRes] = await Promise.allSettled([
          classLearner.school_class_id ? supabase.from('zoho_recruiter_learners').select('id, name, email, profilePicture').eq('school_class_id', classLearner.school_class_id) : Promise.resolve({ data: [] }),
          classLearner.school_id ? supabase.from('school_educator_class_assignments').select('*, school_educators!inner(id, user_id, name, email)').eq('school_id', classLearner.school_id) : Promise.resolve({ data: [] }),
          classLearner.school_class_id ? supabase.from('timetable_slots').select('*, school_educators!inner(id, user_id, name)').eq('class_id', classLearner.school_class_id) : Promise.resolve({ data: [] }),
        ]);
        return apiSuccess({
          learner: classLearner,
          classInfo: schoolClass,
          classmates: classmatesRes.status === 'fulfilled' ? classmatesRes.value.data || [] : [],
          educatorAssignments: assignmentsRes.status === 'fulfilled' ? assignmentsRes.value.data || [] : [],
          timetableSlots: timetableSlotsRes.status === 'fulfilled' ? timetableSlotsRes.value.data || [] : [],
        }, context.request, { startTime });
      }

      case 'fetch-learner-club-event-data': {
        const { learnerId: clubLearnerId, learnerEmail } = params;
        if (!clubLearnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        let resolvedEmail = typeof learnerEmail === 'string' && learnerEmail.trim() ? learnerEmail.trim() : '';
        if (!resolvedEmail) {
          const { data: learnerRow } = await supabase.from('learners').select('email').eq('id', clubLearnerId).maybeSingle();
          resolvedEmail = learnerRow?.email || '';
        }
        const [clubsRes, compRegRes, compResultRes, eventsRes] = await Promise.allSettled([
          resolvedEmail
            ? supabase.from('club_memberships').select('*, club:clubs!inner(club_id, name, category, description, meeting_day, meeting_time, location)').eq('learner_email', resolvedEmail)
            : Promise.resolve({ data: [], error: null }),
          resolvedEmail
            ? supabase.from('competition_registrations').select('*, competition:competitions!inner(comp_id, name, description, level, category, competition_date, venue, status)').eq('learner_email', resolvedEmail)
            : Promise.resolve({ data: [], error: null }),
          resolvedEmail
            ? supabase.from('competition_results').select('*, competition:competitions!inner(comp_id, name, description, level, category, competition_date, venue, status)').eq('learner_email', resolvedEmail)
            : Promise.resolve({ data: [], error: null }),
          supabase.from('college_event_registrations').select('event_id, registered_at, attended, college_events!inner(id, title, description, event_type, start_date, end_date, venue, status, capacity, created_at)').eq('learner_id', clubLearnerId),
        ]);
        const clubsData = clubsRes.status === 'fulfilled' ? (clubsRes.value.error ? (logger.warn('club_memberships query failed', { message: clubsRes.value.error.message }), []) : clubsRes.value.data || []) : [];
        const compRegData = compRegRes.status === 'fulfilled' ? (compRegRes.value.error ? (logger.warn('competition_registrations query failed', { message: compRegRes.value.error.message }), []) : compRegRes.value.data || []) : [];
        const compResultData = compResultRes.status === 'fulfilled' ? (compResultRes.value.error ? (logger.warn('competition_results query failed', { message: compResultRes.value.error.message }), []) : compResultRes.value.data || []) : [];
        const eventsData = eventsRes.status === 'fulfilled' ? (eventsRes.value.error ? (logger.warn('college_event_registrations query failed', { message: eventsRes.value.error.message }), []) : eventsRes.value.data || []) : [];
        return apiSuccess({
          clubs: clubsData,
          competitions: compRegData,
          competitionResults: compResultData,
          events: eventsData,
        }, context.request, { startTime });
      }

      case 'fetch-enrolled-learner-list': {
        const { college_id, department_id, program_id, semester, search } = params;
        let query = supabase.from('learners').select('id, name, roll_number, email, contact_number, college_id, program_id, semester, section, specialization, enrollmentDate, created_at, updated_at, programs!learners_program_id_fkey(id, name, code, department_id, departments!programs_department_id_fkey(id, name, code))').eq('is_deleted', false).not('program_id', 'is', null).order('name', { ascending: true });
        if (college_id) query = query.eq('college_id', college_id);
        if (program_id) query = query.eq('program_id', program_id);
        if (semester) query = query.eq('semester', semester);
        if (search?.trim()) query = query.or(`name.ilike.%${search}%,roll_number.ilike.%${search}%,email.ilike.%${search}%`);
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        const transformed = (data || []).map((l: any) => ({
          learner_id: l.id, learner_name: l.name, roll_number: l.roll_number, email: l.email, contact_number: l.contact_number,
          college_id: l.college_id, department_id: l.programs?.department_id || '', department_name: l.programs?.departments?.name || 'N/A',
          department_code: l.programs?.departments?.code || '', program_id: l.program_id, program_name: l.programs?.name || 'N/A',
          program_code: l.programs?.code || '', section: l.section || 'Not Assigned', semester: l.semester || 1,
          specialization: l.specialization || null,
          enrollment_date: l.enrollmentDate || l.created_at, created_at: l.created_at, updated_at: l.updated_at,
        }));
        let filtered = transformed;
        if (department_id) filtered = transformed.filter((s: any) => s.department_id === department_id);
        return apiSuccess(filtered, context.request, { startTime });
      }

      case 'get-institutions': {
        const queries: Array<Record<string, any>> = [
          { key: 'schools', table: 'organizations', select: 'id, name, city, state, code', filters: { organization_type: 'school', account_status: ['active', 'pending'] }, order: 'name' },
          { key: 'colleges', table: 'organizations', select: 'id, name, city, state, code', filters: { organization_type: 'college', account_status: ['active', 'pending'] }, order: 'name' },
          { key: 'universities', table: 'organizations', select: 'id, name, city, state, code', filters: { organization_type: 'university', account_status: ['active', 'pending'] }, order: 'name' },
          { key: 'universityColleges', table: 'university_colleges', select: 'id, name, code, university_id', order: 'name' },
          { key: 'departments', table: 'departments', select: 'id, name, code, college_id', order: 'name' },
          { key: 'programs', table: 'programs', select: 'id, name, code, degree_level, department_id, specializations', order: 'name' },
          { key: 'schoolClasses', table: 'school_classes', select: 'id, name, grade, section, school_id', order: ['grade', 'section'] },
          { key: 'programSections', table: 'program_sections', select: 'id, program_id, semester, section', order: ['semester', 'section'] },
        ];

        const results: Record<string, any[]> = {};
        for (const q of queries) {
          let query = supabase.from(q.table).select(q.select);
          if (q.filters) {
            for (const [k, v] of Object.entries(q.filters)) {
              if (Array.isArray(v)) query = query.in(k, v);
              else query = query.eq(k, v);
            }
          }
          const orderArr = Array.isArray(q.order) ? q.order : [q.order];
          for (const o of orderArr) query = query.order(o);
          const { data } = await query;
          results[q.key] = data || [];
        }

        return apiSuccess(results, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // ASSESSMENT REPORT LOGGING
      // ──────────────────────────────────────────────

      case 'log-assessment-report': {
        const authUser = getContextUser(context);
        // Resolve learners.id from auth user.id
        const { data: learnerRow } = await supabase
          .from('learners')
          .select('id')
          .eq('user_id', authUser.id)
          .maybeSingle();

        if (!learnerRow?.id) {
          return apiSuccess({ logged: false }, context.request, { startTime });
        }

        const now = new Date();
        const year = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
        const academicYear = `${year}-${String(year + 1).slice(2)}`;

        const { error: insertError } = await supabase.from('learner_reports').insert({
          learner_id: learnerRow.id,
          report_type: REPORT_TYPE_SKILL_ASSESSMENT,
          title: REPORT_TITLE_CAREER_ASSESSMENT,
          academic_year: academicYear,
          data: {},
          generated_by: authUser.id,
          generated_date: now.toISOString(),
        });

        if (insertError) {
          logger.error('[log-assessment-report] Insert failed:', insertError.message);
        }

        return apiSuccess({ logged: !insertError }, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // PROFILE VIEW TRACKING
      // ──────────────────────────────────────────────

      case 'track-profile-view': {
        const { learnerId, viewerType = 'learner' } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });

        const viewerId = getContextUser(context).id; // auth UUID of the logged-in viewer

        // profile_views.learner_id references learners(user_id) — the auth UUID.
        // learnerId from the URL param is learners.id (internal UUID), so resolve user_id first.
        const { data: learnerRow } = await supabase
          .from('learners')
          .select('user_id')
          .eq('id', learnerId)
          .maybeSingle();

        if (!learnerRow?.user_id) {
          // Learner not found — silently succeed so the page doesn't break
          return apiSuccess({ tracked: false }, context.request, { startTime });
        }

        const learnerAuthId = learnerRow.user_id; // auth UUID for profile_views.learner_id

        // Skip self-views — viewer is the profile owner
        if (viewerId === learnerAuthId) {
          return apiSuccess({ tracked: false, reason: 'self-view' }, context.request, { startTime });
        }

        const { error: insertError } = await supabase.from('profile_views').insert({
          learner_id: learnerAuthId,
          viewer_id: viewerId,
          viewer_type: viewerType,
          viewed_at: new Date().toISOString(),
        });

        if (insertError) {
          // Log but don't fail — tracking should never break the profile page
          logger.error('[track-profile-view] Insert failed:', insertError.message);
        }

        return apiSuccess({ tracked: !insertError }, context.request, { startTime });
      }

      // ──────────────────────────────────────────────
      // GALLERY PUBLICATIONS (TSD-1)
      // Create/update gallery_publications record when
      // learner saves a project or certificate with
      // gallery fields enabled.
      // ──────────────────────────────────────────────

      case 'save-project-with-gallery': {
        const authUser = getContextUser(context);
        const {
          projectData,
          galleryData,       // { enableGallery, galleryCoverImage, galleryImages, galleryDescription, galleryVideoUrl }
        } = params;

        if (!projectData) return apiError(400, 'VALIDATION_ERROR', 'Missing projectData', context.request, { startTime });
        if (typeof projectData !== 'object' || projectData === null || Array.isArray(projectData)) {
          return apiError(400, 'VALIDATION_ERROR', 'projectData must be a valid object', context.request, { startTime });
        }

        // Resolve learner row to get school_id / college_id for B2B vs B2C check
        // NOTE: use database (raw service client) — supabase proxy blocks unscoped learner queries
        const { data: learnerRow, error: learnerErr } = await database
          .from('learners')
          .select('id, school_id, college_id')
          .eq('user_id', authUser.id)
          .maybeSingle();

        if (learnerErr) return apiDbError(learnerErr, context.request, { startTime });
        if (!learnerRow) return apiError(400, 'VALIDATION_ERROR', 'Learner not found', context.request, { startTime });

        const isB2C =
          !learnerRow.school_id &&
          !learnerRow.college_id;

        // 1. Upsert the project record
        const projectPayload: Record<string, any> = {
          ...whitelistProjectEditableFields(projectData),
          learner_id: learnerRow.id,
          updated_at: new Date().toISOString(),
        };

        let projectId = projectData.id;

        if (projectId) {
          // Update existing project — verify ownership
          const { data: updated, error: projErr } = await supabase
            .from('projects')
            .update(projectPayload)
            .eq('id', projectId)
            .eq('learner_id', learnerRow.id)
            .select('id');
          if (projErr) return apiDbError(projErr, context.request, { startTime });
          if (!updated || updated.length === 0) {
            return apiError(404, 'NOT_FOUND', 'Project not found or access denied', context.request, { startTime });
          }
        } else {
          // Insert new project
          projectPayload.created_at = new Date().toISOString();
          projectPayload.approval_status = 'pending';
          projectPayload.enabled = true;
          const { data: newProj, error: projErr } = await supabase
            .from('projects')
            .insert(projectPayload)
            .select('id')
            .single();
          if (projErr) return apiDbError(projErr, context.request, { startTime });
          projectId = newProj.id;
        }

        // 2. Handle gallery_publications record without resetting untouched items
        const {
          galleryPublicationId,
          galleryStatus,
          error: galleryErr,
        } = await upsertGalleryPublicationRecord({
          database,
          contentType: 'project',
          itemId: projectId,
          userId: authUser.id,
          isB2C,
          galleryData,
        });
        if (galleryErr) return apiDbError(galleryErr, context.request, { startTime });

        return apiSuccess({
          success: true,
          projectId,
          galleryPublicationId,
          galleryStatus,
          isB2C,
          message: galleryData?.enableGallery
            ? isB2C
              ? 'Project saved. Sent to gallery approval queue.'
              : 'Project saved. Pending institution verification.'
            : 'Project saved.',
        }, context.request, { startTime });
      }

      case 'save-certificate-with-gallery': {
        const authUser = getContextUser(context);
        const {
          certificateData,
          galleryData,   // { enableGallery, galleryCoverImage, galleryImages, galleryDescription }
        } = params;

        if (!certificateData) return apiError(400, 'VALIDATION_ERROR', 'Missing certificateData', context.request, { startTime });
        if (typeof certificateData !== 'object' || certificateData === null || Array.isArray(certificateData)) {
          return apiError(400, 'VALIDATION_ERROR', 'certificateData must be a valid object', context.request, { startTime });
        }

        // Resolve learner row
        // NOTE: use database (raw service client) — supabase proxy blocks unscoped learner queries
        const { data: learnerRow, error: learnerErr } = await database
          .from('learners')
          .select('id, school_id, college_id')
          .eq('user_id', authUser.id)
          .maybeSingle();

        if (learnerErr) return apiDbError(learnerErr, context.request, { startTime });
        if (!learnerRow) return apiError(400, 'VALIDATION_ERROR', 'Learner not found', context.request, { startTime });

        const isB2C =
          !learnerRow.school_id &&
          !learnerRow.college_id;

        // 1. Upsert the certificate record
        const certPayload: Record<string, any> = {
          ...whitelistCertificateEditableFields(certificateData),
          learner_id: learnerRow.id,
          updated_at: new Date().toISOString(),
        };

        let certificateId = certificateData.id;

        if (certificateId) {
          // Update existing certificate — verify ownership
          const { data: updated, error: certErr } = await supabase
            .from('certificates')
            .update(certPayload)
            .eq('id', certificateId)
            .eq('learner_id', learnerRow.id)
            .select('id');
          if (certErr) return apiDbError(certErr, context.request, { startTime });
          if (!updated || updated.length === 0) {
            return apiError(404, 'NOT_FOUND', 'Certificate not found or access denied', context.request, { startTime });
          }
        } else {
          certPayload.created_at = new Date().toISOString();
          certPayload.approval_status = 'pending';
          certPayload.enabled = true;
          const { data: newCert, error: certErr } = await supabase
            .from('certificates')
            .insert(certPayload)
            .select('id')
            .single();
          if (certErr) return apiDbError(certErr, context.request, { startTime });
          certificateId = newCert.id;
        }

        // 2. Handle gallery_publications record without resetting untouched items
        const {
          galleryPublicationId,
          galleryStatus,
          error: galleryErr,
        } = await upsertGalleryPublicationRecord({
          database,
          contentType: 'certificate',
          itemId: certificateId,
          userId: authUser.id,
          isB2C,
          galleryData,
        });
        if (galleryErr) return apiDbError(galleryErr, context.request, { startTime });

        return apiSuccess({
          success: true,
          certificateId,
          galleryPublicationId,
          galleryStatus,
          isB2C,
          message: galleryData?.enableGallery
            ? isB2C
              ? 'Certificate saved. Sent to gallery approval queue.'
              : 'Certificate saved. Pending institution verification.'
            : 'Certificate saved.',
        }, context.request, { startTime });
      }

      case 'toggle-gallery-publication': {
        const authUser = getContextUser(context);
        const { contentType, itemId, enable } = params;

        if (!['project', 'certificate'].includes(contentType) || !itemId || typeof enable !== 'boolean') {
          return apiError(400, 'VALIDATION_ERROR', 'contentType, itemId, and boolean enable are required', context.request, { startTime });
        }

        const { data: learnerRow, error: learnerErr } = await database
          .from('learners')
          .select('id, school_id, college_id')
          .eq('user_id', authUser.id)
          .maybeSingle();

        if (learnerErr) return apiDbError(learnerErr, context.request, { startTime });
        if (!learnerRow) return apiError(400, 'VALIDATION_ERROR', 'Learner not found', context.request, { startTime });

        const itemTable = contentType === 'project' ? 'projects' : 'certificates';
        const fkCol = contentType === 'project' ? 'project_id' : 'certificate_id';

        const { data: itemRow, error: itemErr } = await database
          .from(itemTable)
          .select('id, approval_status')
          .eq('id', itemId)
          .eq('learner_id', learnerRow.id)
          .maybeSingle();

        if (itemErr) return apiDbError(itemErr, context.request, { startTime });
        if (!itemRow) return apiError(404, 'NOT_FOUND', `${contentType} not found`, context.request, { startTime });

        const { data: existingGallery, error: galleryFetchErr } = await database
          .from('gallery_publications')
          .select('id, gallery_status, enable_gallery')
          .eq('content_type', contentType)
          .eq(fkCol, itemId)
          .eq('user_id', authUser.id)
          .maybeSingle();

        if (galleryFetchErr) return apiDbError(galleryFetchErr, context.request, { startTime });
        if (!existingGallery) {
          return apiError(404, 'NOT_FOUND', 'No gallery publication found for this item', context.request, { startTime });
        }

        // No-op if the requested state already matches
        if (existingGallery.enable_gallery === enable) {
          return apiSuccess({
            success: true,
            galleryPublicationId: existingGallery.id,
            enable_gallery: enable,
            gallery_status: existingGallery.gallery_status,
          }, context.request, { startTime });
        }

        const nowIso = new Date().toISOString();
        const isB2C = !learnerRow.school_id && !learnerRow.college_id;
        const isOrgVerified = ['approved', 'verified'].includes((itemRow.approval_status || '').toLowerCase());
        const nextStatus = enable ? ((isB2C || isOrgVerified) ? 'pending' : 'none') : 'withdrawn';

        const updatePayload: Record<string, any> = {
          enable_gallery: enable,
          gallery_status: nextStatus,
          updated_at: nowIso,
          ...(enable ? { gallery_rejection_reason: null } : {}),
          // When transitioning to pending, clear approval metadata
          ...(nextStatus === 'pending'
            ? { 
                gallery_approved_at: null, 
                gallery_approved_by: null,
                gallery_consent_at: nowIso, 
                gallery_consent_by: authUser.id 
              }
            : {}),
        };

        const { error: updateErr } = await database
          .from('gallery_publications')
          .update(updatePayload)
          .eq('id', existingGallery.id);

        if (updateErr) return apiDbError(updateErr, context.request, { startTime });

        return apiSuccess({
          success: true,
          galleryPublicationId: existingGallery.id,
          enable_gallery: enable,
          gallery_status: nextStatus,
        }, context.request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request, { startTime });
    }
  } catch (error: any) {
    if (error instanceof ProfileAccessError) return apiError(error.status, 'FORBIDDEN', error.message, context.request);
    console.error(`[learner-profile/actions] action=${action}:`, error?.message || error);
    return apiDbError(error, context.request, { startTime });
  }
};

export const onRequestPost = withAuth(async (context: AuthenticatedPagesContext) => {
  const response = await handleProfileAction(context);
  response.headers.set('Cache-Control', 'no-store');
  return response;
});
