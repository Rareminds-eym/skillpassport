/**
 * Learners By-Email API
 *
 * GET /api/learners/by-email?email=...
 *
 * Full learner profile fetch by email with all relations.
 * Uses service_role to bypass RLS. Requires SSO authentication.
 * 
 * Falls back to simpler queries if the complex JOIN fails.
 */
import type { AuthenticatedPagesContext } from '../../lib/types';
import { getContextUser, withAuth } from '../../lib/auth';
import { ensureAppUserAndLearner } from '../../lib/heal-user';
import { apiError, apiSuccess } from '../../lib/response';
import { ADMIN_ROLES, ROLE_CATEGORIES } from '../../lib/roleCategories';
import { canViewProfile, filterProfileByPrivacy, type PrivacySettings } from '../../../src/features/learner-profile/lib/profilePrivacyFilter';
import { getServiceClient } from '../../lib/supabase';

export const onRequestGet = withAuth(async (context: AuthenticatedPagesContext) => {
  const startTime = Date.now();
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env);
  const user = getContextUser(context);

  const url = new URL(context.request.url);
  const email = url.searchParams.get('email');
  const publicProfileLearnerId = url.searchParams.get('learnerId');
  const ownProfile = user.email === email;
  const learnerSource = ownProfile ? 'learners' : 'zoho_recruiter_learners';

  if (!email) {
    return apiError(400, 'INVALID_INPUT', 'Email is required', context.request, { startTime });
  }

  // Ownership-scoped: a learner may fetch their OWN data by email; admins
  // (shared ADMIN_ROLES group) may fetch anyone's. Non-guard role check →
  // uses ADMIN_ROLES, replacing the inline literal (bug §7.1).
  const isAdmin = user.roles?.some((r: string) => ADMIN_ROLES.includes(r));
  if (!isAdmin && user.email !== email) {
    if (!publicProfileLearnerId) {
      return apiError(403, 'FORBIDDEN', 'You can only access your own data', context.request, { startTime });
    }

    const { data: publicProfileLearner, error: publicProfileError } = await supabase
      .from(learnerSource)
      .select('id')
      .eq('id', publicProfileLearnerId)
      .eq('email', email)
      .maybeSingle();

    if (publicProfileError) {
      console.error('[LearnersByEmail] Public profile verification error:', publicProfileError.code);
      return apiError(500, 'INTERNAL_ERROR', 'Unable to verify profile access', context.request, { startTime });
    }

    if (!publicProfileLearner) {
      return apiError(403, 'FORBIDDEN', 'You can only access your own data', context.request, { startTime });
    }
  }

  // Owners and admins of the learner's own institution see the full record; everyone
  // else gets the privacy-filtered public view, and nothing when visibility forbids it.
  const viewerType = user.roles?.some((r: string) => (ROLE_CATEGORIES.recruiter as readonly string[]).includes(r)) ? 'recruiter' : 'public';
  const present = (row: Record<string, any>, privacySettings: Record<string, any>) => {
    const institutionIds = [row.college_id, row.school_id, row.universityId, row.university_college_id];
    if (ownProfile || (isAdmin && user.org_id && institutionIds.includes(user.org_id))) return { ...row, privacySettings };
    const settings = { showEmail: true, showPhone: true, showLocation: true, ...privacySettings } as PrivacySettings;
    if (!canViewProfile(settings, viewerType)) return null;
    return { ...filterProfileByPrivacy(row, settings, viewerType), privacySettings: settings };
  };
  try {
    // Strategy 1: Try full query with all relations by email
    const { data: fullData, error: fullError } = await supabase
      .from(learnerSource)
      .select(`
        *,
        skill_passports (
          id, projects, certificates, assessments, status,
          aiVerification, nsqfLevel, skills, createdAt, updatedAt
        ),
        projects (
          id, title, description, role, status, start_date, end_date,
          duration, organization, tech_stack, demo_link, github_link,
          enabled, approval_status, created_at, updated_at,
          certificate_url, video_url, ppt_url
        ),
        certificates (*),
        experience (*),
        skills (*),
        trainings (*),
        education (*)
      `)
      .eq('email', email)
      .eq(ownProfile ? 'user_id' : 'email', ownProfile ? user.id : email)
      .maybeSingle();

    if (fullError) {
      console.error('[LearnersByEmail] Full query error:', fullError.code);
    }

    if (fullData) {

      // Fetch privacy settings
      let privacySettings = { profileVisibility: 'public' };
      if (fullData.user_id) {
        const { data: userSettings } = await supabase
          .from('user_settings')
          .select('privacy_settings')
          .eq('user_id', fullData.user_id)
          .maybeSingle();
        if (userSettings?.privacy_settings) {
          privacySettings = userSettings.privacy_settings;
        }
      }

      const visible = present(fullData, privacySettings);
      if (!visible) return apiError(404, 'NOT_FOUND', 'Learner not found', context.request, { startTime });
      return apiSuccess(visible, context.request, { startTime });
    }

    // Strategy 2: Try simple query without joins
    const { data: simpleData, error: simpleError } = await supabase
      .from(learnerSource)
      .select('*')
      .eq('email', email)
      .eq(ownProfile ? 'user_id' : 'email', ownProfile ? user.id : email)
      .maybeSingle();

    if (simpleError) {
      console.error('[LearnersByEmail] Simple query error:', simpleError.code);
    }

    if (simpleData) {
      const learnerId = simpleData.id;
      const [skillPassports, projects, certificates, experience, skills, trainings, educationData] = await Promise.all([
        supabase.from('skill_passports').select('*').eq('learner_id', learnerId),
        supabase.from('projects').select('*').eq('learner_id', learnerId),
        supabase.from('certificates').select('*').eq('learner_id', learnerId),
        supabase.from('experience').select('*').eq('learner_id', learnerId),
        supabase.from('skills').select('*').eq('learner_id', learnerId),
        supabase.from('trainings').select('*').eq('learner_id', learnerId),
        supabase.from('education').select('*').eq('learner_id', learnerId),
      ]);

      // Fetch privacy settings
      let privacySettings = { profileVisibility: 'public' };
      if (simpleData.user_id) {
        const { data: userSettings } = await supabase
          .from('user_settings')
          .select('privacy_settings')
          .eq('user_id', simpleData.user_id)
          .maybeSingle();
        if (userSettings?.privacy_settings) {
          privacySettings = userSettings.privacy_settings;
        }
      }

      const mergedData = {
        ...simpleData,
        privacySettings,
        skill_passports: skillPassports.data || [],
        projects: projects.data || [],
        certificates: certificates.data || [],
        experience: experience.data || [],
        skills: skills.data || [],
        trainings: trainings.data || [],
        education: educationData.data || [],
      };

      const visible = present(mergedData, privacySettings);
      if (!visible) return apiError(404, 'NOT_FOUND', 'Learner not found', context.request, { startTime });
      return apiSuccess(visible, context.request, { startTime });
    }

    if (!ownProfile) return apiError(404, 'NOT_FOUND', 'Learner not found', context.request, { startTime });

    // Strategy 3: Try by user_id from JWT
    const userId = user.id;
    const { data: byUserData, error: byUserError } = await supabase
      .from(learnerSource)
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (byUserError) {
      console.error('[LearnersByEmail] user_id query error:', byUserError.code);
    }

    if (byUserData) {
      const learnerId = byUserData.id;
      const [skillPassports, projects, certificates, experience, skills, trainings, educationData, userSettings] = await Promise.all([
        supabase.from('skill_passports').select('*').eq('learner_id', learnerId),
        supabase.from('projects').select('*').eq('learner_id', learnerId),
        supabase.from('certificates').select('*').eq('learner_id', learnerId),
        supabase.from('experience').select('*').eq('learner_id', learnerId),
        supabase.from('skills').select('*').eq('learner_id', learnerId),
        supabase.from('trainings').select('*').eq('learner_id', learnerId),
        supabase.from('education').select('*').eq('learner_id', learnerId),
        supabase.from('user_settings').select('privacy_settings').eq('user_id', byUserData.user_id).maybeSingle(),
      ]);

      let privacySettings = { profileVisibility: 'public' };
      if (userSettings.data?.privacy_settings) {
        privacySettings = userSettings.data.privacy_settings;
      }

      const mergedData = {
        ...byUserData,
        privacySettings,
        skill_passports: skillPassports.data || [],
        projects: projects.data || [],
        certificates: certificates.data || [],
        experience: experience.data || [],
        skills: skills.data || [],
        trainings: trainings.data || [],
        education: educationData.data || [],
      };

      return apiSuccess(mergedData, context.request, { startTime });
    }

    // Strategy 4: Try case-insensitive search
    const { data: ilikeData } = await supabase
      .from(learnerSource)
      .select('id, email, name, user_id')
      .ilike('email', email)
      .eq('user_id', user.id)
      .limit(1)
      .maybeSingle();

    if (ilikeData) {
      return apiError(404, 'CASE_MISMATCH', `Email case mismatch. DB has "${ilikeData.email}" but requested "${email}".`, context.request, { startTime });
    }

    // Self-heal: try to create from SSO before final 404 (gated by heal-user flag, skip for admin viewing others)
    if (ownProfile) {
      const { isHealEnabled } = await import('../../lib/healConfig');
      let heal: { healed: boolean; reason: string } = { healed: false, reason: 'flag_disabled' };
      if (await isHealEnabled(context.env as Record<string, unknown>, 'heal-user')) {
        heal = await ensureAppUserAndLearner(supabase as any, context.env as any, { sub: userId, email });
      } else {
        const { createLogger } = await import('../../lib/logger');
        createLogger('heal-user').info('heal_metric', { metric: 'heal_cache_miss_total', status: 'heal_disabled', flag: 'heal-user', userId } as any);
      }
      if (heal.healed) {
        const { data: healed } = await supabase.from(learnerSource).select('*').eq('user_id', userId).maybeSingle();
        if (healed) {
          // Return healed via strategy 3 path
          const learnerId = healed.id;
          const [skillPassports, projects, certificates, experience, skills, trainings, educationData, userSettings] = await Promise.all([
            supabase.from('skill_passports').select('*').eq('learner_id', learnerId),
            supabase.from('projects').select('*').eq('learner_id', learnerId),
            supabase.from('certificates').select('*').eq('learner_id', learnerId),
            supabase.from('experience').select('*').eq('learner_id', learnerId),
            supabase.from('skills').select('*').eq('learner_id', learnerId),
            supabase.from('trainings').select('*').eq('learner_id', learnerId),
            supabase.from('education').select('*').eq('learner_id', learnerId),
            supabase.from('user_settings').select('privacy_settings').eq('user_id', healed.user_id).maybeSingle(),
          ]);
          let privacySettings = { profileVisibility: 'public' };
          if (userSettings.data?.privacy_settings) privacySettings = userSettings.data.privacy_settings;
          return apiSuccess({ ...healed, privacySettings, skill_passports: skillPassports.data || [], projects: projects.data || [], certificates: certificates.data || [], experience: experience.data || [], skills: skills.data || [], trainings: trainings.data || [], education: educationData.data || [] }, context.request, { startTime });
        }
      }
    }

    // Nothing found
    return apiError(404, 'NOT_FOUND', `No learner record found for email "${email}".`, context.request, { startTime });

  } catch (err) {
    console.error('[LearnersByEmail] Read failed');
    return apiError(500, 'INTERNAL_ERROR', 'An internal error occurred', context.request, { startTime });
  }
});
