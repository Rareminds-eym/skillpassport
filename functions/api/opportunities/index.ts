import { ApplicationResumeError, validateApplicationResume } from '../../lib/application-resume';
import { wakeJobIndex } from '../../lib/wake-job-index';
import { z } from 'zod';
import { boostRecruiterOpportunity, requireSubscriptionAccess, readRecruiterContactPermissions, recruiterCandidateView, readRecruiterInterviewViews } from '../../shared/lib/subscription-access';
import type { PagesEnv, AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { paginationParams, integerParam, readPage } from '../../lib/opportunity-pagination';
import { opportunitySearchPredicate, workModeVariants, experienceLevelVariants, skillsPredicate, parseSalaryBound } from '../../lib/opportunity-search';
/**
 * Opportunities API — list with filters (ORG-SCOPED)
 */
import { getContextUser, withAuth } from '../../lib/auth';
import { notifyLearnersOfNewOpportunity } from '../../lib/newOpportunityNotifications';
import { verifyOrgAccess} from '../../lib/permissions';
import { verifyOrgPermission } from '../../lib/permissions';
import { apiDbError, apiError, apiMethodNotAllowed, apiSuccess } from '../../lib/response';
import { getServiceClient } from '../../lib/supabase';
import { eligibleJobs, isEligibleJob, stringSkills, JOB_FIELDS } from '../../lib/job-recommendations';
import { getNumericLimit } from '../../shared/lib/entitlement-service';
import { LearningError, decorateLearningForActor, validateLearningRequirements, verifyLearningApplication } from '../../lib/learning-eligibility';
import {
  getActiveOrgId,
  getOrgMemberUserIds,
  getOrgOwnedOpportunityIds,
  assertInterviewAccess,
  getInterviewRow,
  assertLearnerOwnership,
  ALLOWED_REQUISITION_STATUSES,
} from '../../lib/org-ownership';

/**
 * Server-side application_status whitelist — derived from the live DB CHECK
 * constraint `check_application_status` on applied_jobs (verified via psql).
 * Never trust the client status value.
 */
const APPLICATION_STATUSES = [
  'applied', 'viewed', 'under_review', 'interview_scheduled', 'interviewed',
  'offer_received', 'accepted', 'rejected', 'withdrawn',
] as const;

// College admins track learner applications, not employer-internal recruitment data.
const COLLEGE_APPLICATION_FIELDS = ['id', 'learner_id', 'opportunity_id', 'application_status',
  'applied_at', 'updated_at', 'viewed_at', 'interview_scheduled_at'] as const;
const COLLEGE_OPPORTUNITY_FIELDS = ['id', 'title', 'job_title', 'company_name', 'department',
  'employment_type', 'location', 'mode', 'salary_range_min', 'salary_range_max', 'stipend_or_salary',
  'experience_required', 'skills_required', 'description', 'deadline', 'is_active', 'created_at'] as const;
function collegeFields(row: Record<string, unknown>, fields: readonly string[]) {
  return Object.fromEntries(fields.filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]]));
}

export const onRequest = async (context: any) => {
  if (context.request.method === 'GET') return onRequestGet(context);
  if (context.request.method === 'POST') return onRequestPost(context);
  return apiMethodNotAllowed();
};

/**
 * Helper function to get opportunity IDs for a user's organization
 * Handles org verification and returns opportunity IDs or error
 */
async function getOrgOpportunityIds(
  supabase: any,
  user: any,
  context: AuthenticatedContext
): Promise<{ ids?: string[]; error?: Response }> {
  const orgId = user?.org_id;

  if (!orgId) {
    return { error: apiError(400, 'VALIDATION_ERROR', 'Organization ID is required', context.request) };
  }

  // Verify user has access to this organization
  const access = await verifyOrgAccess(supabase, user.sub, orgId);
  if (!access.allowed) {
    return { error: access.error || apiError(403, 'FORBIDDEN', 'Access denied to this organization', context.request) };
  }

  // Get opportunities belonging to this organization
  const { data: orgOpportunities, error: oppError } = await supabase
    .from('opportunities')
    .select('id')
    .eq('organization_id', orgId);

  if (oppError) {
    return { error: apiDbError(oppError, context.request) };
  }

  if (!orgOpportunities || orgOpportunities.length === 0) {
    return { ids: [] };
  }

  return { ids: orgOpportunities.map((o: any) => o.id) };
}

async function findOpportunityById(supabase: any, id: number | string, select = '*') {
  const rawId = String(id || '').trim();
  if (!rawId) {
    return { data: null, error: null };
  }

  return supabase
    .from('opportunities')
    .select(select)
    .eq('id', rawId)
    .maybeSingle();
}

// ── Org-scope resolvers (OWASP API1: object-level authorization) ──────────────
// Org ownership is ALWAYS derived from the DB via org-ownership helpers — the
// JWT org claim or the user's ACTIVE organization_members row — never from
// client input.

interface OrgScopeInfo {
  orgId: string | null;
  memberIds: string[] | null;
  oppIds: string[] | null;
}

/** Resolve the caller's org scope; never throws (null org = caller has none). */
async function resolveOrgScopeInfo(supabase: any, user: any): Promise<OrgScopeInfo> {
  const orgId = await getActiveOrgId(supabase, user);
  if (!orgId) return { orgId: null, memberIds: null, oppIds: null };
  const [memberIds, oppIds] = await Promise.all([
    getOrgMemberUserIds(supabase, orgId),
    getOrgOwnedOpportunityIds(supabase, orgId),
  ]);
  return { orgId, memberIds, oppIds };
}

/** Fetch an applied_jobs row's primary keys for gating (learner_id, opportunity_id, id). */
async function getApplicationRow(supabase: any, id: any) {
  const rawId = String(id || '').trim();
  if (!rawId) return null;
  const { data, error } = await supabase
    .from('applied_jobs')
    .select('id, learner_id, opportunity_id')
    .eq('id', rawId)
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error('[opportunities] application lookup failed:', { code: error.code });
    return null;
  }
  return data ?? null;
}

/**
 * Mutation gate for an application row: the caller must be a member of the org
 * that owns the application's opportunity (recruiter surface) OR the learner
 * who owns the application (learner surface — mirrors apply-to-job's
 * assertLearnerOwnership rule). Deny-by-default: no scope ⇒ 403.
 */
async function canMutateApplication(
  supabase: any,
  user: any,
  scope: OrgScopeInfo,
  appRow: { learner_id: string; opportunity_id: string } | null
): Promise<boolean> {
  if (!appRow) return false;
  // Learner path: the application belongs to the caller's own learner identity.
  if (appRow.learner_id) {
    const { data: own } = await supabase
      .from('learners')
      .select('id')
      .eq('id', appRow.learner_id)
      .eq('user_id', user.id)
      .limit(1)
      .maybeSingle();
    if (own) return true;
  }
  // Recruiter path: target opportunity belongs to the caller's active org.
  if (scope.orgId && scope.oppIds && scope.oppIds.includes(String(appRow.opportunity_id))) return true;
  return false;
}

// ── Interview gating (fixes in the interviews action block use these) ────────
// interviews has NO organization_id column. DB id-space fact (psql-verified):
// interviews.learner_id > learners(user_id) while applied_jobs.learner_id >
// learners(id), so the foundation org-scope learner compare runs in USER space.

const INTERVIEW_CREATE_FIELDS = [
  'learner_id', 'candidate_name', 'candidate_email', 'candidate_phone',
  'job_title', 'interviewer', 'interviewer_email', 'date', 'duration',
  'status', 'type', 'meeting_type', 'meeting_link', 'meeting_notes', 'scorecard',
] as const;

const INTERVIEW_UPDATE_FIELDS = [
  'status', 'type', 'meeting_type', 'meeting_link', 'meeting_notes',
  'duration', 'date', 'interviewer', 'interviewer_email',
  'candidate_email', 'candidate_phone', 'completed_date', 'scorecard',
] as const;

/**
 * Interview-scope helper — learner ids owning rows visible to the caller,
 * in the USER id-space (learners.user_id):
 *   own identity + learners who applied to the caller's org-owned opportunities.
 */
async function getInterviewLearnerUserIds(supabase: any, user: any): Promise<string[] | null> {
  const ids = new Set<string>();
  if (user?.id) ids.add(user.id); // learners.user_id === users.id (FK space)

  const orgId = await getActiveOrgId(supabase, user);
  if (orgId) {
    const oppIds = await getOrgOwnedOpportunityIds(supabase, orgId);
    if (oppIds.length > 0) {
      const { data: apps, error: appErr } = await supabase
        .from('applied_jobs')
        .select('learner_id')
        .in('opportunity_id', oppIds);
      if (!appErr && (apps || []).length > 0) {
        const learnerIds = [...new Set((apps || []).map((r: any) => r.learner_id))].filter(Boolean);
        if (learnerIds.length > 0) {
          const { data: learnerRows, error: learnerErr } = await supabase
            .from('learners')
            .select('user_id')
            .in('id', learnerIds);
          if (!learnerErr) {
            (learnerRows || []).forEach((r: any) => { if (r.user_id) ids.add(r.user_id); });
          }
        }
      }
    }
  }
  return [...ids];
}

/**
 * Org/interview access gate used by every interview read-by-id and mutation.
 * Foundation rule first (assertInterviewAccess: creator OR applied-to-org
 * learner), supplemented by the real DB id-space check (interview learner = the
 * caller's own user id, i.e. self) since the foundation compare runs in the
 * applied_jobs learner id-space and cannot match interviews' user-space ids.
 */
async function canAccessInterview(supabase: any, user: any, interview: { learner_id?: string | null; created_by?: string | null } | null): Promise<boolean> {
  if (!interview) return false;
  if (!(interview as any).organization_id && interview.created_by && interview.created_by === user.id) return true;
  // Self (learner): interviews.learner_id stores learners.user_id (= users.id).
  if (interview.learner_id && interview.learner_id === user.id) return true;
  const orgId = await getActiveOrgId(supabase, user);
  return assertInterviewAccess(supabase, user, orgId, interview);
}

/**
 * Load + gate an interview by id for any read-by-id or mutation. Fetches the
 * canonical row BEFORE touching it (deny-by-default) and returns an error
 * Response on gate failure instead of a row.
 */
async function loadGatedInterview(
  supabase: any,
  user: any,
  context: AuthenticatedContext,
  id: any
): Promise<{ id: string; row: { learner_id: string | null; created_by: string | null } | null; error: Response | null }> {
  const rawId = String(id || '').trim();
  if (!rawId) {
    return { id: rawId, row: null, error: apiError(400, 'VALIDATION_ERROR', 'id required', context.request) };
  }
  const row = await getInterviewRow(supabase, rawId);
  if (!row) {
    // getInterviewRow folds "missing" and "db error" into null → NOT_FOUND.
    return { id: rawId, row: null, error: apiError(404, 'NOT_FOUND', 'Interview not found', context.request) };
  }
  if (!(await canAccessInterview(supabase, user, row))) {
    return { id: rawId, row: null, error: apiError(403, 'FORBIDDEN', 'You do not have access to this interview', context.request) };
  }
  return { id: rawId, row, error: null };
}

// ── Shortlist ownership gate ─────────────────────────────────────────────────
// Shortlists are organization-owned; unattributed legacy rows remain private to an
// active member of the caller's org (or the caller themself). Rows are fetched
// BEFORE any mutation (deny-by-default).
const SL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

async function loadGatedShortlist(
  supabase: any,
  user: any,
  context: AuthenticatedContext,
  id: any
): Promise<{ id: string; row: Record<string, any> | null; error: Response | null }> {
  const rawId = String(id || '').trim();
  if (!rawId || !SL_ID_RE.test(rawId)) {
    return { id: rawId, row: null, error: apiError(400, 'VALIDATION_ERROR', 'id required', context.request) };
  }
  const { data: row, error } = await supabase
    .from('shortlists')
    .select('id, created_by,organization_id')
    .eq('id', rawId)
    .limit(1)
    .maybeSingle();
  if (error) return { id: rawId, row: null, error: apiDbError(error, context.request) };
  if (!row) return { id: rawId, row: null, error: apiError(404, 'NOT_FOUND', 'Shortlist not found', context.request) };
  const orgId = await getActiveOrgId(supabase, user);
  const memberIds = orgId ? await getOrgMemberUserIds(supabase, orgId) : [];
  const createdBy = String(row.created_by ?? '');
  if (!orgId||!memberIds.includes(user.id)||!(await verifyOrgPermission(supabase, user, orgId, 'recruitment.candidates_view')).allowed|| (row.organization_id ? row.organization_id!==orgId : createdBy!==user.id)) {
    return { id: rawId, row: null, error: apiError(403, 'FORBIDDEN', 'You do not have access to this shortlist', context.request) };
  }
  return { id: rawId, row, error: null };
}

async function recruiterProfiles(context: AuthenticatedContext, database: ReturnType<typeof getServiceClient>, rows: readonly Record<string, unknown>[], resolvedOrganizationId?: string) {
  const user = getContextUser(context), organizationId = resolvedOrganizationId ?? await getActiveOrgId(database, user);
  if (!organizationId) return apiError(403, 'FORBIDDEN', 'An active recruitment organization is required', context.request);
  const access = await verifyOrgPermission(database, user, organizationId, 'recruitment.candidates_view');
  if (!access.allowed) return apiError(403, 'FORBIDDEN', 'Candidate viewing permission is required', context.request);
  const permissions = await readRecruiterContactPermissions({ env: context.env as PagesEnv, request: context.request,
    actorId: user.id, organizationId, database }, rows, 'profile');
  if (permissions instanceof Response) return permissions;
  return rows.flatMap(row => {
    const permission = permissions.get(String(row.id));
    return permission?.visible ? [recruiterCandidateView(row, permission)] : [];
  });
}
async function recruiterInterviewProfiles(context: AuthenticatedContext, database: ReturnType<typeof getServiceClient>, rows: readonly Record<string, unknown>[]) {
  const user = getContextUser(context), organizationId = await getActiveOrgId(database, user);
  if (!organizationId) return apiError(403, 'FORBIDDEN', 'An active recruitment organization is required', context.request);
  const access = await verifyOrgPermission(database, user, organizationId, 'recruitment.candidates_view');
  if (!access.allowed) return apiError(403, 'FORBIDDEN', 'Candidate viewing permission is required', context.request);
  return readRecruiterInterviewViews({ env: context.env as PagesEnv, request: context.request,
    actorId: user.id, organizationId, database }, rows);
}
const onRequestGet = withAuth(async (context: AuthenticatedContext) => {
  const user = getContextUser(context);
  const env = context.env as unknown as Record<string, string>;
  const supabase = getServiceClient(env as any);

  const url = new URL(context.request.url);

  const id = url.searchParams.get('id');
  const learnerFeed = user.roles?.includes('learner') === true;
  const organizationId = learnerFeed ? null : await getActiveOrgId(supabase, user);
  const subject = learnerFeed ? { kind: 'user' as const, id: user.id } : organizationId ? { kind: 'organization' as const, id: organizationId } : null;
  if (!subject) return apiError(403, 'FORBIDDEN', 'An active recruitment organization is required', context.request);
  const lifecycle = await requireSubscriptionAccess({ env: context.env as PagesEnv, request: context.request, actorId: user.id,
    subject, mode: 'read' });
  if (lifecycle instanceof Response) return lifecycle;
  if (id) {
    const { data, error } = await findOpportunityById(supabase, id, learnerFeed ? `${JOB_FIELDS},organization_id,applications_count,views_count` : '*');
    if (error) return apiDbError(error, context.request);
    if (!data) return apiError(404, 'NOT_FOUND', 'Opportunity not found', context.request);
    if (learnerFeed && !isEligibleJob(data)) return apiError(404, 'NOT_FOUND', 'Opportunity is no longer available', context.request);
    const [opportunity] = await decorateLearningForActor(supabase,context.env as any,user,[data]);
    const response = apiSuccess({ opportunity }, context.request);
    if (learnerFeed) response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }

  let page;
  try { page = paginationParams(url.searchParams, 6); }
  catch (error) { return apiError(400, 'VALIDATION_ERROR', (error as Error).message, context.request); }
  const { limit, offset, search: searchTerm, sort: sortBy } = page;
  const activeOnly = url.searchParams.get('activeOnly') !== 'false';
  const employmentType = url.searchParams.get('employmentType');
  const experienceLevel = url.searchParams.get('experienceLevel');
  const mode = url.searchParams.get('mode');
  const department = url.searchParams.get('department');
  const location = url.searchParams.get('location');
  const salaryMin = url.searchParams.get('salaryMin');
  const salaryMax = url.searchParams.get('salaryMax');
  const postedWithin = url.searchParams.get('postedWithin');
  let selectedSkills: string[] = [];
  let minimum: number | undefined, maximum: number | undefined;
  try {
    const parsed = JSON.parse(url.searchParams.get('skills') || '[]');
    if (!Array.isArray(parsed) || parsed.length > 30 || parsed.some(skill => typeof skill !== 'string' || !skill.trim() || skill.length > 80)) throw new Error('Select up to 30 valid skills.');
    selectedSkills = parsed.map(skill => skill.trim());
    minimum = parseSalaryBound(salaryMin); maximum = parseSalaryBound(salaryMax);
    if (minimum !== undefined && maximum !== undefined && minimum > maximum) throw new Error('Maximum salary must be at least the minimum salary.');
  } catch (error) { return apiError(400, 'VALIDATION_ERROR', error instanceof Error ? error.message : 'Invalid filters', context.request); }


  const isRecruiter = !!user.roles && (user.roles.includes('recruiter') || user.roles.includes('company_admin'));

  let query = supabase
    .from('opportunities')
    .select(learnerFeed ? `${JOB_FIELDS},organization_id,applications_count,views_count` : '*', { count: 'exact' })
    .neq('employment_type', 'factory_visit');

  const requestedOrgId = url.searchParams.get('org_id');

  if (isRecruiter) {
    const orgId = requestedOrgId || user.org_id;

    if (!orgId) {
      return apiError(400, 'VALIDATION_ERROR', 'Organization ID is required for recruiters', context.request);
    }

    // Verify recruiter has access to this organization
    const access = await verifyOrgAccess(supabase, user.sub, orgId);
    if (!access.allowed) {
      return access.error || apiError(403, 'FORBIDDEN', 'Access denied to this organization', context.request);
    }

    query = query.eq('organization_id', orgId);
  } else {
    // For non-recruiters (learners, educators, super_admins), allow filtering by org_id if requested
    if (requestedOrgId) {
      query = query.eq('organization_id', requestedOrgId);
    }
  }

  if (activeOnly) query = query.eq('is_active', true);
  if (learnerFeed) query = eligibleJobs(query);

  if (employmentType) {
    const vals = employmentType.split(',');
    if (vals.length === 1) query = query.eq('employment_type', vals[0]);
    else query = query.in('employment_type', vals);
  }
  if (experienceLevel) {
    query = query.in('experience_level', experienceLevelVariants(experienceLevel));
  }
  if (mode) query = query.in('mode', workModeVariants(mode));
  if (selectedSkills.length) query = query.or(skillsPredicate(selectedSkills));
  if (department) {
    // Values come from the facets endpoint which reads DISTINCT department from
    // the same table, so they always match exactly — use eq/in for precision.
    const vals = department.split(',').map((d) => d.trim()).filter(Boolean);
    if (vals.length === 1) query = query.eq('department', vals[0]);
    else query = query.in('department', vals);
  }
  if (location) {
    const vals = location.split(',').map((l) => l.trim()).filter(Boolean);
    if (vals.length === 1) {
      query = query.ilike('location', `%${vals[0]}%`);
    } else {
      query = query.or(vals.map((v) => `location.ilike.%${v}%`).join(','));
    }
  }
  if (searchTerm) query = query.or(opportunitySearchPredicate(searchTerm));
  if (minimum !== undefined) query = query.gte('salary_range_min', minimum);
  if (maximum !== undefined) query = query.lte('salary_range_max', maximum);
  if (postedWithin) {
    let raw;
    try { raw = integerParam(postedWithin, 30, 1, 3650, 'postedWithin'); }
    catch (error) { return apiError(400, 'VALIDATION_ERROR', (error as Error).message, context.request); }
    const dateThreshold = new Date();
    dateThreshold.setDate(dateThreshold.getDate() - raw);
    query = query.gte('created_at', dateThreshold.toISOString());
  }

  const ascending = sortBy === 'oldest';
  if (!ascending) {
    // Boost/featured fulfilment (spec §6): boosted and featured posts surface above
    // regular feed positions while their window is active; otherwise created_at wins.
    query = query
      .order('boosted_until', { ascending: false, nullsFirst: false })
      .order('featured_until', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });
  } else {
    query = query.order('created_at', { ascending });
  }
  query = query.order('id', { ascending });

  const { data, error, count } = await readPage<any>(query, limit, offset);
  if (error) return apiDbError(error, context.request);

  // Featured-employer surface (spec §6): annotate rows whose organizations hold an
  // active featured_employer add-on override so the learner UI can badge them.
  const featuredEmployerByOrg = await resolveFeaturedEmployerOrgs(supabase, data || []);
  const annotated = (data || []).map((o: any) => ({
    ...o,
    featuredEmployer: featuredEmployerByOrg.has(String(o.organization_id)),
  }));

  const response = apiSuccess({ opportunities: await decorateLearningForActor(supabase,context.env as any,user,annotated), total: count ?? 0, limit, offset }, context.request);
  if (learnerFeed) response.headers.set('Cache-Control', 'private, no-store');
  return response;
});

/**
 * One batched lookup of active featured_employer overrides for the organizations
 * present on the current page. Returns org ids that are currently featured.
 */
async function resolveFeaturedEmployerOrgs(supabase: any, rows: any[]): Promise<Set<string>> {
  const orgIds = [...new Set(rows.map((o: any) => o?.organization_id).filter(Boolean))];
  if (orgIds.length === 0) return new Set();

  const { data: feature, error: featErr } = await supabase
    .from('features')
    .select('id')
    .eq('feature_key', 'featured_employer')
    .maybeSingle();
  if (featErr || !feature) return new Set();

  const { data: overrides, error: ovErr } = await supabase
    .from('tenant_entitlement_overrides')
    .select('tenant_id, expires_at')
    .eq('feature_id', feature.id)
    .eq('is_enabled', true)
    .in('tenant_id', orgIds);
  if (ovErr) return new Set();

  const now = Date.now();
  return new Set(
    (overrides || [])
      .filter((ov: any) => !ov.expires_at || new Date(ov.expires_at).getTime() > now)
      .map((ov: any) => String(ov.tenant_id))
  );
}

const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const env = context.env as unknown as Record<string, string>;
  const supabase = getServiceClient(env as any);
  const body: any = await context.request.json().catch(() => ({}));
  const { action } = body;
  if(['create-shortlist','update-shortlist','delete-shortlist','add-candidate-to-shortlist','add-application-to-shortlist','remove-candidate-from-shortlist','update-shortlist-candidate-notes','update-interview','delete-interview','update-scorecard','update-interview-status','update-application-status','bulk-update-applications'].includes(action)){const user=getContextUser(context);const orgId=await getActiveOrgId(supabase,user);if(!orgId||!(await verifyOrgPermission(supabase, user, orgId, 'recruitment.candidates_manage')).allowed)return apiError(403,'FORBIDDEN','Candidate management permission is required',context.request);}

  if (!action) return apiError(400, 'VALIDATION_ERROR', 'action is required', context.request);

  const user = getContextUser(context), learner = user.roles?.includes('learner') === true;
  const organizationId = learner ? null : await getActiveOrgId(supabase, user);
  const subject = learner ? { kind: 'user' as const, id: user.id } : organizationId ? { kind: 'organization' as const, id: organizationId } : null;
  if (!subject) return apiError(403, 'FORBIDDEN', 'An active recruitment organization is required', context.request);
  const readActions = new Set(['can-proceed-pipeline', 'get-opportunities-stats', 'get-placement-stats', 'get-application-resume',
    'has-applied', 'get-learner-applications', 'get-learner-application-stats', 'get-all-applications', 'get-application', 'get-application-stats',
    'get-recent-applications', 'get-all-applicants', 'get-applicant-stats', 'get-companies-with-applications',
    'get-pipeline-data-for-application', 'check-openings-available', 'get-opportunity-with-openings', 'get-interviews',
    'get-interview-by-id', 'get-interviews-for-learner', 'get-upcoming-interviews', 'get-pending-scorecards', 'get-reminder-history',
    'is-saved', 'get-saved-job-ids', 'get-saved-jobs-with-details', 'get-saved-jobs-with-applied-status', 'get-saved-jobs-count',
    'get-search-history', 'get-most-searched-terms', 'get-shortlists', 'get-shortlist-by-id', 'get-shortlist-candidates',
    'is-learner-in-shortlist', 'get-shortlists-for-learner', 'get-export-history', 'get-opportunities-by-ids', 'get-skills-by-learner-ids']);
  const lifecycle = await requireSubscriptionAccess({ env: context.env as PagesEnv, request: context.request, actorId: user.id,
    subject,
    mode: readActions.has(action) || (action === 'recruiter-saved-searches' && body.sub_action === 'get') ? 'read' : 'write' });
  if (lifecycle instanceof Response) return lifecycle;

  switch (action) {

    // ── Existing actions ──
    case 'can-proceed-pipeline': {
      const user = getContextUser(context);
      const { application_id } = body;
      if (!application_id) return apiError(400, 'VALIDATION_ERROR', 'application_id required', context.request);
      // 🔒 Object-level authz (OWASP API1): the pipeline oracle must only ever
      // be consulted for an application targeting one of THIS org's
      // opportunities — otherwise it is a cross-tenant metadata oracle.
      const orgId = await getActiveOrgId(supabase, user);
      if (!orgId) return apiError(403, 'FORBIDDEN', 'No active organization for this user', context.request);
      const orgOppIds = await getOrgOwnedOpportunityIds(supabase, orgId);
      const { data: appRow, error: appErr } = await supabase
        .from('applied_jobs')
        .select('opportunity_id')
        .eq('id', String(application_id))
        .limit(1)
        .maybeSingle();
      if (appErr) return apiDbError(appErr, context.request);
      if (!appRow || !orgOppIds.includes(String(appRow.opportunity_id ?? ''))) {
        return apiError(403, 'FORBIDDEN', 'Application does not belong to your organization', context.request);
      }
      const { data, error } = await supabase.rpc('can_proceed_in_pipeline', { p_application_id: application_id });
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ canProceed: data }, context.request);
    }

    case 'increment-search-usage': {
      const user = getContextUser(context);
      const { search_id } = body;
      if (!search_id) return apiError(400, 'VALIDATION_ERROR', 'search_id required', context.request);
      // 🔒 Object-level authz (OWASP API1): a saved search may only be
      // incremented by its owner — never used as a cross-user write.
      const { data: row, error: rowErr } = await supabase
        .from('recruiter_saved_searches')
        .select('recruiter_id')
        .eq('id', String(search_id))
        .limit(1)
        .maybeSingle();
      if (rowErr) return apiDbError(rowErr, context.request);
      if (!row || String(row.recruiter_id ?? '') !== String(user.id)) {
        return apiError(403, 'FORBIDDEN', 'You do not own this saved search', context.request);
      }
      const { error } = await supabase.rpc('increment_search_usage', { search_id });
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ incremented: true }, context.request);
    }

    case 'boost-opportunity': {
      if (!organizationId) return apiError(403, 'FORBIDDEN', 'An active recruitment organization is required', context.request);
      const target = z.string().uuid().safeParse(body.id);
      const key = z.string().uuid().optional().safeParse(body.requestId);
      if (!target.success || !key.success) return apiError(400, 'VALIDATION_ERROR', 'A valid opportunity ID and request ID are required', context.request);
      const access = await verifyOrgAccess(supabase, user.sub, organizationId);
      if (!access.allowed) return access.error || apiError(403, 'FORBIDDEN', 'Access denied to this organization', context.request);
      const result = await boostRecruiterOpportunity({
        env: context.env as PagesEnv, request: context.request, actorId: user.id, organizationId, database: supabase,
      }, target.data, key.data ?? crypto.randomUUID());
      return result instanceof Response ? result : apiSuccess({ boosted: true, ...result }, context.request);
    }

    case 'recruiter-saved-searches': {
      const user = getContextUser(context);
      const subAction = body.sub_action;

      if (subAction === 'get') {
        const { id } = body;
        if (id) {
          const { data, error } = await supabase.from('recruiter_saved_searches').select('*').eq('id', id).eq('recruiter_id', user.id).maybeSingle();
          if (error) return apiDbError(error, context.request);
          return apiSuccess({ search: data }, context.request);
        }
        const { data, error } = await supabase.from('recruiter_saved_searches').select('*').eq('recruiter_id', user.id).order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request);
        return apiSuccess({ searches: data || [] }, context.request);
      }
      if (subAction === 'create') {
        const { name, search_criteria } = body;
        if (!name) return apiError(400, 'VALIDATION_ERROR', 'name required', context.request);
        const { data, error } = await supabase.from('recruiter_saved_searches').insert({ recruiter_id: user.id, name, search_criteria: search_criteria || {}, use_count: 0 }).select().single();
        if (error) return apiDbError(error, context.request);
        return apiSuccess({ search: data }, context.request);
      }
      if (subAction === 'update') {
        const { id, ...updates } = body;
        if (!id) return apiError(400, 'VALIDATION_ERROR', 'id required', context.request);
        const { data, error } = await supabase.from('recruiter_saved_searches').update(updates).eq('id', id).eq('recruiter_id', user.id).select().single();
        if (error) return apiDbError(error, context.request);
        return apiSuccess({ search: data }, context.request);
      }
      if (subAction === 'delete') {
        const { id } = body;
        if (!id) return apiError(400, 'VALIDATION_ERROR', 'id required', context.request);
        const { error } = await supabase.from('recruiter_saved_searches').delete().eq('id', id).eq('recruiter_id', user.id);
        if (error) return apiDbError(error, context.request);
        return apiSuccess({ deleted: true }, context.request);
      }
      return apiError(400, 'VALIDATION_ERROR', `Unknown sub_action: ${subAction}`, context.request);
    }

    // ── opportunity actions ──
    case 'create-opportunity': {
      const opportunity = body.opportunity;
      if (!opportunity) return apiError(400, 'VALIDATION_ERROR', 'opportunity data required', context.request);
      if (opportunity.learning_requirements !== undefined) {
        try { opportunity.learning_requirements = await validateLearningRequirements(supabase,context.env as any,opportunity.learning_requirements); }
        catch(e) { return e instanceof LearningError ? apiError(e.status,e.code,e.message,context.request) : apiError(503,'LEARNING_UNAVAILABLE','Learning requirements could not be verified.',context.request); }
      }
      if (typeof opportunity.skills_required === 'string') opportunity.skills_required = stringSkills(opportunity.skills_required);
      if (opportunity.skills_required != null && (!Array.isArray(opportunity.skills_required) || opportunity.skills_required.some((skill: unknown) => typeof skill !== 'string'))) {
        return apiError(400, 'VALIDATION_ERROR', 'skills_required must be an array of strings', context.request);
      }

      // 🔒 Quota check: Enforce active_job_posts plan entitlement
      const user = getContextUser(context);
      let organizationId = opportunity.organization_id || (user as any)?.org_id;
      if (!organizationId && user?.id) {
        const { data: mem } = await supabase
          .from('organization_members')
          .select('organization_id')
          .eq('user_id', user.id)
          .limit(1)
          .maybeSingle();
        organizationId = mem?.organization_id;
      }

      // 🔒 Fail-closed + authority: a client-named organization different from
      // the JWT org requires verified membership; unresolvable orgs cannot
      // create postings at all (fixes the verifyOrgAccess-less corner).
      if (!organizationId) {
        return apiError(400, 'VALIDATION_ERROR', 'organizationId is required', context.request);
      }
      if ((user as any)?.org_id && (user as any)?.org_id !== organizationId) {
        const access = await verifyOrgAccess(supabase, user.sub, organizationId);
        if (!access.allowed) {
          return access.error || apiError(403, 'FORBIDDEN', 'Access denied to this organization', context.request);
        }
      }
      // 🔒 The row is always owned by the verified organization, never the raw body value
      opportunity.organization_id = organizationId;
      // 🔒 Authorship is server-set: no client-created_by trust
      opportunity.created_by = user.id;

      if (organizationId) {
        // 🔒 Quota check: Enforce active_job_posts plan entitlement.
        // getNumericLimit is the bounded hot-path resolver; fail-closed at this
        // call site: an unresolvable plan/entitlement (null result, or a
        // disabled feature) denies the posting rather than allowing it unchecked.
        const entitlement = await getNumericLimit(context.env as PagesEnv, supabase, organizationId, user.id, 'active_job_posts');
        if (!entitlement || !entitlement.enabled) {
          return apiError(
            402,
            'QUOTA_EXCEEDED',
            'Your plan does not include permission to publish job posts, or the limit could not be verified. Please upgrade your recruiter plan or contact support.',
            context.request
          );
        }
        // enabled && limit === null ⇒ explicit "no enforced limit" entitlement
        // (Enterprise custom style per the entitlement service contract).
        if (entitlement.limit !== null) {
          const { count, error: countErr } = await supabase
            .from('opportunities')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .or('is_active.eq.true,status.eq.open');

          if (countErr) {
            console.error('[Opportunities] Failed to count active job posts:', countErr);
            return apiDbError(countErr, context.request);
          }

          if (typeof count === 'number' && count >= entitlement.limit) {
            return apiError(
              402,
              'QUOTA_EXCEEDED',
              `Your current plan allows up to ${entitlement.limit} active job posts. You currently have ${count} active posts. Please upgrade your recruiter plan to publish more opportunities.`,
              context.request
            );
          }
        }
      }

      const { data, error } = await supabase.from('opportunities').insert([opportunity]).select().single();
      if (error) return apiDbError(error, context.request);
      context.waitUntil(wakeJobIndex(context.env));
      await notifyLearnersOfNewOpportunity(supabase, data);
      return apiSuccess({ opportunity: data }, context.request);
    }

    case 'update-opportunity': {
      const { action: _action, id, updates: nestedUpdates, ...flatUpdates } = body;
      const updates = nestedUpdates || flatUpdates;
      if (!id) return apiError(400, 'VALIDATION_ERROR', 'id required', context.request);
      if (updates.learning_requirements !== undefined) {
        if(!Number.isSafeInteger(updates.learning_requirements_version)||updates.learning_requirements_version<1)return apiError(400,'VALIDATION_ERROR','Provide the current learning requirements version before editing.',context.request);
        try { updates.learning_requirements = await validateLearningRequirements(supabase,context.env as any,updates.learning_requirements); }
        catch(e) { return e instanceof LearningError ? apiError(e.status,e.code,e.message,context.request) : apiError(503,'LEARNING_UNAVAILABLE','Learning requirements could not be verified.',context.request); }
      }
      if (typeof updates.skills_required === 'string') updates.skills_required = stringSkills(updates.skills_required);
      if (updates.skills_required != null && (!Array.isArray(updates.skills_required) || updates.skills_required.some((skill: unknown) => typeof skill !== 'string'))) {
        return apiError(400, 'VALIDATION_ERROR', 'skills_required must be an array of strings', context.request);
      }
      const existing = await findOpportunityById(supabase, id, 'id, organization_id, created_by, status, is_active');
      if (existing.error) return apiDbError(existing.error, context.request);
      if (!existing.data) return apiError(404, 'NOT_FOUND', 'Opportunity not found', context.request);

      // 🔒 Ownership (§6.3 completion): only the owning organization/author may update
      const user = getContextUser(context);
      const orgId = (user as any)?.org_id || null;
      const owns = existing.data.organization_id ? existing.data.organization_id === orgId : existing.data.created_by === user.id;
      if (!owns) return apiError(403, 'FORBIDDEN', 'You do not have access to this opportunity', context.request);

      delete updates.organization_id; // never allow re-owning the row
      delete updates.created_by;
      // 🔒 Server-owned counters: client updates must never inflate activity
      // metrics that the quota/usage surfaces read back.
      delete updates.applications_count;
      delete updates.messages_count;
      delete updates.views_count;
      delete updates.posted_date;

      // 🔒 Status whitelist + server-owned visibility (parity with
      // update-requisition / the hardened legacy alias in recruiter/actions.ts):
      // the update payload may no longer set is_active directly and status
      // transitions validate against the same server-side whitelist the
      // requisition actions use — visibility always mirrors the enforced
      // status.
      if (updates.status !== undefined) {
        const nextStatus = String(updates.status).trim().toLowerCase();
        if (!(ALLOWED_REQUISITION_STATUSES as readonly string[]).includes(nextStatus)) {
          return apiError(
            400,
            'VALIDATION_ERROR',
            `Invalid status '${updates.status}'. Allowed values: ${ALLOWED_REQUISITION_STATUSES.join(', ')}`,
            context.request
          );
        }
        updates.status = nextStatus;
        updates.is_active = nextStatus === 'open';
      }

      // 🔒 Publishing a draft must respect the active_job_posts plan quota
      // (H4 bypass fix — mirrors recruiter/actions.ts update-opportunity):
      // becomesVisible ⇔ the update toggles the post into the open/is_active
      // state it didn't already have; the count excludes this post itself.
      const currentlyVisible = existing.data.status === 'open' || existing.data.is_active === true;
      const becomesVisible = !currentlyVisible && (updates.status === 'open' || updates.is_active === true);
      if (becomesVisible && existing.data.organization_id) {
        // getNumericLimit hot-path resolver; fail-closed: an unresolvable or
        // disabled entitlement denies the publish rather than allowing it.
        const entitlement = await getNumericLimit(context.env as PagesEnv, supabase, existing.data.organization_id, user.id, 'active_job_posts');
        if (!entitlement || !entitlement.enabled) {
          return apiError(
            402,
            'QUOTA_EXCEEDED',
            'Your plan does not include permission to publish job posts, or the limit could not be verified. Please upgrade your recruiter plan or contact support.',
            context.request
          );
        }
        if (entitlement.limit !== null) {
          const { count, error: countErr } = await supabase
            .from('opportunities')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', existing.data.organization_id)
            .neq('id', existing.data.id)
            .or('is_active.eq.true,status.eq.open');
          if (countErr) return apiDbError(countErr, context.request);
          if (typeof count === 'number' && count >= entitlement.limit) {
            return apiError(
              402,
              'QUOTA_EXCEEDED',
              `Your current plan allows up to ${entitlement.limit} active job posts. You currently have ${count} active posts. Please upgrade your recruiter plan to publish more opportunities.`,
              context.request
            );
          }
        }
      }

      const { data, error } = await supabase.from('opportunities').update(updates).eq('id', existing.data.id).select().single();
      if (error) return apiDbError(error, context.request);
      context.waitUntil(wakeJobIndex(context.env));
      return apiSuccess({ opportunity: data }, context.request);
    }

    case 'delete-opportunity': {
      const { id } = body;
      if (!id) return apiError(400, 'VALIDATION_ERROR', 'id required', context.request);
      const existing = await findOpportunityById(supabase, id, 'id, organization_id, created_by');
      if (existing.error) return apiDbError(existing.error, context.request);
      if (!existing.data) return apiError(404, 'NOT_FOUND', 'Opportunity not found', context.request);

      // 🔒 Ownership (§6.3 completion): only the owning organization/author may delete
      const user = getContextUser(context);
      const orgId = (user as any)?.org_id || null;
      const owns = existing.data.organization_id ? existing.data.organization_id === orgId : existing.data.created_by === user.id;
      if (!owns) return apiError(403, 'FORBIDDEN', 'You do not have access to this opportunity', context.request);

      const { error } = await supabase.from('opportunities').delete().eq('id', existing.data.id);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ deleted: true }, context.request);
    }

    case 'increment-view-count': {
      const { id } = body;
      if (!id) return apiError(400, 'VALIDATION_ERROR', 'id required', context.request);
      // Existence check only — the increment itself is delegated to the
      // SECURITY DEFINER RPC increment_opportunity_views(p_id) (contract with
      // the concurrently-shipped migration), which performs the counter
      // update atomically inside Postgres. A read-then-write UPDATE here was
      // racy under concurrent viewers.
      const existing = await findOpportunityById(supabase, id, 'id');
      if (existing.error) return apiDbError(existing.error, context.request);
      if (!existing.data) return apiError(404, 'NOT_FOUND', 'Opportunity not found', context.request);
      const { data: incremented, error } = await supabase.rpc('increment_opportunity_views', { p_id: existing.data.id });
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ incremented: true, views_count: incremented ?? null }, context.request);
    }

    case 'get-opportunities-stats': {
      const { count: total, error: totalError } = await supabase.from('opportunities').select('*', { count: 'exact', head: true });
      if (totalError) return apiDbError(totalError, context.request);
      const { count: active, error: activeError } = await supabase.from('opportunities').select('*', { count: 'exact', head: true }).or('status.eq.open,is_active.eq.true');
      if (activeError) return apiDbError(activeError, context.request);
      const { count: draft, error: draftError } = await supabase.from('opportunities').select('*', { count: 'exact', head: true }).eq('status', 'draft');
      if (draftError) return apiDbError(draftError, context.request);
      const { count: closed, error: closedError } = await supabase.from('opportunities').select('*', { count: 'exact', head: true }).eq('status', 'closed');
      if (closedError) return apiDbError(closedError, context.request);
      const { count: cancelled, error: cancelledError } = await supabase.from('opportunities').select('*', { count: 'exact', head: true }).eq('status', 'cancelled');
      if (cancelledError) return apiDbError(cancelledError, context.request);
      return apiSuccess({ total: total || 0, active: active || 0, draft: draft || 0, closed: closed || 0, cancelled: cancelled || 0 }, context.request);
    }

    case 'get-placement-stats': {
      const { collegeId: explicitCollegeId } = body;
      const authUser = getContextUser(context);

      // 🔒 No client-trusted collegeId: an explicit college_id is only honored
      // when it matches the caller's own active organization (there is no
      // college-role util in this codebase, so no other bypass exists).
      if (explicitCollegeId && explicitCollegeId !== (authUser as any)?.org_id) {
        return apiError(403, 'FORBIDDEN', 'You may only view placement stats for your own organization', context.request);
      }
      const collegeId = (authUser as any)?.org_id;

      // Security check: collegeId must be present to prevent data leakage
      if (!collegeId) {
        return apiError(400, 'VALIDATION_ERROR', 'College ID is required', context.request);
      }

      let learnersQuery = supabase.from('learners').select('*', { count: 'exact', head: true });
      learnersQuery = learnersQuery.eq('college_id', collegeId);
      const { count: totallearners, error: totalError } = await learnersQuery;
      if (totalError) return apiDbError(totalError, context.request);

      let placementQuery = supabase
        .from('applied_jobs')
        .select(`id, learner_id, opportunities!fk_applied_jobs_opportunity(salary_range_max, salary_range_min, employment_type)`)
        .eq('application_status', 'accepted');

      const { data: collegelearners } = await supabase.from('learners').select('id').eq('college_id', collegeId);
      const learnerIds = collegelearners?.map(s => s.id) || [];
      
      if (learnerIds.length === 0) {
        return apiSuccess({ learnersPlaced: 0, placementRate: 0, totallearners: totallearners || 0, avgCTC: 0, medianCTC: 0, highestCTC: 0 }, context.request);
      }
      
      placementQuery = placementQuery.in('learner_id', learnerIds);

      const { data: placements, error: placementError } = await placementQuery;
      if (placementError) return apiDbError(placementError, context.request);

      const uniqueLearnerIds = new Set();
      const salaries: number[] = [];
      (placements || []).forEach(p => {
        uniqueLearnerIds.add(p.learner_id);
        const opp = p.opportunities as any;
        if (opp) {
          const salary = opp.salary_range_max || opp.salary_range_min || 0;
          if (salary > 0) salaries.push(Number(salary));
        }
      });
      const learnersPlaced = uniqueLearnerIds.size;
      salaries.sort((a, b) => a - b);
      const avgCTC = salaries.length > 0 ? salaries.reduce((s, v) => s + v, 0) / salaries.length : 0;
      const medianCTC = salaries.length > 0
        ? salaries.length % 2 === 0 ? (salaries[salaries.length / 2 - 1] + salaries[salaries.length / 2]) / 2 : salaries[Math.floor(salaries.length / 2)]
        : 0;
      const highestCTC = salaries.length > 0 ? Math.max(...salaries) : 0;
      const placementRate = totallearners && totallearners > 0 ? (learnersPlaced / totallearners) * 100 : 0;

      return apiSuccess({
        learnersPlaced, placementRate: Math.round(placementRate * 10) / 10,
        totallearners: totallearners || 0, avgCTC, medianCTC, highestCTC
      }, context.request);
    }

    case 'get-application-resume':
    case 'set-application-resume': {
      const user = getContextUser(context);
      const { data: learner, error } = await supabase.from('learners').select('id, resumeUrl')
        .eq('id', body.learner_id).eq('user_id', user.id).maybeSingle();
      if (error) return apiError(503, 'PROFILE_UNAVAILABLE', 'Your profile could not be loaded.', context.request);
      if (!learner) return apiError(403, 'FORBIDDEN', 'Only your own resume may be attached.', context.request);
      const value = action === 'set-application-resume' ? body.resume_url : learner.resumeUrl;
      if (action === 'get-application-resume' && !value) return apiSuccess({ resume: null }, context.request);
      try {
        const resume = await validateApplicationResume(context.env, user.id, value, context.request.url);
        if (action === 'set-application-resume') {
          const { error: saveError } = await supabase.from('learners').update({ resumeUrl: resume.url })
            .eq('id', learner.id).eq('user_id', user.id);
          if (saveError) return apiDbError(saveError, context.request);
        }
        return apiSuccess({ resume }, context.request);
      } catch (error) {
        if (error instanceof ApplicationResumeError) {
          if (action === 'get-application-resume' && error.status === 400)
            return apiSuccess({ resume: null, validationMessage: error.message }, context.request);
          return apiError(error.status, error.code, error.message, context.request);
        }
        throw error;
      }
    }

    // ── applied_jobs / application actions ──
    case 'apply-to-job': {
      const user = getContextUser(context);
      const { learner_id, opportunity_id } = body;
      if (!learner_id || !opportunity_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id and opportunity_id required', context.request);
      const { data: owner, error: ownerError } = await supabase.from('learners').select('id, resumeUrl').eq('id', learner_id).eq('user_id', user.id).maybeSingle();
      if (ownerError) return apiError(503, 'PROFILE_UNAVAILABLE', 'Learner profile is temporarily unavailable', context.request);
      if (!owner) return apiError(403, 'FORBIDDEN', 'Only your own applications may be submitted', context.request);
      try { await validateApplicationResume(context.env, user.id, owner.resumeUrl, context.request.url); }
      catch (error) {
        if (error instanceof ApplicationResumeError) return apiError(error.status, error.code, error.message, context.request);
        throw error;
      }
      const available = await findOpportunityById(supabase, opportunity_id, 'id,organization_id,status,is_active,deadline,learning_requirements,learning_requirements_version');
      if (available.error) return apiError(503, 'OPPORTUNITY_UNAVAILABLE', 'Opportunity could not be verified', context.request);
      if (!isEligibleJob(available.data)) return apiError(409, 'OPPORTUNITY_CLOSED', 'Opportunity is no longer available', context.request);

      const { data: existing } = await supabase.from('applied_jobs').select('id').eq('learner_id', learner_id).eq('opportunity_id', opportunity_id).maybeSingle();
      if (existing) return apiSuccess({ success: false, message: 'You have already applied to this job', data: existing }, context.request);

      let learningVerification: string | null;
      try { learningVerification = await verifyLearningApplication(supabase,context.env as any,user.id,learner_id,available.data); }
      catch(e) { return e instanceof LearningError ? apiError(e.status,e.code,e.message,context.request) : apiError(503,'LEARNING_UNAVAILABLE','Learning evidence could not be verified. Please retry.',context.request); }

      const { data: learner } = await supabase.from('learners').select('name, email, contact_number').eq('id', learner_id).maybeSingle();
      if (!learner) return apiSuccess({ success: false, message: 'Learner profile not found' }, context.request);

      const { data, error } = await supabase.from('applied_jobs').insert([{ learner_id, opportunity_id, application_status: 'applied', ...(learningVerification ? {learning_verification_id:learningVerification} : {}) }]).select().single();
      if (error) return apiDbError(error, context.request);

      try {
        await supabase.from('pipeline_candidates').insert([{
          opportunity_id, learner_id, organization_id: available.data.organization_id, candidate_name: learner.name || 'Unknown', candidate_email: learner.email || '',
          candidate_phone: learner.contact_number || '', stage: 'sourced', source: 'direct_application',
          status: 'active', added_at: new Date().toISOString(), stage_changed_at: new Date().toISOString()
        }]);
      } catch (_) { }

      return apiSuccess({ success: true, message: 'Application submitted successfully!', data }, context.request);
    }

    case 'has-applied': {
      const { learner_id, opportunity_id } = body;
      if (!learner_id || !opportunity_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id and opportunity_id required', context.request);
      const { data } = await supabase.from('applied_jobs').select('id').eq('learner_id', learner_id).eq('opportunity_id', opportunity_id).maybeSingle();
      return apiSuccess({ hasApplied: !!data }, context.request);
    }

    case 'get-learner-applications': {
      const { learner_id, status, limit } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      let query = supabase.from('applied_jobs').select('*, opportunity:opportunities!fk_applied_jobs_opportunity(id, job_title, title, company_name, company_logo, location, employment_type, salary_range_min, salary_range_max, mode, department, recruiter_id, experience_level)').eq('learner_id', learner_id).order('applied_at', { ascending: false });
      if (status) query = query.eq('application_status', status);
      if (limit) query = query.limit(limit);
      const { data, error } = await query;
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ applications: data || [] }, context.request);
    }

    case 'get-learner-application-stats': {
      const { learner_id } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      const { data, error } = await supabase.from('applied_jobs').select('application_status').eq('learner_id', learner_id);
      if (error) return apiDbError(error, context.request);
      const stats = (data || []).reduce((acc, app) => {
        acc.total++;
        if (Object.hasOwn(acc, app.application_status)) acc[app.application_status]++;
        return acc;
      }, { total: 0, applied: 0, viewed: 0, under_review: 0, interview_scheduled: 0, interviewed: 0, offer_received: 0, accepted: 0, rejected: 0, withdrawn: 0 });
      return apiSuccess({ stats }, context.request);
    }

    case 'get-application':
    case 'get-all-applications': {
      const singleApplication = action === 'get-application';
      const page = z.object({
        limit: z.number().int().min(1).max(100).default(100),
        cursor: z.object({
          appliedAt: z.string().datetime({ offset: true }),
          id: z.string().uuid(),
        }).optional(),
        // Reject obsolete offset requests rather than returning the first page again.
        offset: z.literal(0).optional(),
      }).safeParse(body);
      if (!page.success) return apiError(400, 'VALIDATION_ERROR', 'Use a limit from 1 to 100 and a valid application cursor.', context.request);
      const { limit, cursor } = page.data;
      if (singleApplication && !z.string().uuid().safeParse(body.id).success) {
        return apiError(400, 'VALIDATION_ERROR', 'A valid application ID is required.', context.request);
      }
      const { status, date_from, date_to, search, company_name, department, employment_type, college_id: requestedCollegeId } = body;
      // 🔒 ORG SCOPING (OWASP API1): applied_jobs carries learner PII; listable
      // rows are only those whose opportunity belongs to the caller's active
      // organization. Empty org ⇒ empty list (never a cross-org dump).
      const user = getContextUser(context);
      const college_id = requestedCollegeId ?? (singleApplication && user.roles?.includes('college_admin') ? organizationId : undefined);
      const emptyResult = () => apiSuccess(singleApplication ? { application: null } : { applications: [], nextCursor: null }, context.request);
      // A college owns no opportunities, so its admin is scoped by their OWN college's learners instead.
      // Both conditions come from the verified token, never from client input: the requested college must
      // be the caller's active org, and the caller must hold college_admin. Any other college_id stays a
      // plain post-filter inside the org scope below.
      const collegeAdminView = typeof college_id === 'string' && college_id.length > 0
        && organizationId === college_id && user.roles?.includes('college_admin') === true;
      if (collegeAdminView) {
        // A global role and active-org claim do not prove college administration.
        const { data: colleges, error: collegeError } = await supabase.from('organizations')
          .select('id, admin_id').eq('id', college_id).eq('organization_type', 'college').limit(1);
        if (collegeError) return apiDbError(collegeError, context.request);
        const college = colleges?.[0];
        if (!college) return apiError(403, 'FORBIDDEN', 'College administrator access is required.', context.request);
        // Preserve primary-admin access for legacy colleges without membership rows.
        if (college.admin_id !== user.id) {
          const { data: memberships, error: membershipError } = await supabase.from('organization_members')
            .select('organization_id').eq('organization_id', college.id).eq('user_id', user.id)
            .eq('status', 'active').in('role', ['owner', 'admin']).limit(1);
          if (membershipError) return apiDbError(membershipError, context.request);
          if (!memberships?.length) return apiError(403, 'FORBIDDEN', 'College administrator access is required.', context.request);
        }
      }
      // Recruiter ownership lookups are not needed for a college-scoped read.
      let ownedOpportunityIds: string[] = [];
      if (!collegeAdminView && organizationId) {
        // The shared helper treats lookup failures as empty scope. Here that
        // would falsely signal the end of a successfully loaded application list.
        const { data: ownedOpportunities, error: scopeError } = await supabase
          .from('opportunities').select('id').eq('organization_id', organizationId);
        if (scopeError) return apiDbError(scopeError, context.request);
        ownedOpportunityIds = (ownedOpportunities || []).map(row => row.id);
      }
      if (!collegeAdminView && ownedOpportunityIds.length === 0) return emptyResult();
      let query: any = collegeAdminView
        ? supabase.from('applied_jobs').select(`${COLLEGE_APPLICATION_FIELDS.join(',')},college_scope:learners!fk_applied_jobs_learner!inner(college_id)`).eq('college_scope.college_id', college_id)
        : supabase.from('applied_jobs').select('*').in('opportunity_id', ownedOpportunityIds);
      query = query.order('applied_at', { ascending: false }).order('id', { ascending: false });
      if (singleApplication) query = query.eq('id', body.id);
      if (!singleApplication && cursor) {
        // Preserve timestamp precision from PostgreSQL, including microseconds.
        const timestamp = JSON.stringify(cursor.appliedAt);
        query = query.or(`applied_at.lt.${timestamp},and(applied_at.eq.${timestamp},id.lt.${cursor.id})`);
      }
      if (status) query = query.eq('application_status', status);
      if (date_from) query = query.gte('applied_at', date_from);
      if (date_to) query = query.lte('applied_at', date_to);
      const { data: appliedRows, error: appliedJobsError } = await query.limit(singleApplication ? 1 : limit);
      if (appliedJobsError) return apiDbError(appliedJobsError, context.request);
      // Use the last raw row even if post-filters remove all visible matches.
      const lastRow = appliedRows?.[appliedRows.length - 1];
      const nextCursor = !singleApplication && appliedRows?.length === limit
        ? { appliedAt: lastRow.applied_at, id: lastRow.id } : null;
      const appliedJobs = collegeAdminView
        ? (appliedRows || []).map((job: Record<string, unknown>) => collegeFields(job, COLLEGE_APPLICATION_FIELDS))
        : appliedRows;
      if (!appliedJobs || appliedJobs.length === 0) return emptyResult();

      const learnerIds = [...new Set(appliedJobs.map(job => job.learner_id))];
      const opportunityIds = [...new Set(appliedJobs.map(job => job.opportunity_id))];

      const [{ data: learnerRows, error: learnerError }, { data: opportunityRows, error: opportunityError }] = await Promise.all([
        supabase.from('zoho_recruiter_learners').select('id, user_id, name, email, contact_number, university, universityId, branch_field, course_name, college_school_name, district_name, currentCgpa, expectedGraduationDate, approval_status, college_id').in('id', learnerIds),
        supabase.from('opportunities').select(collegeAdminView ? COLLEGE_OPPORTUNITY_FIELDS.join(',') : '*').in('id', opportunityIds),
      ]);
      if (learnerError) return apiDbError(learnerError, context.request);
      if (opportunityError) return apiDbError(opportunityError, context.request);
      const opportunities = collegeAdminView
        ? (opportunityRows || []).map((row: Record<string, unknown>) => collegeFields(row, COLLEGE_OPPORTUNITY_FIELDS))
        : opportunityRows;
      // College admin: these are the admin's own college learners (guaranteed by the scope above), so the
      // recruiter candidate-view permission and contact redaction do not apply.
      const learners = collegeAdminView ? ((learnerRows || []) as any[]) : await recruiterProfiles(context, supabase, learnerRows || [], organizationId!);
      if (learners instanceof Response) return learners;

      const companyNames = [...new Set((opportunities || []).map(o => o.company_name).filter(Boolean))];
      let companies: any[] = [];
      if (companyNames.length > 0) {
        const { data: companiesData, error: companyError } = await supabase.from('companies').select('id, name, industry, companySize, hqCity, hqState, website, accountStatus').in('name', companyNames);
        if (companyError) return apiDbError(companyError, context.request);
        companies = companiesData || [];
      }

      const learnerMap = learners.reduce<Record<string, typeof learners[number]>>((acc, l) => { acc[l.id] = l; return acc; }, {});
      const oppMap = (opportunities || []).reduce((acc, o) => { acc[o.id] = o; return acc; }, {});
      const companyMap = companies.reduce((acc, c) => { acc[c.name] = c; return acc; }, {});

      let result = appliedJobs.map(job => {
        const learner = learnerMap[job.learner_id];
        const opp = oppMap[job.opportunity_id];
        const company = opp ? companyMap[opp.company_name] : null;
        return {
          ...job,
          learner: learner ? {
            id: learner.id, user_id: learner.user_id, name: learner.name || 'Unknown Learner',
            email: learner.email || 'No email', contact_number: learner.contact_number || '',
            university: learner.university || 'N/A', branch_field: learner.branch_field || '',
            course_name: learner.course_name || '', college_school_name: learner.college_school_name || '',
            district_name: learner.district_name || '', currentCgpa: learner.currentCgpa || null,
            expectedGraduationDate: learner.expectedGraduationDate || '', approval_status: learner.approval_status, college_id: learner.college_id
          } : { id: job.learner_id, user_id: '', name: 'Unknown Learner', email: 'No email', contact_number: '', university: 'N/A', branch_field: '', course_name: '', college_school_name: '', district_name: '', currentCgpa: null, expectedGraduationDate: '', approval_status: '', college_id: '' },
          opportunity: opp,
          company
        };
      });

      if (search) {
        const s = search.toLowerCase();
        result = result.filter(a => (a.learner?.name?.toLowerCase().includes(s) || a.learner?.email?.toLowerCase().includes(s) || a.opportunity?.title?.toLowerCase().includes(s) || a.opportunity?.job_title?.toLowerCase().includes(s) || a.opportunity?.company_name?.toLowerCase().includes(s) || a.company?.name?.toLowerCase().includes(s)));
      }
      if (company_name) result = result.filter(a => a.opportunity?.company_name === company_name);
      if (department) result = result.filter(a => a.learner?.branch_field === department || a.learner?.course_name === department || a.opportunity?.department === department);
      if (employment_type) result = result.filter(a => a.opportunity?.employment_type === employment_type);
      // College-admin rows are already scoped by the base learners join. The
      // recruiter view can omit private profiles and must not undo that result.
      if (college_id && !collegeAdminView) result = result.filter(a => a.learner?.college_id === college_id);

      return apiSuccess(singleApplication ? { application: result[0] || null } : { applications: result, nextCursor }, context.request);
    }

    case 'get-application-stats': {
      const { college_id, status, date_from, date_to } = body;
      if (college_id) {
        const { data: learners } = await supabase.from('learners').select('id').eq('college_id', college_id);
        const learnerIds = (learners || []).map(s => s.id);
        if (learnerIds.length === 0) return apiSuccess({ stats: { total: 0, applied: 0, viewed: 0, under_review: 0, interview_scheduled: 0, interviewed: 0, offer_received: 0, accepted: 0, rejected: 0, withdrawn: 0 } }, context.request);
        let query = supabase.from('applied_jobs').select('application_status').in('learner_id', learnerIds);
        if (status) query = query.eq('application_status', status);
        if (date_from) query = query.gte('applied_at', date_from);
        if (date_to) query = query.lte('applied_at', date_to);
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request);
        const stats = (data || []).reduce((acc, app) => { acc.total++; if (Object.hasOwn(acc, app.application_status)) acc[app.application_status]++; return acc; }, { total: 0, applied: 0, viewed: 0, under_review: 0, interview_scheduled: 0, interviewed: 0, offer_received: 0, accepted: 0, rejected: 0, withdrawn: 0 });
        return apiSuccess({ stats }, context.request);
      }
      // 🔒 ORG SCOPING: without a college filter the stats must still be
      // limited to applications against the caller's org-owned opportunities.
      // Empty org ⇒ zeroed stats (never a cross-org aggregate).
      const user = getContextUser(context);
      const scope = await resolveOrgScopeInfo(supabase, user);
      if (!scope.oppIds || scope.oppIds.length === 0) {
        return apiSuccess({ stats: { total: 0, applied: 0, viewed: 0, under_review: 0, interview_scheduled: 0, interviewed: 0, offer_received: 0, accepted: 0, rejected: 0, withdrawn: 0 } }, context.request);
      }
      let query = supabase.from('applied_jobs').select('application_status').in('opportunity_id', scope.oppIds);
      if (status) query = query.eq('application_status', status);
      if (date_from) query = query.gte('applied_at', date_from);
      if (date_to) query = query.lte('applied_at', date_to);
      const { data, error } = await query;
      if (error) return apiDbError(error, context.request);
      const stats = (data || []).reduce((acc, app) => { acc.total++; if (Object.hasOwn(acc, app.application_status)) acc[app.application_status]++; return acc; }, { total: 0, applied: 0, viewed: 0, under_review: 0, interview_scheduled: 0, interviewed: 0, offer_received: 0, accepted: 0, rejected: 0, withdrawn: 0 });
      return apiSuccess({ stats }, context.request);
    }

    case 'update-application-status': {
      const { id, status: newStatus, notes } = body;
      if (!id || !newStatus) return apiError(400, 'VALIDATION_ERROR', 'id and status required', context.request);
      // 🔒 Server-side whitelist for the status enum (derived from the applied_jobs
      // CHECK constraint); the update payload itself is fully server-constructed.
      if (!APPLICATION_STATUSES.includes(newStatus as any)) {
        return apiError(400, 'VALIDATION_ERROR', `Invalid status. Allowed values: ${APPLICATION_STATUSES.join(', ')}`, context.request);
      }
      // 🔒 Object-level authz (OWASP API1): fetch the row first, then verify the
      // caller is org-member of the owning opportunity or the owning learner.
      const appRow = await getApplicationRow(supabase, id);
      if (!appRow) return apiError(404, 'NOT_FOUND', 'Application not found', context.request);
      const user = getContextUser(context);
      const scope = await resolveOrgScopeInfo(supabase, user);
      if (!(await canMutateApplication(supabase, user, scope, appRow))) {
        return apiError(403, 'FORBIDDEN', 'You do not have access to this application', context.request);
      }
      const updateData: any = { application_status: newStatus, updated_by: user.id, updated_at: new Date().toISOString() };
      if (notes) updateData.notes = notes;
      if (newStatus === 'viewed') updateData.viewed_at = new Date().toISOString();
      else if (newStatus === 'interview_scheduled') updateData.interview_scheduled_at = new Date().toISOString();
      const { data, error } = await supabase.from('applied_jobs').update(updateData).eq('id', appRow.id).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ application: data }, context.request);
    }

    case 'bulk-update-applications': {
      const { ids, status: newStatus, notes } = body;
      if (!ids || !Array.isArray(ids) || ids.length === 0 || !newStatus) return apiError(400, 'VALIDATION_ERROR', 'ids array and status required', context.request);
      // 🔒 Server-side status whitelist (applied_jobs CHECK constraint).
      if (!APPLICATION_STATUSES.includes(newStatus as any)) {
        return apiError(400, 'VALIDATION_ERROR', `Invalid status. Allowed values: ${APPLICATION_STATUSES.join(', ')}`, context.request);
      }
      // 🔒 Object-level authz, all-or-nothing: fetch EVERY target row first;
      // if any id is outside the caller's scope nothing is applied (no partial
      // cross-org mutation).
      const user = getContextUser(context);
      const scope = await resolveOrgScopeInfo(supabase, user);
      const { data: appRows, error: fetchErr } = await supabase
        .from('applied_jobs')
        .select('id, learner_id, opportunity_id')
        .in('id', ids);
      if (fetchErr) return apiDbError(fetchErr, context.request);
      const found = new Set((appRows || []).map((r: any) => r.id));
      const missing = ids.filter((x: any) => !found.has(String(x)));
      if (missing.length > 0) {
        return apiError(404, 'NOT_FOUND', 'One or more applications were not found', context.request);
      }
      for (const row of appRows || []) {
        if (!(await canMutateApplication(supabase, user, scope, row))) {
          return apiError(403, 'FORBIDDEN', 'You do not have access to one or more of the selected applications', context.request);
        }
      }
      const updateData: any = { application_status: newStatus, updated_by: user.id, updated_at: new Date().toISOString() };
      if (notes) updateData.notes = notes;
      if (newStatus === 'viewed') updateData.viewed_at = new Date().toISOString();
      else if (newStatus === 'interview_scheduled') updateData.interview_scheduled_at = new Date().toISOString();
      const { data, error } = await supabase.from('applied_jobs').update(updateData).in('id', ids).select();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ applications: data || [] }, context.request);
    }

    case 'withdraw-application': {
      const { id, learner_id } = body;
      if (!id || !learner_id) return apiError(400, 'VALIDATION_ERROR', 'id and learner_id required', context.request);
      // 🔒 Learner ownership (mirrors apply-to-job): the learner_id in the body
      // must be bound to the caller's user account.
      const user = getContextUser(context);
      if (!(await assertLearnerOwnership(supabase, user, learner_id))) {
        return apiError(403, 'FORBIDDEN', 'Only your own applications may be withdrawn', context.request);
      }
      const { data, error } = await supabase.from('applied_jobs').update({ application_status: 'withdrawn', updated_at: new Date().toISOString() }).eq('id', id).eq('learner_id', learner_id).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, message: 'Application withdrawn successfully', data }, context.request);
    }

    case 'delete-application': {
      const { id, learner_id } = body;
      if (!id || !learner_id) return apiError(400, 'VALIDATION_ERROR', 'id and learner_id required', context.request);
      // 🔒 Learner ownership (mirrors apply-to-job).
      const user = getContextUser(context);
      if (!(await assertLearnerOwnership(supabase, user, learner_id))) {
        return apiError(403, 'FORBIDDEN', 'Only your own applications may be deleted', context.request);
      }
      const { error } = await supabase.from('applied_jobs').delete().eq('id', id).eq('learner_id', learner_id);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, message: 'Application deleted successfully' }, context.request);
    }

    case 'get-recent-applications': {
      const { learner_id } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      const { data, error } = await supabase.from('applied_jobs').select('*, opportunity:opportunities!fk_applied_jobs_opportunity(job_title, company_name, company_logo)').eq('learner_id', learner_id).gte('applied_at', thirtyDaysAgo.toISOString()).order('applied_at', { ascending: false });
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ applications: data || [] }, context.request);
    }

    case 'get-all-applicants': {
      const { status, opportunity_id, limit } = body;

      // CRITICAL FIX: Filter by organization for data isolation
      const user = getContextUser(context);
      const { ids: orgOpportunityIds, error: orgError } = await getOrgOpportunityIds(supabase, user, context);

      if (orgError) return orgError;
      if (!orgOpportunityIds || orgOpportunityIds.length === 0) {
        return apiSuccess({ applicants: [] }, context.request);
      }

      // Now filter applied_jobs by these opportunity IDs
      let query = supabase
        .from('applied_jobs')
        .select('*')
        .in('opportunity_id', orgOpportunityIds); // Filter by org's opportunities

      if (status) query = query.eq('application_status', status);
      if (opportunity_id) query = query.eq('opportunity_id', opportunity_id);
      if (limit) query = query.limit(limit);
      query = query.order('applied_at', { ascending: false });

      const { data: appliedJobs, error } = await query;
      if (error) return apiDbError(error, context.request);
      if (!appliedJobs || appliedJobs.length === 0) return apiSuccess({ applicants: [] }, context.request);

      const learnerIds = [...new Set(appliedJobs.map(j => j.learner_id))];
      const opportunityIds = [...new Set(appliedJobs.map(j => j.opportunity_id))];

      const [{ data: learnerRows, error: learnerError }, { data: opportunities }] = await Promise.all([
        supabase.from('zoho_recruiter_learners').select('id, user_id, name, email, contact_number, university, branch_field, course_name, college_school_name, district_name, currentCgpa, expectedGraduationDate, approval_status').in('id', learnerIds),
        supabase.from('opportunities').select('*').in('id', opportunityIds),
      ]);
      if (learnerError) return apiDbError(learnerError, context.request);
      const learners = await recruiterProfiles(context, supabase, learnerRows || []);
      if (learners instanceof Response) return learners;

      const learnerMap = new Map(learners.map(l => [l.id, { id: l.id, name: l.name || 'Unknown', email: l.email || '', phone: l.contact_number ? String(l.contact_number) : '', department: l.branch_field || l.course_name || '', university: l.university || '', college: l.college_school_name || l.university || '', district: l.district_name || '', course: l.course_name || '', cgpa: l.currentCgpa || '', year_of_passing: l.expectedGraduationDate ? l.expectedGraduationDate.split('-')[0] : '', verified: l.approval_status === 'approved' || false, employability_score: 0, skill: '' }]));
      const oppMap = (opportunities || []).reduce((acc, o) => { acc[o.id] = o; return acc; }, {});

      const result = (appliedJobs || []).map(job => ({ ...job, learner: learnerMap.get(job.learner_id) || null, opportunity: oppMap[job.opportunity_id] || null }));
      return apiSuccess({ applicants: result }, context.request);
    }

    case 'get-applicant-stats': {
      // CRITICAL FIX: Filter by organization for data isolation
      const user = getContextUser(context);
      const { ids: orgOpportunityIds, error: orgError } = await getOrgOpportunityIds(supabase, user, context);

      if (orgError) return orgError;
      if (!orgOpportunityIds || orgOpportunityIds.length === 0) {
        return apiSuccess({ stats: { total: 0, applied: 0, viewed: 0, under_review: 0, interview_scheduled: 0, interviewed: 0, offer_received: 0, accepted: 0, rejected: 0, withdrawn: 0 } }, context.request);
      }

      // Filter applied_jobs by organization's opportunities
      const { data, error } = await supabase
        .from('applied_jobs')
        .select('application_status')
        .in('opportunity_id', orgOpportunityIds);

      if (error) return apiDbError(error, context.request);
      const stats = (data || []).reduce((acc, app) => { acc.total++; if (Object.hasOwn(acc, app.application_status)) acc[app.application_status]++; return acc; }, { total: 0, applied: 0, viewed: 0, under_review: 0, interview_scheduled: 0, interviewed: 0, offer_received: 0, accepted: 0, rejected: 0, withdrawn: 0 });
      return apiSuccess({ stats }, context.request);
    }

    case 'get-companies-with-applications': {
      // 🔒 ORG SCOPING: company facets derived only from applications to the
      // caller's org-owned opportunities. Empty org ⇒ empty list.
      const user = getContextUser(context);
      const scope = await resolveOrgScopeInfo(supabase, user);
      if (!scope.oppIds || scope.oppIds.length === 0) {
        return apiSuccess({ companies: [] }, context.request);
      }
      const { data: appliedJobs, error } = await supabase.from('applied_jobs').select('opportunity_id').in('opportunity_id', scope.oppIds);
      if (error) return apiDbError(error, context.request);
      if (!appliedJobs || appliedJobs.length === 0) return apiSuccess({ companies: [] }, context.request);
      const opportunityIds = [...new Set(appliedJobs.map(j => j.opportunity_id))];
      const { data: opportunities } = await supabase.from('opportunities').select('company_name').in('id', opportunityIds);
      const companyNames = [...new Set((opportunities || []).map(o => o.company_name).filter(Boolean))];
      if (companyNames.length === 0) return apiSuccess({ companies: [] }, context.request);
      const { data: companies } = await supabase.from('companies').select('id, name').in('name', companyNames);
      return apiSuccess({ companies: companies || [] }, context.request);
    }

    case 'get-pipeline-data-for-application': {
      const { learner_id, opportunity_id } = body;
      if (!learner_id || !opportunity_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id and opportunity_id required', context.request);
      const self=user.roles?.includes('learner')===true;
      let organizationId:string|null=null;
      if(self){
        const own=await supabase.from('learners').select('id').eq('id',learner_id).eq('user_id',user.id).maybeSingle();
        if(own.error)return apiDbError(own.error,context.request);
        if(!own.data)return apiError(403,'FORBIDDEN','You may only view your own pipeline application',context.request);
      }else{
        organizationId=await getActiveOrgId(supabase,user);
        if(!organizationId||!(await verifyOrgPermission(supabase, user, organizationId, 'recruitment.candidates_view')).allowed)
          return apiError(403,'FORBIDDEN','Candidate viewing permission is required',context.request);
        const job=await supabase.from('opportunities').select('id').eq('id',opportunity_id).eq('organization_id',organizationId).maybeSingle();
        if(job.error)return apiDbError(job.error,context.request);
        if(!job.data)return apiError(403,'FORBIDDEN','Application does not belong to your organization',context.request);
      }
      let query=supabase.from('pipeline_candidates').select('id,learner_id,opportunity_id,organization_id,candidate_name,candidate_email,candidate_phone,stage,previous_stage,status,source,recruiter_rating,recruiter_notes,next_action,next_action_date,next_action_notes,rejection_reason,rejection_date,assigned_to,added_at,updated_at,added_by,stage_changed_at,stage_changed_by')
        .eq('learner_id',learner_id).eq('opportunity_id',opportunity_id);
      if(organizationId)query=query.eq('organization_id',organizationId);
      const { data, error } = await query.maybeSingle();
      if (error) return apiDbError(error, context.request);
      if(!data||self)return apiSuccess({pipelineCandidate:data},context.request);
      const canonical=await supabase.from('zoho_recruiter_learners').select('id,user_id,name,email,contact_number').eq('id',data.learner_id).maybeSingle();
      if(canonical.error)return apiDbError(canonical.error,context.request);
      if(!canonical.data)return apiSuccess({pipelineCandidate:null},context.request);
      const profiles=await recruiterProfiles(context,supabase,[canonical.data]);
      if(profiles instanceof Response)return profiles;
      const profile=profiles[0];
      return apiSuccess({pipelineCandidate:profile?{...data,candidate_name:profile.name,candidate_email:profile.email,candidate_phone:profile.contact_number}:null},context.request);
    }

    // ── Offer actions ──
    // 🔒 Object-level authz on both offer-status mutations: the caller must be a
    // member of the org owning the application's opportunity (recruiter flow) OR
    // the learner who owns the application (learner offer-inbox flow — same
    // assertLearnerOwnership rule as apply-to-job). Deny-by-default.
    case 'accept-offer': {
      const { id } = body;
      if (!id) return apiError(400, 'VALIDATION_ERROR', 'id required', context.request);
      const appRow = await getApplicationRow(supabase, id);
      if (!appRow) return apiError(404, 'NOT_FOUND', 'Application not found', context.request);
      const user = getContextUser(context);
      const scope = await resolveOrgScopeInfo(supabase, user);
      if (!(await canMutateApplication(supabase, user, scope, appRow))) {
        return apiError(403, 'FORBIDDEN', 'You do not have access to this application', context.request);
      }
      const { data, error } = await supabase.from('applied_jobs').update({ application_status: 'accepted', responded_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', appRow.id).select('*, opportunity:opportunities(id, job_title, company_name, applications_count)').single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, data }, context.request);
    }

    case 'reject-offer': {
      const { id, reason } = body;
      if (!id) return apiError(400, 'VALIDATION_ERROR', 'id required', context.request);
      const appRow = await getApplicationRow(supabase, id);
      if (!appRow) return apiError(404, 'NOT_FOUND', 'Application not found', context.request);
      const user = getContextUser(context);
      const scope = await resolveOrgScopeInfo(supabase, user);
      if (!(await canMutateApplication(supabase, user, scope, appRow))) {
        return apiError(403, 'FORBIDDEN', 'You do not have access to this application', context.request);
      }
      const updateData: any = { application_status: 'rejected', responded_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      if (reason) updateData.notes = reason;
      const { data, error } = await supabase.from('applied_jobs').update(updateData).eq('id', appRow.id).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, data }, context.request);
    }

    case 'check-openings-available': {
      const { opportunity_id } = body;
      if (!opportunity_id) return apiError(400, 'VALIDATION_ERROR', 'opportunity_id required', context.request);
      const { data, error } = await supabase.from('opportunities').select('applications_count, status, is_active').eq('id', opportunity_id).single();
      if (error) return apiDbError(error, context.request);
      const hasOpenings = (data?.applications_count || 0) > 0 && data?.is_active && data?.status !== 'filled';
      return apiSuccess({ success: true, hasOpenings }, context.request);
    }

    case 'get-opportunity-with-openings': {
      const { opportunity_id } = body;
      if (!opportunity_id) return apiError(400, 'VALIDATION_ERROR', 'opportunity_id required', context.request);
      const { data, error } = await supabase.from('opportunities').select('*, accepted_count:applied_jobs(count)').eq('id', opportunity_id).eq('applied_jobs.application_status', 'accepted').single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, data }, context.request);
    }

    // ── Interview actions ──
    // 🔒 ORG SCOPING (interviews have NO organization_id — ownership is derived):
    // visible = created_by the caller OR learner in the caller's org scope
    // (user-space learner ids of org-owned applications + own learner ids).
    // Merge approach: two scoped queries + dedupe (matches actions.ts style).
    case 'get-interviews': {
      const user = getContextUser(context);
      const orgId = await getActiveOrgId(supabase, user);
      let query = supabase.from('interviews').select('*');
      if (user.roles?.includes('learner')) query = query.eq('learner_id', user.id);
      else {
        if (!orgId) return apiError(403, 'FORBIDDEN', 'An active organization is required', context.request);
        const access = await verifyOrgPermission(supabase, user, orgId, 'recruitment.candidates_view');
        if (!access.allowed) return apiError(403, 'FORBIDDEN', 'You cannot view interviews', context.request);
        query = query.eq('organization_id', orgId);
      }
      const { data, error } = await query.order('date');
      if (error) return apiDbError(error, context.request);
      const views = user.roles?.includes('learner') ? data || [] : await recruiterInterviewProfiles(context, supabase, data || []);
      return views instanceof Response ? views : apiSuccess({ interviews: views }, context.request);
    }
    case 'get-interview-by-id': {
      const user = getContextUser(context);
      const gated = await loadGatedInterview(supabase, user, context, body.id);
      if (gated.error) return gated.error;
      const { data, error } = await supabase.from('interviews').select('*').eq('id', gated.id).single();
      if (error) return apiDbError(error, context.request);
      const views = user.roles?.includes('learner') ? [data] : await recruiterInterviewProfiles(context, supabase, [data]);
      return views instanceof Response ? views : apiSuccess({ interview: views[0] ?? null }, context.request);
    }
    case 'get-interviews-for-learner': {
      const { learner_id } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      // 🔒 The requested learner profile must belong to the caller: accept
      // either the learners.id or the learners.user_id (= users.id) alias —
      // interviews.learner_id stores the user-space id (FK to learners(user_id)).
      const user = getContextUser(context);
      let ownedLearner: boolean;
      if (learner_id === user.id) {
        ownedLearner = true;
      } else {
        const { data: own, error: ownerErr } = await supabase
          .from('learners')
          .select('id')
          .eq('id', learner_id)
          .eq('user_id', user.id)
          .limit(1)
          .maybeSingle();
        if (ownerErr) return apiDbError(ownerErr, context.request);
        ownedLearner = !!own;
      }
      if (!ownedLearner) return apiError(403, 'FORBIDDEN', 'You may only view interviews for your own learner profile', context.request);
      const { data, error } = await supabase.from('interviews').select('*').eq('learner_id', user.id).order('date', { ascending: false });
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ interviews: data }, context.request);
    }
    case 'get-upcoming-interviews': {
      const user = getContextUser(context);
      const orgId = await getActiveOrgId(supabase, user);
      let query = supabase.from('interviews').select('*');
      if (user.roles?.includes('learner')) query = query.eq('learner_id', user.id);
      else {
        if (!orgId) return apiError(403, 'FORBIDDEN', 'An active organization is required', context.request);
        const access = await verifyOrgPermission(supabase, user, orgId, 'recruitment.candidates_view');
        if (!access.allowed) return apiError(403, 'FORBIDDEN', 'You cannot view interviews', context.request);
        query = query.eq('organization_id', orgId);
      }
      query = query.gt('date', new Date().toISOString()).not('status', 'in', '(completed,cancelled)');
      const { data, error } = await query.order('date');
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ interviews: data || [] }, context.request);
    }
    case 'get-pending-scorecards': {
      const user = getContextUser(context);
      const orgId = await getActiveOrgId(supabase, user);
      let query = supabase.from('interviews').select('*');
      if (user.roles?.includes('learner')) query = query.eq('learner_id', user.id);
      else {
        if (!orgId) return apiError(403, 'FORBIDDEN', 'An active organization is required', context.request);
        const access = await verifyOrgPermission(supabase, user, orgId, 'recruitment.candidates_view');
        if (!access.allowed) return apiError(403, 'FORBIDDEN', 'You cannot view interviews', context.request);
        query = query.eq('organization_id', orgId);
      }
      query = query.eq('status', 'completed').is('scorecard', null);
      const { data, error } = await query.order('date');
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ scorecards: data || [] }, context.request);
    }
    case 'create-interview': {
      const user = getContextUser(context);
      const { interview } = body;
      if (!interview) return apiError(400, 'VALIDATION_ERROR', 'interview data required', context.request);
      // 🔒 Field whitelist (no mass-assignment, OWASP API5): only the columns the
      // endpoint exposes may be set, including legacy alias fields which map to
      // canonical names when the canonical field is absent.
      const canonical: any = {};
      INTERVIEW_CREATE_FIELDS.forEach((field) => { if (interview[field] !== undefined) canonical[field] = interview[field]; });
      if (canonical.date === undefined && interview.scheduled_at !== undefined) canonical.date = interview.scheduled_at; // legacy alias
      if (canonical.duration === undefined && interview.duration_minutes !== undefined) canonical.duration = interview.duration_minutes; // legacy alias
      // required-field validation (fail fast, clear 400)
      const missing: string[] = [];
      if (!canonical.date) missing.push('date');
      if (!canonical.interviewer) missing.push('interviewer');
      if (!canonical.job_title) missing.push('job_title');
      if (missing.length > 0) {
        return apiError(400, 'VALIDATION_ERROR', `Missing required interview field(s): ${missing.join(', ')}`, context.request);
      }
      // 🔒 Authorship is forced server-side — never trusted from the client, and
      // any client-supplied created_by is stripped by the whitelist.
      const orgId = await getActiveOrgId(supabase, user);
      if (!orgId) return apiError(403, 'FORBIDDEN', 'An active organization is required', context.request);
      const permission = await verifyOrgPermission(supabase, user, orgId, 'recruitment.candidates_manage');
      if (!permission.allowed) return apiError(403, 'FORBIDDEN', 'You cannot schedule interviews', context.request);
      if (!canonical.candidate_name || !Number.isFinite(Date.parse(canonical.date)) || Date.parse(canonical.date) <= Date.now()) return apiError(400, 'VALIDATION_ERROR', 'Choose a candidate and a future interview time', context.request);
      if (canonical.duration != null && (!Number.isInteger(canonical.duration) || canonical.duration < 5 || canonical.duration > 480)) return apiError(400, 'VALIDATION_ERROR', 'Interview duration must be 5–480 minutes', context.request);
      canonical.organization_id = orgId;
      canonical.created_by = user.id;
      canonical.organization_id = await getActiveOrgId(supabase,user);
      // interviews.id is a text PRIMARY KEY with NO default (DB-verified), so the
      // row needs an explicit id. Accept the client's id only when it is a safe
      // literal (charset/length-controlled — never a foreign-key-style injection
      // surface since it is just a text PK); otherwise mint one server-side.
      const clientId = typeof interview.id === 'string' ? interview.id.trim() : '';
      canonical.id = /^[A-Za-z0-9_-]{1,64}$/.test(clientId)
        ? clientId
        : `int_${crypto.randomUUID().replace(/-/g, '')}`;
      const { data, error } = await supabase.from('interviews').insert([canonical]).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ interview: data }, context.request);
    }
    case 'update-interview': {
      const user = getContextUser(context);
      // 🔒 Gate BEFORE mutation: fetch the row, enforce org/creator access.
      const gated = await loadGatedInterview(supabase, user, context, body.id);
      if (gated.error) return gated.error;
      // 🔒 Field whitelist; reminders_sent is internal-only; created_by is
      // never re-authorable.
      const raw = body;
      const updates: any = {};
      INTERVIEW_UPDATE_FIELDS.forEach((field: string) => { if (raw[field] !== undefined && field !== 'id') updates[field] = raw[field]; });
      const { data, error } = await supabase.from('interviews').update(updates).eq('id', gated.id).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ interview: data }, context.request);
    }
    case 'delete-interview': {
      const user = getContextUser(context);
      const gated = await loadGatedInterview(supabase, user, context, body.id);
      if (gated.error) return gated.error;
      const { error } = await supabase.from('interviews').delete().eq('id', gated.id);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ deleted: true }, context.request);
    }
    case 'update-interview-status': {
      const { id, status: newStatus } = body;
      if (!id || !newStatus) return apiError(400, 'VALIDATION_ERROR', 'id and status required', context.request);
      const user = getContextUser(context);
      const gated = await loadGatedInterview(supabase, user, context, id);
      if (gated.error) return gated.error;
      const updates: any = { status: newStatus }; // whitelisted via INTERVIEW_UPDATE_FIELDS
      if (newStatus === 'completed') updates.completed_date = new Date().toISOString();
      const { data, error } = await supabase.from('interviews').update(updates).eq('id', gated.id).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ interview: data }, context.request);
    }
    case 'update-scorecard': {
      const { id, scorecard } = body;
      if (!id || !scorecard) return apiError(400, 'VALIDATION_ERROR', 'id and scorecard required', context.request);
      const user = getContextUser(context);
      const gated = await loadGatedInterview(supabase, user, context, id);
      if (gated.error) return gated.error;
      // only the whitelisted scorecard/completed fields are written
      const { data, error } = await supabase.from('interviews').update({ scorecard, status: 'completed', completed_date: new Date().toISOString() }).eq('id', gated.id).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ interview: data }, context.request);
    }
    case 'log-interview-reminder': {
      const { reminder } = body;
      if (!reminder) return apiError(400, 'VALIDATION_ERROR', 'reminder data required', context.request);
      const { data, error } = await supabase.from('interview_reminders').insert([reminder]).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ reminder: data }, context.request);
    }
    case 'get-reminder-history': {
      const { interview_id } = body;
      if (!interview_id) return apiError(400, 'VALIDATION_ERROR', 'interview_id required', context.request);
      const { data, error } = await supabase.from('interview_reminders').select('*').eq('interview_id', interview_id).order('sent_at', { ascending: false });
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ reminders: data }, context.request);
    }
    case 'send-interview-reminder': {
      const { id, reminders_sent, sent_to } = body;
      if (!id) return apiError(400, 'VALIDATION_ERROR', 'id required', context.request);
      const user = getContextUser(context);
      // 🔒 Gate BEFORE mutation (the reminders_sent counter and the reminder log
      // row must both be unreachable for interviews the caller cannot access).
      const gated = await loadGatedInterview(supabase, user, context, id);
      if (gated.error) return gated.error;
      // reminders_sent is internal-only: the counter increments server-side and
      // the client value is never trusted.
      const { error: updateError } = await supabase.from('interviews').update({ reminders_sent: (reminders_sent || 0) + 1 }).eq('id', gated.id);
      if (updateError) return apiDbError(updateError, context.request);
      const reminderData: any = { interview_id: gated.id, sent_to: sent_to || '', reminder_type: 'interview_reminder' };
      const { data, error: logError } = await supabase.from('interview_reminders').insert([reminderData]).select().single();
      if (logError) return apiDbError(logError, context.request);
      return apiSuccess({ reminder: data }, context.request);
    }

    // ── Saved Jobs actions ──
    case 'save-job': {
      const { learner_id, opportunity_id } = body;
      if (!learner_id || !opportunity_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id and opportunity_id required', context.request);
      const { data: existing } = await supabase.from('saved_jobs').select('id').eq('learner_id', learner_id).eq('opportunity_id', opportunity_id).maybeSingle();
      if (existing) return apiSuccess({ success: true, message: 'Job is already saved', data: existing, alreadySaved: true }, context.request);
      const { data, error } = await supabase.from('saved_jobs').insert([{ learner_id, opportunity_id }]).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, message: 'Job saved successfully!', data, alreadySaved: false }, context.request);
    }
    case 'unsave-job': {
      const { learner_id, opportunity_id } = body;
      if (!learner_id || !opportunity_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id and opportunity_id required', context.request);
      const { data, error } = await supabase.from('saved_jobs').delete().eq('learner_id', learner_id).eq('opportunity_id', opportunity_id).select();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, message: 'Job unsaved successfully!', data }, context.request);
    }
    case 'is-saved': {
      const { learner_id, opportunity_id } = body;
      if (!learner_id || !opportunity_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id and opportunity_id required', context.request);
      const { data } = await supabase.from('saved_jobs').select('id').eq('learner_id', learner_id).eq('opportunity_id', opportunity_id).maybeSingle();
      return apiSuccess({ isSaved: !!data }, context.request);
    }
    case 'get-saved-job-ids': {
      const { learner_id } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      const { data, error } = await supabase.from('saved_jobs').select('opportunity_id').eq('learner_id', learner_id);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ ids: (data || []).map(item => item.opportunity_id) }, context.request);
    }
    case 'get-saved-jobs-with-details': {
      const { learner_id, activeOnly, limit } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      let query = supabase.from('saved_jobs').select('*, opportunity:opportunities(id, title, job_title, company_name, company_logo, employment_type, location, mode, stipend_or_salary, salary_range_min, salary_range_max, experience_required, experience_level, skills_required, description, application_link, deadline, posted_date, is_active, department, created_at, learning_requirements, learning_requirements_version)').eq('learner_id', learner_id).order('saved_at', { ascending: false });
      if (limit) query = query.limit(limit);
      const { data, error } = await query;
      if (error) return apiDbError(error, context.request);
      let savedJobs = (data || []).map(item => ({ saved_job_id: item.id, saved_at: item.saved_at, ...item.opportunity }));
      if (activeOnly) savedJobs = savedJobs.filter(j => j.is_active);
      return apiSuccess({ savedJobs: await decorateLearningForActor(supabase,context.env as any,getContextUser(context),savedJobs) }, context.request);
    }
    case 'get-saved-jobs-with-applied-status': {
      const { learner_id } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      let query = supabase.from('saved_jobs').select('*, opportunity:opportunities(id, title, job_title, company_name, company_logo, employment_type, location, mode, stipend_or_salary, salary_range_min, salary_range_max, experience_required, experience_level, skills_required, description, application_link, deadline, posted_date, is_active, department, created_at, learning_requirements, learning_requirements_version)').eq('learner_id', learner_id).order('saved_at', { ascending: false });
      const { data } = await query;
      const savedJobs = (data || []).map(item => ({ saved_job_id: item.id, saved_at: item.saved_at, ...item.opportunity }));
      const { data: appliedJobs } = await supabase.from('applied_jobs').select('opportunity_id, application_status, applied_at').eq('learner_id', learner_id);
      const appliedMap = new Map((appliedJobs || []).map(app => [app.opportunity_id, app]));
      const result = savedJobs.map(job => ({ ...job, has_applied: appliedMap.has(job.id), application_status: appliedMap.get(job.id)?.application_status || null, applied_at: appliedMap.get(job.id)?.applied_at || null }));
      return apiSuccess({ savedJobs: await decorateLearningForActor(supabase,context.env as any,getContextUser(context),result) }, context.request);
    }
    case 'get-saved-jobs-count': {
      const { learner_id } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      const { count, error } = await supabase.from('saved_jobs').select('*', { count: 'exact', head: true }).eq('learner_id', learner_id);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ count: count || 0 }, context.request);
    }
    case 'remove-inactive-saved-jobs': {
      const { learner_id } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      const { data: savedData } = await supabase.from('saved_jobs').select('*, opportunity:opportunities(id, is_active)').eq('learner_id', learner_id);
      if (!savedData || savedData.length === 0) return apiSuccess({ success: true, message: 'No inactive saved jobs to remove', count: 0 }, context.request);
      const inactiveIds = savedData.filter(s => !s.opportunity?.is_active).map(s => s.opportunity_id);
      if (inactiveIds.length === 0) return apiSuccess({ success: true, message: 'No inactive saved jobs to remove', count: 0 }, context.request);
      const { error } = await supabase.from('saved_jobs').delete().eq('learner_id', learner_id).in('opportunity_id', inactiveIds);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, message: `Removed ${inactiveIds.length} inactive saved jobs`, count: inactiveIds.length }, context.request);
    }

    // ── Search History actions ──
    case 'add-search-term': {
      const { learner_id, search_term } = body;
      if (!learner_id || !search_term) return apiError(400, 'VALIDATION_ERROR', 'learner_id and search_term required', context.request);
      const trimmed = search_term.trim();
      const { data: existing } = await supabase.from('search_history').select('id, search_count').eq('learner_id', learner_id).eq('search_term', trimmed).maybeSingle();
      if (existing) {
        const { data, error } = await supabase.from('search_history').update({ search_count: existing.search_count + 1, last_searched_at: new Date().toISOString() }).eq('id', existing.id).select().single();
        if (error) return apiDbError(error, context.request);
        return apiSuccess({ success: true, message: 'Search term updated', data }, context.request);
      }
      const { count } = await supabase.from('search_history').select('*', { count: 'exact', head: true }).eq('learner_id', learner_id);
      if (count && count >= 5) {
        const { data: oldest } = await supabase.from('search_history').select('id').eq('learner_id', learner_id).order('last_searched_at', { ascending: true }).limit(1).maybeSingle();
        if (oldest) await supabase.from('search_history').delete().eq('id', oldest.id);
      }
      const { data, error } = await supabase.from('search_history').insert([{ learner_id, search_term: trimmed, search_count: 1, last_searched_at: new Date().toISOString() }]).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, message: 'Search term added', data }, context.request);
    }
    case 'get-search-history': {
      const { learner_id } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      const { data, error } = await supabase.from('search_history').select('*').eq('learner_id', learner_id).order('last_searched_at', { ascending: false }).limit(5);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ history: data || [] }, context.request);
    }
    case 'delete-search-term': {
      const { learner_id, id: searchId } = body;
      if (!learner_id || !searchId) return apiError(400, 'VALIDATION_ERROR', 'learner_id and id required', context.request);
      const { error } = await supabase.from('search_history').delete().eq('id', searchId).eq('learner_id', learner_id);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, message: 'Search term deleted' }, context.request);
    }
    case 'clear-search-history': {
      const { learner_id } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      const { error } = await supabase.from('search_history').delete().eq('learner_id', learner_id);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ success: true, message: 'Search history cleared' }, context.request);
    }
    case 'get-most-searched-terms': {
      const { learner_id, limit: qlimit } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      const { data, error } = await supabase.from('search_history').select('*').eq('learner_id', learner_id).order('search_count', { ascending: false }).limit(qlimit || 5);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ terms: data || [] }, context.request);
    }

    // ── Shortlist actions ──
    // Organization ownership is persisted independently of changing memberships.
    case 'get-shortlists': {
      const user = getContextUser(context);
      const orgId = await getActiveOrgId(supabase, user);
      const memberIds = orgId ? await getOrgMemberUserIds(supabase, orgId) : [];
      if (memberIds.length === 0) return apiSuccess({ shortlists: [] }, context.request);
      const { data, error } = await supabase
        .from('shortlists')
        .select('*, shortlist_candidates(count)')
        .eq('organization_id',orgId)
        .order('created_date', { ascending: false });
      if (error) return apiDbError(error, context.request);
      const formatted = (data || []).map(item => ({ ...item, candidate_count: item.shortlist_candidates?.[0]?.count || 0 }));
      return apiSuccess({ shortlists: formatted }, context.request);
    }
    case 'get-shortlist-by-id': {
      const user = getContextUser(context);
      const gated = await loadGatedShortlist(supabase, user, context, body.id);
      if (gated.error) return gated.error;
      const { data, error } = await supabase.from('shortlists').select('*').eq('id', gated.id).single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ shortlist: data }, context.request);
    }
    case 'create-shortlist': {
      const user = getContextUser(context);
      const { shortlist } = body;
      if (!shortlist) return apiError(400, 'VALIDATION_ERROR', 'shortlist data required', context.request);
      // 🔒 Field whitelist (no mass-assignment): name/description/status/shared
      // and tags. Sharing tokens are generated only by the dedicated server endpoint.
      if (!shortlist.name) {
        return apiError(400, 'VALIDATION_ERROR', 'shortlist name is required', context.request);
      }
      const canonical: any = {
        name: shortlist.name,
        description: shortlist.description,
        status: shortlist.status || 'active',
        shared: false,
        tags: Array.isArray(shortlist.tags) ? [...new Set(shortlist.tags.filter((x: unknown) => typeof x === 'string').map((x: string) => x.trim()).filter(Boolean))].slice(0, 30) : [],
      };
      if (shortlist.id !== undefined && shortlist.id !== null) {
        if (!SL_ID_RE.test(String(shortlist.id))) {
          return apiError(400, 'VALIDATION_ERROR', 'shortlist id must be alphanumeric (-, _ allowed, ≤64 chars)', context.request);
        }
        canonical.id = String(shortlist.id); // INSERT-only: an existing id cannot be overwritten
      }
      // 🔒 Authorship forced server-side; client created_by ignored
      canonical.created_by = user.id;
      canonical.organization_id = await getActiveOrgId(supabase,user);
      const { data, error } = await supabase.from('shortlists').insert([canonical]).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ shortlist: data }, context.request);
    }
    case 'update-shortlist': {
      const user = getContextUser(context);
      const gated = await loadGatedShortlist(supabase, user, context, body.id);
      if (gated.error) return gated.error;
      // 🔒 Field whitelist (no mass-assignment) restricted to actual shortlists
      // columns. Sharing-token changes use the dedicated authenticated endpoint.
      const updates: Record<string, unknown> = {};
      for (const field of ['name', 'description', 'status', 'watermark', 'include_pii', 'notify_on_access', 'tags']) {
        if (body[field] !== undefined) updates[field] = body[field];
      }
      const { data, error } = await supabase.from('shortlists').update(updates).eq('id', gated.id).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ shortlist: data }, context.request);
    }
    case 'delete-shortlist': {
      const user = getContextUser(context);
      const gated = await loadGatedShortlist(supabase, user, context, body.id);
      if (gated.error) return gated.error;
      const { error } = await supabase.from('shortlists').delete().eq('id', gated.id);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ deleted: true }, context.request);
    }
    case 'get-shortlist-candidates': {
      const { shortlist_id } = body;
      if (!shortlist_id) return apiError(400, 'VALIDATION_ERROR', 'shortlist_id required', context.request);
      // 🔒 Reachable ONLY through the ownership-gated parent shortlist.
      const user = getContextUser(context);
      const gated = await loadGatedShortlist(supabase, user, context, shortlist_id);
      if (gated.error) return gated.error;
      const { data, error } = await supabase.from('shortlist_candidates').select('id, added_at, notes, learner_id, shortlist_id').eq('shortlist_id', gated.id);
      if (error) return apiDbError(error, context.request);
      if (!data || data.length === 0) return apiSuccess({ candidates: [] }, context.request);
      // Contact fields (email/phone) remain in-org-only visibility (documented
      // owner-consent design) — this endpoint is now only reachable through the
      // ownership-scoped parent shortlist above.
      const learnerIds = data.map(d => d.learner_id);
      // profile (jsonb) may be absent on drifted/local DBs — select the flat
      // authoritative columns too and compose the object server-side so the
      // FE contract holds regardless of schema drift state.
      const { data: learnerRows, error: learnersErr } = await supabase.from('zoho_recruiter_learners').select('id, user_id, name, email, contact_number, branch_field, college_school_name, university, currentCgpa, expectedGraduationDate, approval_status').in('id', learnerIds);
      if (learnersErr) return apiDbError(learnersErr, context.request);
      const learners = await recruiterProfiles(context, supabase, learnerRows || []);
      if (learners instanceof Response) return learners;
      const candidates = data.map(item => {
        const learner = (learners || []).find(l => l.id === item.learner_id);
        if (!learner) return null;
        return {
          id: learner.id, name: learner.name, email: learner.email, phone: learner.contact_number,
          university: learner.university, department: learner.branch_field, cgpa: learner.currentCgpa,
          year_of_passing: learner.expectedGraduationDate?.slice(0, 4), verified: learner.approval_status === 'approved',
          added_at: item.added_at, notes: item.notes, junction_id: item.id
        };
      }).filter(Boolean);
      return apiSuccess({ candidates }, context.request);
    }
    case 'add-application-to-shortlist':
    case 'add-candidate-to-shortlist': {
      const { shortlist_id, learner_id, notes } = body;
      if (!shortlist_id || !learner_id) return apiError(400, 'VALIDATION_ERROR', 'shortlist_id and learner_id required', context.request);
      const user = getContextUser(context);
      const orgId = await getActiveOrgId(supabase, user);
      if (!orgId) return apiError(403, 'FORBIDDEN', 'No active organization', context.request);
      const access = await verifyOrgPermission(supabase, user, orgId, 'recruitment.candidates_manage');
      if (!access.allowed) return apiError(403, 'FORBIDDEN', 'You do not have permission to manage candidates', context.request);
      // 🔒 Verify parent shortlist ownership BEFORE touching the junction rows,
      // and force added_by to the server-side user id (client value ignored).
      const gated = await loadGatedShortlist(supabase, user, context, shortlist_id);
      if (gated.error) return gated.error;
      if (action === 'add-application-to-shortlist') {
        if (!body.application_id) return apiError(400, 'VALIDATION_ERROR', 'Application ID is required', context.request);
        const { data, error } = await supabase.rpc('recruitment_shortlist_application', {
          p_org: orgId, p_actor: user.id, p_application: body.application_id,
          p_shortlist: gated.id, p_learner: learner_id, p_notes: notes ?? null,
        });
        if (error) return apiDbError(error, context.request);
        if (!data) return apiError(503, 'DECISION_UNAVAILABLE', 'Shortlist decision was not confirmed', context.request);
        if (data.code) return apiError(data.code === 'FORBIDDEN' ? 403 : data.code === 'NOT_FOUND' ? 404 : 409, data.code, data.message, context.request);
        return apiSuccess(data, context.request);
      }
      const { data, error } = await supabase.from('shortlist_candidates').insert([{ shortlist_id: gated.id, learner_id, added_by: user.id, notes }]).select().single();
      if (error) {
        if (error.code === '23505') return apiSuccess({ data: null, error: { ...error, message: 'Candidate is already in this shortlist' } }, context.request);
        return apiDbError(error, context.request);
      }
      return apiSuccess({ data }, context.request);
    }
    case 'remove-candidate-from-shortlist': {
      const { shortlist_id, learner_id } = body;
      if (!shortlist_id || !learner_id) return apiError(400, 'VALIDATION_ERROR', 'shortlist_id and learner_id required', context.request);
      const user = getContextUser(context);
      // 🔒 Junction rows are scoped by shortlist_id — verify the parent first.
      const gated = await loadGatedShortlist(supabase, user, context, shortlist_id);
      if (gated.error) return gated.error;
      const { error } = await supabase.from('shortlist_candidates').delete().eq('shortlist_id', gated.id).eq('learner_id', learner_id);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ deleted: true }, context.request);
    }
    case 'is-learner-in-shortlist': {
      const { shortlist_id, learner_id } = body;
      if (!shortlist_id || !learner_id) return apiError(400, 'VALIDATION_ERROR', 'shortlist_id and learner_id required', context.request);
      // 🔒 Gate: the shortlist owner's org (recruiter side, via
      // loadGatedShortlist) OR the learner themself (learner side).
      const user = getContextUser(context);
      if (String(shortlist_id) !== String(shortlist_id).trim() || !SL_ID_RE.test(String(shortlist_id))) {
        return apiError(400, 'VALIDATION_ERROR', 'shortlist_id required', context.request);
      }
      const isSelf = learner_id === user.id
        || !!(await supabase.from('learners').select('id').eq('id', learner_id).eq('user_id', user.id).limit(1).maybeSingle()).data;
      if (!isSelf) {
        const gated = await loadGatedShortlist(supabase, user, context, shortlist_id);
        if (gated.error) return gated.error;
      } else {
        // Learner side: confirm the shortlist exists, then answer membership
        // (existence check avoids leaking presence across a deleted shortlist).
        const { data: exists, error } = await supabase.from('shortlists').select('id').eq('id', String(shortlist_id)).limit(1).maybeSingle();
        if (error) return apiDbError(error, context.request);
        if (!exists) return apiError(404, 'NOT_FOUND', 'Shortlist not found', context.request);
      }
      const { data, error } = await supabase.from('shortlist_candidates').select('id').eq('shortlist_id', String(shortlist_id)).eq('learner_id', learner_id).maybeSingle();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ inShortlist: !!data }, context.request);
    }
    case 'get-shortlists-for-learner': {
      const { learner_id } = body;
      if (!learner_id) return apiError(400, 'VALIDATION_ERROR', 'learner_id required', context.request);
      // 🔒 Only the learner themself may list the shortlists they appear in.
      const user = getContextUser(context);
      let owned = learner_id === user.id;
      if (!owned) {
        const { data: own } = await supabase.from('learners').select('id').eq('id', learner_id).eq('user_id', user.id).limit(1).maybeSingle();
        owned = !!own;
      }
      if (!owned) return apiError(403, 'FORBIDDEN', 'You may only view your own shortlists', context.request);
      const { data, error } = await supabase.from('shortlist_candidates').select('*, shortlists(id, name, description, created_date, status)').eq('learner_id', learner_id);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ shortlists: (data || []).map(item => item.shortlists) }, context.request);
    }
    case 'update-candidate-notes': {
      const { shortlist_id, learner_id, notes } = body;
      if (!shortlist_id || !learner_id) return apiError(400, 'VALIDATION_ERROR', 'shortlist_id and learner_id required', context.request);
      const user = getContextUser(context);
      // 🔒 Verify via the parent shortlist first (rows are scoped by shortlist_id).
      const gated = await loadGatedShortlist(supabase, user, context, shortlist_id);
      if (gated.error) return gated.error;
      const { data, error } = await supabase.from('shortlist_candidates').update({ notes }).eq('shortlist_id', gated.id).eq('learner_id', learner_id).select().single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ data }, context.request);
    }
    case 'log-export-activity': {
      const { export_data } = body;
      if (!export_data) return apiError(400, 'VALIDATION_ERROR', 'export_data required', context.request);
      const gated=await loadGatedShortlist(supabase,user,context,export_data.shortlist_id);
      if(gated.error)return gated.error;
      if(typeof export_data.export_format!=='string'||!export_data.export_format.trim()||typeof export_data.export_type!=='string'||!export_data.export_type.trim()
        ||(export_data.include_pii!==undefined&&typeof export_data.include_pii!=='boolean'))return apiError(400,'VALIDATION_ERROR','Export format, type and PII declaration are invalid',context.request);
      const { data, error } = await supabase.from('export_activities').insert([{shortlist_id:gated.id,export_format:export_data.export_format,
        export_type:export_data.export_type,...(export_data.include_pii===undefined?{}:{include_pii:export_data.include_pii}),exported_by:user.id}]).select('id,shortlist_id,export_format,export_type,exported_at,exported_by,include_pii').single();
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ data }, context.request);
    }
    case 'get-export-history': {
      const { shortlist_id } = body;
      if (!shortlist_id) return apiError(400, 'VALIDATION_ERROR', 'shortlist_id required', context.request);
      const gated=await loadGatedShortlist(supabase,user,context,shortlist_id);
      if(gated.error)return gated.error;
      const { data, error } = await supabase.from('export_activities').select('id,shortlist_id,export_format,export_type,exported_at,exported_by,include_pii').eq('shortlist_id', gated.id).order('exported_at', { ascending: false });
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ exports: data }, context.request);
    }

    // ── Pipeline helper actions (from usePipelineData) ──
    case 'get-opportunities-by-ids': {
      const { ids } = body;
      if (!ids || !Array.isArray(ids)) return apiError(400, 'VALIDATION_ERROR', 'ids array required', context.request);
      const { data, error } = await supabase.from('opportunities').select('id, skills_required').in('id', ids);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ opportunities: data || [] }, context.request);
    }
    case 'get-skills-by-learner-ids': {
      const { learner_ids } = body;
      if (!learner_ids || !Array.isArray(learner_ids)) return apiError(400, 'VALIDATION_ERROR', 'learner_ids array required', context.request);
      const { data, error } = await supabase.from('skills').select('learner_id, name, enabled').in('learner_id', learner_ids).eq('enabled', true);
      if (error) return apiDbError(error, context.request);
      return apiSuccess({ skills: data || [] }, context.request);
    }

    default:
      return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request);
  }
});
