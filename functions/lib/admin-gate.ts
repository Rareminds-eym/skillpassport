/** Admin request feature gating by organization subscription policy. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { apiError } from './response';
import { ADMIN_FEATURE_POLICIES, ADMIN_TABLE_FEATURES } from './admin-gate-policies';
import { requireSubscriptionAccess } from '../shared/lib/subscription-access';
import type { PagesEnv } from './types';
import { ROLE_CATEGORIES } from './roleCategories';
import { getServiceClient } from './supabase';
import { isTeachingStaff } from './external-teaching-access';

export type AdminOrganizationType = 'college' | 'school' | 'university';
export class AdminGateError extends Error {}

async function checked<T>(query: PromiseLike<{ data: T | null; error: unknown }>): Promise<T | null> {
  const { data, error } = await query;
  if (error) throw new AdminGateError('Unable to verify organization feature access');
  return data;
}

async function checkedRows<T>(query: PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows = await checked(query);
  if (rows === null) throw new AdminGateError('Organization feature data is unavailable');
  return rows;
}

export async function resolveAdminOrganizationId(
  supabase: SupabaseClient, userId: string, type: AdminOrganizationType, verifiedOrgId?: string,
): Promise<string | null> {
  // org_id comes exclusively from the verified JWT, never the request body.
  if (verifiedOrgId) {
    const org = await checked<{ id: string; organization_type: string }>(supabase.from('organizations').select('id, organization_type').eq('id', verifiedOrgId).maybeSingle());
    if (!org || org.organization_type !== type) throw new AdminGateError('Unable to verify organization scope');
    return org.id;
  }
  const memberships = await checkedRows<{ organization_id: string }>(supabase.from('organization_members').select('organization_id')
    .eq('user_id', userId).eq('status', 'active'));
  const owned = await checkedRows<{ id: string }>(supabase.from('organizations').select('id').eq('admin_id', userId).eq('organization_type', type));
  const ids = [...new Set([...memberships.map(m => m.organization_id), ...owned.map(o => o.id)])];
  if (!ids.length) throw new AdminGateError('Unable to resolve organization');
  const orgs = await checkedRows<{ id: string }>(supabase.from('organizations').select('id').in('id', ids).eq('organization_type', type));
  if (orgs.length !== 1) throw new AdminGateError('An unambiguous organization scope is required');
  return orgs[0].id;
}

// Shared college-admin handlers are also used by school/university dashboards.
const ROLE_KEYS: Record<string, Record<string, string>> = {
  school: {
    admissions_data: 'admissions', enrolled_learners: 'admissions', learner_attendance: 'attendance_reports',
    faculty: 'teachers', departments: 'class_management', user_management: 'teachers',
    program_sections: 'class_management', programs: 'class_management', course_mapping: 'curriculum_builder',
    exam_management: 'exams_assessments', finance: 'fee_setup_payments', library: 'library_assets',
    reports_analytics: 'skills_reports', circulars: 'parent_communication',
  },
  university: {
    admissions_data: 'enrollment_profiles', enrolled_learners: 'enrollment_profiles',
    digital_portfolio: 'digital_portfolios', faculty: 'faculty_empanelment', departments: 'program_allocation',
    programs: 'program_allocation', program_sections: 'program_allocation', course_mapping: 'program_allocation',
    curriculum_builder: 'syllabus_approval', exam_management: 'examination_scheduling',
    finance: 'fee_structures', library: 'library_management', reports_analytics: 'district_college_reports',
    placement_status: 'placement_readiness', circulars: 'circulars_notices',
  },
};

const DEFAULT_FEATURES: Record<string, readonly string[]> = {
  assessments: ['exam_management'], exams: ['exam_management'], marks: ['exam_management'],
  finance: ['finance'], library: ['library'], reports: ['reports_analytics'], attendance: ['learner_attendance'],
  'course-analytics': ['basic_analytics'], 'college-circulars': ['circulars'], circulars: ['circulars'],
  events: ['events'], 'lesson-plans': ['lesson_plans'], admissions: ['admissions_data'],
  'digital-portfolio': ['digital_portfolio'], curriculum: ['curriculum_builder'], mentors: ['mentors'],
  'school-finance': ['fee_setup_payments'], 'school-library': ['library_assets'],
  'faculty-credentials': ['faculty', 'user_management'],
};

/** null is explicitly ungated; [] denies all; groups are AND, keys within a group are OR. */
export function resolveAdminFeaturePolicy(
  pathname: string, action: string | undefined, body: Record<string, any>, type: AdminOrganizationType,
): readonly (readonly string[])[] | null {
  const segments = pathname.replace(/\/$/, '').split('/').filter(Boolean);
  if (segments[0] !== 'api' || !['college-admin', 'school-admin', 'university-admin'].includes(segments[1])) return null;
  const group = segments[1];
  let module = segments[2] || '[[path]]';
  if (module === 'placement' || module === 'recruiter-pipeline') return [[type === 'university' ? 'placement_readiness' : 'placement_status']];
  if (group === 'university-admin' && !ADMIN_FEATURE_POLICIES[`${group}/${module}`]) module = 'actions';
  const translate = (keys: readonly string[]) => keys.map(key => ROLE_KEYS[type]?.[key] || key);

  if (action && ['query-table', 'count-table', 'insert-table', 'update-table', 'delete-table', 'upsert-table'].includes(action)) {
    const table = typeof body.table === 'string' ? body.table : '';
    const write = !['query-table', 'count-table'].includes(action);
    const permission = ADMIN_TABLE_FEATURES[table];
    if (!permission) return [[]];
    const groups: string[][] = [translate(permission[write ? 'write' : 'read'])];
    const select = body.select_columns;
    if (select != null && typeof select !== 'string') return [[]];
    // Embedded resources also need their own grant. Do not let an allowed
    // table become a tunnel to a restricted table through a PostgREST join.
    for (const match of (select || '').matchAll(/(?:[\w]+:)?([\w]+)(?:![\w]+)*\s*\(/g)) {
      const related = ADMIN_TABLE_FEATURES[match[1]];
      if (!related) return [[]];
      groups.push(translate(related.read));
    }
    return groups;
  }

  const policy = ADMIN_FEATURE_POLICIES[`${group}/${module}`] || ADMIN_FEATURE_POLICIES[`${group}/[[path]]`];
  if (action && policy && Object.prototype.hasOwnProperty.call(policy, action)) {
    const keys = policy[action];
    return keys === null ? null : [translate(keys)];
  }
  // GET handlers without action dispatch still expose protected data.
  if (!action && DEFAULT_FEATURES[module]) return [translate(DEFAULT_FEATURES[module])];
  return [[]];
}

export async function requireAdminRequestFeature(
  env: PagesEnv, request: Request,
  user: { sub: string; org_id?: string; roles?: readonly string[] },
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!/^\/api\/(college-admin|school-admin|university-admin)(\/|$)/.test(url.pathname)) return null;
  const types = ['college', 'school', 'university'] as const;
  const type = types.find(t => url.pathname.startsWith(`/api/${t}-admin`) && user.roles?.includes(`${t}_admin`))
    ?? types.find(t => user.roles?.includes(`${t}_admin`));
  // These legacy endpoints also serve learners/educators. Admin nav grants
  // apply to admin callers, without changing the other roles' entitlements.
  if (!type || !user.roles?.includes(`${type}_admin`)) return null;
  let body: Record<string, any> = {};
  try {
    if (['GET', 'HEAD'].includes(request.method)) {
      for (const [key, value] of url.searchParams) {
        try { body[key] = JSON.parse(value); } catch { body[key] = value; }
      }
    } else if (request.headers.get('content-type')?.includes('multipart/form-data')) {
      const data = await request.clone().formData();
      body = { action: data.get('action') };
    } else if (request.headers.get('content-type')?.includes('application/json')) {
      body = await request.clone().json();
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid body');
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid request body', request);
  }
  const policy = resolveAdminFeaturePolicy(url.pathname, body.action, body, type);
  if (policy === null) return null;
  if (!user.org_id) {
    return apiError(403, 'SUBSCRIPTION_REQUIRED', 'An applicable organization subscription is required.', request);
  }
  const access = await requireSubscriptionAccess({ env, request, actorId: user.sub,
    subject: { kind: 'organization', id: user.org_id }, mode: 'read' });
  if (access instanceof Response) {
    if (access.status === 503) {
      return apiError(503, 'SUBSCRIPTION_UNAVAILABLE', 'Unable to verify organization coverage. Please retry.', request);
    }
    return apiError(403, 'SUBSCRIPTION_REQUIRED', 'An applicable organization subscription is required.', request);
  }
  if (!access.current?.state?.planId) {
    return apiError(503, 'SUBSCRIPTION_UNAVAILABLE', 'Organization plan could not be verified. Please retry.', request);
  }
  return null;
}

const STAFF_API = /^\/api\/((college|school|university)-admin|placement|class-management|kpi-dashboard|admin-notifications)(\/|$)/;
const INSTITUTION_TYPES = ['college', 'school', 'university'];
const STAFF_ROLES: readonly string[] = ['college_admin', 'school_admin', 'university_admin', ...ROLE_CATEGORIES.educator, ...ROLE_CATEGORIES.system];
// The only staff-API modules learner and recruiter screens call. '*' modules authorize their own
// records; the listed classes actions are re-checked against the caller's own learner row below.
const NON_STAFF_MODULES: Record<string, '*' | readonly string[]> = {
  'college-admin/classes': ['get-classmates', 'get-learner-class-info', 'get-learner-type-info', 'is-college-learner'],
  'college-admin/clubs': '*', 'college-admin/competitions': '*', 'college-admin/digital-portfolio': '*',
  'college-admin/events': '*', 'college-admin/academic': '*', 'college-admin/recruiter-pipeline': '*',
};

async function requestParams(request: Request): Promise<Record<string, any>> {
  const url = new URL(request.url);
  if (['GET', 'HEAD'].includes(request.method)) return Object.fromEntries(url.searchParams);
  const body = await request.clone().json().catch(() => null);
  return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

/** Institution, placement and KPI APIs are for institution staff; others reach only the modules their screens use. */
export async function requireInstitutionStaff(
  env: PagesEnv, request: Request,
  user: { sub: string; org_id?: string; roles?: readonly string[]; user_metadata?: Record<string, unknown> | null },
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!STAFF_API.test(url.pathname)) return null;
  const roles = user.roles ?? [];
  if (roles.some(role => STAFF_ROLES.includes(role)) || isTeachingStaff(user as any)) return null;
  const db = getServiceClient(env);
  // Generic owner/admin roles count only inside a school, college or university organization.
  if (user.org_id && roles.some(role => role === 'owner' || role === 'admin')) {
    const { data, error } = await db.from('organizations').select('organization_type').eq('id', user.org_id).maybeSingle();
    if (error) return apiError(503, 'SERVICE_UNAVAILABLE', 'Unable to verify organization access. Please retry.', request);
    if (INSTITUTION_TYPES.includes(data?.organization_type)) return null;
  }
  const segments = url.pathname.split('/').filter(Boolean);
  const allowed = NON_STAFF_MODULES[`${segments[1]}/${segments[2] ?? ''}`];
  if (allowed === '*') return null;
  if (allowed) {
    const params = await requestParams(request);
    if (allowed.includes(params.action)) {
      const { data: own, error } = await db.from('learners').select('id, program_id').eq('user_id', user.sub);
      if (error) return apiError(503, 'SERVICE_UNAVAILABLE', 'Unable to verify learner access. Please retry.', request);
      const ownRows = own ?? [];
      const requested = [params.learnerId, params.current_learner_id, params.currentLearnerId].filter(Boolean);
      const classmatesProgram = params.program_id ?? params.programId;
      if (requested.every(id => ownRows.some(row => row.id === id))
        && (params.action !== 'get-classmates' || ownRows.some(row => row.program_id === classmatesProgram))) return null;
    }
  }
  return apiError(403, 'FORBIDDEN', 'Institution staff access required', request);
}

const ADMIN_TIER: readonly string[] = ['college_admin', 'school_admin', 'university_admin'];
const TENANT_KEYS = ['college_id', 'collegeId', 'school_id', 'schoolId', 'org_id', 'orgId', 'organization_id', 'organizationId',
  'university_id', 'universityId', 'university_college_id'];

/** Institution admins may only name their own institution (a university also its affiliated colleges). */
export async function requireOwnInstitution(
  env: PagesEnv, request: Request, user: { sub: string; org_id?: string; roles?: readonly string[] },
): Promise<Response | null> {
  if (!STAFF_API.test(new URL(request.url).pathname)) return null;
  const roles = user.roles ?? [];
  if (!roles.some(role => ADMIN_TIER.includes(role)) || roles.some(role => (ROLE_CATEGORIES.system as readonly string[]).includes(role))) return null;
  const params = await requestParams(request);
  const sources = [params, params.data && typeof params.data === 'object' && !Array.isArray(params.data) ? params.data : {}];
  const named = [...new Set(sources.flatMap(source => TENANT_KEYS.map(key => source[key])).filter(
    (value): value is string => typeof value === 'string' && value.length > 0 && value !== user.org_id))];
  if (!named.length) return null;
  // Own institutions: token org, orgs the caller administers or is an active member of, and their affiliated colleges.
  const db = getServiceClient(env);
  const [owned, member] = await Promise.all([
    db.from('organizations').select('id').eq('admin_id', user.sub),
    db.from('organization_members').select('organization_id').eq('user_id', user.sub).eq('status', 'active'),
  ]);
  if (owned.error || member.error) return apiError(503, 'SERVICE_UNAVAILABLE', 'Unable to verify organization access. Please retry.', request);
  const own = new Set<string>([user.org_id, ...(owned.data ?? []).map(row => row.id), ...(member.data ?? []).map(row => row.organization_id)]
    .filter((id): id is string => !!id));
  if (roles.includes('university_admin')) {
    const colleges = await db.from('university_colleges').select('id, college_id').in('university_id', [...own]);
    if (colleges.error) return apiError(503, 'SERVICE_UNAVAILABLE', 'Unable to verify organization access. Please retry.', request);
    for (const row of colleges.data ?? []) { own.add(row.id); if (row.college_id) own.add(row.college_id); }
  }
  return named.every(id => own.has(id)) ? null
    : apiError(403, 'FORBIDDEN', 'This organization is outside your access', request);
}
