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
const SCOPED_ROLES: readonly string[] = [...ADMIN_TIER, 'college_educator', 'school_educator'];
const TENANT_KEYS = ['college_id', 'collegeId', 'school_id', 'schoolId', 'org_id', 'orgId', 'organization_id', 'organizationId',
  'university_id', 'universityId', 'university_college_id'];
const unavailable = (request: Request) => apiError(503, 'SERVICE_UNAVAILABLE', 'Unable to verify organization access. Please retry.', request);

/** Token org, orgs the caller administers, belongs to or teaches at, plus a university's affiliated colleges. */
async function ownInstitutions(db: SupabaseClient, user: { sub: string; org_id?: string; roles?: readonly string[] }): Promise<Set<string> | null> {
  const [owned, member, lecturer, teacher] = await Promise.all([
    db.from('organizations').select('id').eq('admin_id', user.sub),
    db.from('organization_members').select('organization_id').eq('user_id', user.sub).eq('status', 'active'),
    db.from('college_lecturers').select('collegeId').eq('user_id', user.sub),
    db.from('school_educators').select('school_id').eq('user_id', user.sub),
  ]);
  if (owned.error || member.error || lecturer.error || teacher.error) return null;
  const own = new Set<string>([user.org_id, ...(owned.data ?? []).map(row => row.id), ...(member.data ?? []).map(row => row.organization_id),
    ...(lecturer.data ?? []).map(row => row.collegeId), ...(teacher.data ?? []).map(row => row.school_id)].filter((id): id is string => !!id));
  if (user.roles?.includes('university_admin')) {
    const colleges = await db.from('university_colleges').select('id, college_id').in('university_id', [...own]);
    if (colleges.error) return null;
    for (const row of colleges.data ?? []) { own.add(row.id); if (row.college_id) own.add(row.college_id); }
  }
  return own;
}

const PRIMARY_KEY: Record<string, string> = { college_assignments: 'assignment_id', college_learner_assignments: 'learner_assignment_id' };
/** Institution ids of the record; [] when it does not exist, null when its institution cannot be determined. */
async function recordTenants(db: SupabaseClient, table: string, column: string, value: string, depth = 0): Promise<string[] | null> {
  const def = RECORD_TENANT[table];
  if (!def || depth > 4) return null;
  const columns = [...(def.cols ?? []), ...(def.via ?? []).map(([link]) => link)];
  const { data, error } = await db.from(table).select(columns.join(',')).eq(column, value).limit(1);
  if (error) throw new AdminGateError('Unable to verify record scope');
  const row = (data as Record<string, any>[] | null)?.[0];
  if (!row) return [];
  const tenants = (def.cols ?? []).map(col => row[col]).filter(Boolean);
  if (tenants.length) return tenants;
  for (const [link, parent] of def.via ?? []) {
    if (!row[link]) continue;
    const found = await recordTenants(db, parent, PRIMARY_KEY[parent] ?? 'id', row[link], depth + 1);
    if (found?.length) return found;
  }
  return null;
}

/** Institution admins and educators may only name, or change records of, their own institution. */
export async function requireOwnInstitution(
  env: PagesEnv, request: Request, user: { sub: string; org_id?: string; roles?: readonly string[] },
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!STAFF_API.test(url.pathname)) return null;
  const roles = user.roles ?? [];
  if (!roles.some(role => SCOPED_ROLES.includes(role)) || roles.some(role => (ROLE_CATEGORIES.system as readonly string[]).includes(role))) return null;
  const params = await requestParams(request);
  const sources = [params, params.data && typeof params.data === 'object' && !Array.isArray(params.data) ? params.data : {}];
  const named = [...new Set(sources.flatMap(source => TENANT_KEYS.map(key => source[key])).filter(
    (value): value is string => typeof value === 'string' && value.length > 0 && value !== user.org_id))];
  const module = url.pathname.split('/').filter(Boolean).slice(1, 3).join('/');
  // The college-admin catch-all serves any unmatched sub-path.
  const writes = RECORD_WRITES.filter(([mod, action, param]) => (mod === module || (mod === 'college-admin' && module.startsWith('college-admin'))) && action === params.action && typeof params[param] === 'string' && params[param]);
  if (!named.length && !writes.length) return null;
  const db = getServiceClient(env);
  const own = await ownInstitutions(db, user);
  if (!own) return unavailable(request);
  const denied = apiError(403, 'FORBIDDEN', 'This organization is outside your access', request);
  if (!named.every(id => own.has(id))) return denied;
  try {
    for (const [, , param, table, column] of writes) {
      const tenants = await recordTenants(db, table, column, params[param]);
      if (tenants === null || (tenants.length && !tenants.some(id => own.has(id)))) return denied;
    }
  } catch (error) {
    if (error instanceof AdminGateError) return unavailable(request);
    throw error;
  }
  return null;
}

// Where a record's institution lives: own tenant columns, else parent links followed in order.
const RECORD_TENANT: Record<string, { cols?: readonly string[]; via?: readonly (readonly [string, string])[] }> = {
  assessments: { cols: ['college_id', 'school_id'] },
  exam_timetable: { cols: ['school_id'], via: [['assessment_id', 'assessments']] },
  college_assignments: { cols: ['college_id'] },
  college_learner_assignments: { via: [['assignment_id', 'college_assignments']] },
  college_attendance_sessions: { cols: ['college_id'] }, college_attendance_records: { cols: ['college_id'] },
  college_timetables: { cols: ['college_id'] }, college_time_periods: { cols: ['college_id'] },
  college_timetable_slots: { via: [['timetable_id', 'college_timetables']] },
  class_swap_requests: { via: [['requester_slot_id', 'college_timetable_slots']] },
  college_circulars: { cols: ['college_id'] },
  exam_windows: { cols: ['college_id', 'school_id'] }, exam_rooms: { cols: ['college_id', 'school_id'] },
  exam_registrations: { via: [['exam_window_id', 'exam_windows']] },
  exam_seating_arrangements: { via: [['exam_room_id', 'exam_rooms']] },
  invigilator_assignments: { via: [['exam_room_id', 'exam_rooms'], ['exam_timetable_id', 'exam_timetable']] },
  departments: { cols: ['college_id', 'school_id'] },
  department_budgets: { via: [['department_id', 'departments']] },
  fee_structures: { cols: ['college_id'] }, learner_ledgers: { cols: ['college_id'] },
  fee_payments: { via: [['ledger_id', 'learner_ledgers']] },
  library_books: { cols: ['college_id'] }, library_books_college: { cols: ['college_id'] },
  library_book_issues_college: { cols: ['college_id'] }, library_categories_college: { cols: ['college_id'] },
  library_books_school: { cols: ['school_id'] }, library_book_issues_school: { cols: ['school_id'] },
  library_categories_school: { cols: ['school_id'] }, library_settings_school: { cols: ['school_id'] },
  mark_entries: { via: [['assessment_id', 'assessments']] },
  college_mentor_periods: { cols: ['college_id'] },
  college_mentor_learner_allocations: { via: [['period_id', 'college_mentor_periods']] },
  college_mentor_notes: { via: [['allocation_id', 'college_mentor_learner_allocations']] },
  programs: { via: [['department_id', 'departments']] },
  program_sections: { via: [['department_id', 'departments'], ['program_id', 'programs']] },
  transcripts: { via: [['program_id', 'programs'], ['department_id', 'departments']] },
  curriculum_courses: { cols: ['college_id'] },
  college_faculty_leave_balances: { cols: ['college_id'] }, college_faculty_leaves: { cols: ['college_id'] },
  college_faculty_substitutions: { cols: ['college_id'] }, college_lecturers: { cols: ['collegeId'] },
  organizations: { cols: ['id'] },
  learners: { cols: ['college_id', 'school_id', 'universityId', 'university_college_id'] },
  school_educator_class_assignments: { via: [['class_id', 'school_classes']] }, school_classes: { cols: ['school_id'] },
};
// "<module> <action> <request param> <table> <column>" for every record-ID write in the institution handlers.
const RECORD_WRITES = [
  'college-admin/assessments update-assessment id assessments id',
  'college-admin/assessments submit-to-exam-cell id assessments id',
  'college-admin/assessments approve-assessment id assessments id',
  'college-admin/assessments assign-invigilator slot_id exam_timetable id',
  'college-admin/assessments publish-timetable assessment_id assessments id',
  'college-admin/assignments delete-assignment assignment_id college_assignments assignment_id',
  'college-admin/assignments update-assignment assignment_id college_assignments assignment_id',
  'college-admin/attendance delete-educator-session sessionId college_attendance_sessions id',
  'college-admin/attendance submit-attendance sessionId college_attendance_records session_id',
  'college-admin/attendance submit-attendance sessionId college_attendance_sessions id',
  'college-admin/classes add-learner-to-class learner_id learners id',
  'college-admin/classes remove-learner-from-class learner_id learners id',
  'college-admin/classes update-timetable timetable_id college_timetables id',
  'college-admin/classes delete-timetable timetable_id college_timetable_slots timetable_id',
  'college-admin/classes delete-timetable timetable_id college_timetables id',
  'college-admin/classes submit-assignment learnerAssignmentId college_learner_assignments learner_assignment_id',
  'college-admin/classes grade-college-assignment learnerAssignmentId college_learner_assignments learner_assignment_id',
  'college-admin/classes update-learner-assignment-status learnerAssignmentId college_learner_assignments learner_assignment_id',
  'college-admin/classes publish-timetable timetableId college_timetables id',
  'college-admin/classes remove-learner-assignment learner_assignment_id college_learner_assignments learner_assignment_id',
  'college-admin/classes save-time-periods timetable_id college_time_periods timetable_id',
  'college-admin/classes delete-educator-class-assignment id school_educator_class_assignments id',
  'college-admin/class-swaps respond-to-swap request_id class_swap_requests id',
  'college-admin/class-swaps cancel-swap-request request_id class_swap_requests id',
  'college-admin/class-swaps admin-approve-swap request_id class_swap_requests id',
  'college-admin/college-circulars update-circular id college_circulars id',
  'college-admin/college-circulars delete-circular id college_circulars id',
  'college-admin/college-circulars toggle-circular-status id college_circulars id',
  'college-admin/exams update-exam-window id exam_windows id',
  'college-admin/exams publish-exam-window id exam_windows id',
  'college-admin/exams issue-hall-ticket registration_id exam_registrations id',
  'college-admin/exams update-registration registration_id exam_registrations id',
  'college-admin/exams update-exam-room id exam_rooms id',
  'college-admin/exams mark-exam-attendance seating_id exam_seating_arrangements id',
  'college-admin/exams mark-invigilator-attendance assignment_id invigilator_assignments id',
  'college-admin/finance submit-budget budget_id department_budgets id',
  'college-admin/finance approve-budget budget_id department_budgets id',
  'college-admin/finance record-expenditure budget_id department_budgets id',
  'college-admin/finance update-fee-structure id fee_structures id',
  'college-admin/finance delete-fee-structure id fee_structures id',
  'college-admin/finance toggle-fee-structure-active id fee_structures id',
  'college-admin/finance record-fee-payment ledger_id learner_ledgers id',
  'college-admin/finance verify-fee-payment payment_id fee_payments id',
  'college-admin/library update-book id library_books id',
  'college-admin/library delete-book id library_books id',
  'college-admin/library update-book-college id library_books_college id',
  'college-admin/library return-book-v2 issueId library_book_issues_college id',
  'college-admin/library update-category id library_categories_college id',
  'college-admin/marks submit-marks assessment_id mark_entries assessment_id',
  'college-admin/marks lock-marks assessment_id mark_entries assessment_id',
  'college-admin/marks moderate-marks entry_id mark_entries id',
  'college-admin/marks publish-results assessment_id assessments id',
  'college-admin/mentors update-allocation id college_mentor_learner_allocations id',
  'college-admin/mentors update-period id college_mentor_periods id',
  'college-admin/mentors update-note-response note_id college_mentor_notes id',
  'college-admin/mentors update-note-feedback note_id college_mentor_notes id',
  'college-admin/mentors resolve-note note_id college_mentor_notes id',
  'college-admin/mentors escalate-note note_id college_mentor_notes id',
  'college-admin/school-finance update-fee-structure id fee_structures id',
  'college-admin/school-finance delete-fee-structure id fee_structures id',
  'college-admin/school-finance toggle-fee-structure id fee_structures id',
  'college-admin/school-finance update-learner-ledger id learner_ledgers id',
  'college-admin/school-finance create-fee-payment ledger_id learner_ledgers id',
  'college-admin/school-library update-book id library_books_school id',
  'college-admin/school-library delete-book id library_books_school id',
  'college-admin/school-library return-book issue_id library_book_issues_school id',
  'college-admin/school-library update-setting school_id library_settings_school school_id',
  'college-admin/school-library update-category id library_categories_school id',
  'college-admin/school-library delete-category id library_categories_school id',
  'college-admin/transcripts approve id transcripts id',
  'college-admin/transcripts publish id transcripts id',
  'college-admin/actions delete-invigilator slotId invigilator_assignments exam_timetable_id',
  'college-admin/actions delete-invigilator slotId exam_timetable id',
  'college-admin/actions save-program-section section_id program_sections id',
  'college-admin/actions delete-program program_id programs id',
  'college-admin/actions save-program program_id programs id',
  'college-admin/actions save-curriculum-course course_id curriculum_courses id',
  'college-admin/actions delete-mentor-period period_id college_mentor_learner_allocations period_id',
  'college-admin/actions delete-mentor-period period_id college_mentor_periods id',
  'college-admin/faculty update-faculty id college_lecturers id',
  'college-admin/faculty delete-faculty id college_lecturers id',
  'college-admin/faculty delete-faculty-record id college_lecturers id',
  'college-admin/faculty update-leave-balance id college_faculty_leave_balances id',
  'college-admin/faculty approve-leave id college_faculty_leaves id',
  'college-admin/faculty reject-leave id college_faculty_leaves id',
  'college-admin/faculty update-substitution id college_faculty_substitutions id',
  'college-admin/faculty complete-substitution id college_faculty_substitutions id',
  'college-admin/faculty update-faculty-status id college_lecturers id',
  'college-admin/faculty update-lecturer id college_lecturers id',
  'college-admin/faculty submit-budget budget_id department_budgets id',
  'college-admin/faculty approve-budget budget_id department_budgets id',
  'college-admin/faculty deactivate-user user_id college_lecturers user_id',
  'college-admin/faculty reset-password user_id college_lecturers user_id',
  'college-admin/faculty update-organization id organizations id',
  'college-admin delete-programs id programs id',
].map(rule => rule.split(' '));
