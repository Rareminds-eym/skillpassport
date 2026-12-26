import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { getContextUser, withAuth } from '../../lib/auth';
import { ensureAppUserAndLearner } from '../../lib/heal-user';
import { createLogger } from '../../lib/logger';
import { apiError, apiSuccess } from '../../lib/response';
import { ADMIN_ROLES } from '../../lib/roleCategories';
import { getServiceClient } from '../../lib/supabase';

const logger = createLogger('learner-dashboard-api');

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => {
  const startTime = Date.now();
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);
  const user = getContextUser(context);

  try {
    const url = new URL(context.request.url);
    const targetLearnerId = url.searchParams.get('learner_id');
    const targetEmail = url.searchParams.get('email');
    const userId = user.id;
    const userEmail = user.email;
    logger.info('Fetching learner profile', { userId, userEmail, targetLearnerId });

    // Ownership-scoped: a learner sees their OWN dashboard; admins (shared
    // ADMIN_ROLES group) may view any learner. Non-guard role check → uses
    // ADMIN_ROLES, replacing the inline literal (bug §7.1).
    const isAdmin = user.roles?.some((r: string) => ADMIN_ROLES.includes(r));

    if (targetEmail && !isAdmin && userEmail !== targetEmail) {
      logger.warn('Email mismatch - blocked', { userEmail, targetEmail });
      return apiError(403, 'FORBIDDEN', 'You can only view your own dashboard', context.request, { startTime });
    }

    let learnerData: any;
    let learnerId: string;

    if (targetLearnerId) {
      if (!isAdmin) {
        const { data: ownLearner } = await supabase
          .from('learners')
          .select('id')
          .eq('user_id', userId)
          .maybeSingle();
        if (ownLearner?.id !== targetLearnerId) {
          return apiError(403, 'FORBIDDEN', 'You can only view your own dashboard', context.request, { startTime });
        }
      }
      const { data, error } = await supabase
        .from('learners')
        .select('*')
        .eq('id', targetLearnerId)
        .maybeSingle();
      if (error) {
        return apiError(500, 'DATABASE_ERROR', 'Failed to fetch learner data', context.request, { startTime });
      }
      if (!data) {
        return apiError(404, 'NOT_FOUND', `No learner found with id "${targetLearnerId}"`, context.request, { startTime });
      }
      learnerData = data;
      learnerId = data.id;
    } else if (targetEmail) {
      const { data, error } = await supabase
        .from('learners')
        .select('*')
        .eq('email', targetEmail)
        .maybeSingle();
      if (error) {
        return apiError(500, 'DATABASE_ERROR', 'Failed to fetch learner data', context.request, { startTime });
      }
      if (!data) {
        return apiError(404, 'NOT_FOUND', `No learner found with email "${targetEmail}"`, context.request, { startTime });
      }
      learnerData = data;
      learnerId = data.id;
    } else {
      const { data, error } = await supabase
        .from('learners')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();
      if (error) {
        logger.error('Error fetching learner', { userId, userEmail, error });
        return apiError(500, 'DATABASE_ERROR', 'Failed to fetch learner data', context.request, { startTime });
      }
      if (!data) {
        logger.warn('No learner found', { userId, userEmail });
        const { data: debugData } = await supabase
          .from('learners')
          .select('id, email, user_id')
          .eq('email', userEmail)
          .maybeSingle();
        if (debugData) {
          logger.warn('Learner exists by email but user_id mismatch', {
            learnerId: debugData.id,
            learnerEmail: debugData.email,
            learnerUserId: debugData.user_id,
            jwtUserId: userId,
            mismatch: debugData.user_id !== userId,
          });
        }
        // Self-heal: cache-miss → fetch SSO source-of-truth (gated by heal-user flag)
        const { isHealEnabled: isHealEnabledDash } = await import('../../lib/healConfig');
        let heal: { healed: boolean; reason: string } = { healed: false, reason: 'flag_disabled' };
        if (await isHealEnabledDash(context.env as Record<string, unknown>, 'heal-user')) {
          heal = await ensureAppUserAndLearner(supabase as any, context.env as any, { sub: userId, email: userEmail }, String(startTime));
        } else {
          const { createLogger: _logDash } = await import('../../lib/logger');
          _logDash('heal-user').info('heal_metric', { metric: 'heal_cache_miss_total', status: 'heal_disabled', flag: 'heal-user', userId } as any);
        }
        if (heal.healed) {
          const { data: healed } = await supabase.from('learners').select('*').eq('user_id', userId).maybeSingle();
          if (healed) {
            logger.info('Healed learner on read-repair', { userId, learnerId: healed.id });
            learnerData = healed;
            learnerId = healed.id;
          } else {
            return apiError(404, 'NOT_FOUND', `No learner record found for user_id "${userId}"`, context.request, { startTime });
          }
        } else {
          return apiError(404, 'NOT_FOUND', `No learner record found for user_id "${userId}"`, context.request, { startTime });
        }
      } else {
        learnerData = data;
        learnerId = data.id;
      }
    }

    logger.info('Learner found', { learnerId, userId, userEmail });

    // Heal the app-side learner record if the SSO subscription exists but the local row is missing.
    try {
      const { getServiceUserSubscription: getSub } = await import('../../shared/lib/subscription-access');
      const sub = await getSub(context.env as any, userId);
      if (sub) {
        const { isHealEnabled: isHealEnabledSub } = await import('../../lib/healConfig');
        if (await isHealEnabledSub(context.env as Record<string, unknown>, 'heal-user')) {
          const { ensureAppUserAndLearner: heal2 } = await import('../../lib/heal-user');
          await heal2(supabase as any, context.env as any, { sub: userId, email: userEmail }, String(startTime));
          logger.info('Healed subscription on dashboard read-repair', { userId });
        } else {
          logger.info('heal_metric', { metric: 'heal_cache_miss_total', status: 'heal_disabled', flag: 'heal-user', userId } as any);
        }
      }
    } catch {}

    const [
      educationResult,
      experienceResult,
      skillsResult,
      projectsResult,
      certificatesResult,
      trainingResult,
      opportunitiesResult,
    ] = await Promise.all([
      supabase.from('education').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false }),
      supabase.from('experience').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false }),
      supabase.from('skills').select('*').eq('learner_id', learnerId).or('training_id.is.null,lte_skill_id.not.is.null').order('created_at', { ascending: false }),
      supabase.from('projects').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false }),
      supabase.from('certificates').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false }),
      supabase.from('trainings').select('*').eq('learner_id', learnerId).order('created_at', { ascending: false }),
      supabase.from('opportunities').select('*').eq('status', 'active').limit(10).order('created_at', { ascending: false }),
    ]);

    const errorResults = [
      { name: 'education', result: educationResult },
      { name: 'experience', result: experienceResult },
      { name: 'skills', result: skillsResult },
      { name: 'projects', result: projectsResult },
      { name: 'certificates', result: certificatesResult },
      { name: 'training', result: trainingResult },
      { name: 'opportunities', result: opportunitiesResult },
    ];
    for (const { name, result } of errorResults) {
      if (result.error) {
        logger.error(`${name} query error`, undefined, { learnerId, error: result.error });
      }
    }

    const allSkills = skillsResult.data || [];
    const technicalSkills = allSkills.filter((s: any) => s.type === 'technical');
    const softSkills = allSkills.filter((s: any) => s.type === 'soft');

    // TSD-1: Merge gallery_publications into projects and certificates
    const rawProjects = projectsResult.data || [];
    const rawCertificates = certificatesResult.data || [];

    let mergedProjects = rawProjects;
    let mergedCertificates = rawCertificates;

    if (rawProjects.length > 0 || rawCertificates.length > 0) {
      const projectIds = rawProjects.map((p: any) => p.id);
      const certIds = rawCertificates.map((c: any) => c.id);

      const [projectGalleryResult, certGalleryResult] = await Promise.all([
        projectIds.length > 0
          ? supabase.from('gallery_publications')
              .select('project_id, gallery_cover_image, gallery_images, gallery_description, gallery_video_url, gallery_status, enable_gallery, id')
              .eq('content_type', 'project')
              .in('project_id', projectIds)
          : Promise.resolve({ data: [], error: null }),
        certIds.length > 0
          ? supabase.from('gallery_publications')
              .select('certificate_id, gallery_cover_image, gallery_images, gallery_description, gallery_status, enable_gallery, id')
              .eq('content_type', 'certificate')
              .in('certificate_id', certIds)
          : Promise.resolve({ data: [], error: null }),
      ]);

      if (projectGalleryResult.error) {
        logger.error('project gallery query error', projectGalleryResult.error, { learnerId });
      }
      if (certGalleryResult.error) {
        logger.error('certificate gallery query error', certGalleryResult.error, { learnerId });
      }

      // Merge project gallery data
      if (projectGalleryResult.data && projectGalleryResult.data.length > 0) {
        const galleryMap: Record<string, any> = {};
        projectGalleryResult.data.forEach((g: any) => { galleryMap[g.project_id] = g; });
        mergedProjects = rawProjects.map((p: any) => {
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
      }

      // Merge certificate gallery data
      if (certGalleryResult.data && certGalleryResult.data.length > 0) {
        const galleryMap: Record<string, any> = {};
        certGalleryResult.data.forEach((g: any) => { galleryMap[g.certificate_id] = g; });
        mergedCertificates = rawCertificates.map((c: any) => {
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
      }
    }

    const dashboardData = {
      profile: learnerData,
      education: educationResult.data || [],
      experience: experienceResult.data || [],
      skills: { technical: technicalSkills, soft: softSkills, all: allSkills },
      projects: mergedProjects,
      certificates: mergedCertificates,
      training: trainingResult.data || [],
      opportunities: opportunitiesResult.data || [],
    };

    logger.info('Dashboard data fetched successfully', { learnerId, userId });
    return apiSuccess(dashboardData, context.request, { startTime });
  } catch (err) {
    logger.error('Unexpected error fetching dashboard', { error: err });
    return apiError(500, 'INTERNAL_ERROR', 'An internal error occurred', context.request, { startTime });
  }
});
