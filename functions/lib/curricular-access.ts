import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthenticatedPagesContext } from './types';
import { ROLE_CATEGORIES } from './roleCategories';
import { authorizeSeatOrganization } from './seat-access';
import { readAllRows } from './read-all-rows';
import { ATTENDANCE_STATUSES, CLUB_CATEGORIES, COMPETITION_LEVELS, COMPETITION_STATUSES, REGISTRATION_STATUSES } from '../../shared/curricular';

export class CurricularAccessError extends Error {
  constructor(message: string, public status = 403) { super(message); }
  get code() { return this.status >= 500 ? 'INTERNAL_ERROR' : this.status === 400 ? 'VALIDATION_ERROR' : 'FORBIDDEN'; }
}
export interface CurricularScope { schoolId: string; type: 'admin' | 'educator'; id: string }
const ensure = (condition: unknown, message: string, status = 403): void => {
  if (!condition) throw new CurricularAccessError(message, status);
};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export function requireCurricularIdentity(context: AuthenticatedPagesContext) {
  const user = context.data.user;
  const allowed: readonly string[] = [...ROLE_CATEGORIES.admin, ...ROLE_CATEGORIES.educator];
  if (!user?.sub || !user.roles?.some(role => allowed.includes(role))) throw new CurricularAccessError('Verified academic identity is required');
  return user;
}

/** Identity and membership are independent requirements; a matching email grants nothing. */
export async function resolveCurricularScope(db: SupabaseClient, context: AuthenticatedPagesContext): Promise<CurricularScope> {
  const user = requireCurricularIdentity(context);
  const administratorRoles: readonly string[] = ROLE_CATEGORIES.admin;
  const administrator = user.roles.some(role => administratorRoles.includes(role));
  if (!user.org_id) throw new CurricularAccessError('Active school is required');
  const denied = await authorizeSeatOrganization(db, user.sub, user.org_id, context.request, administrator);
  if (denied) throw new CurricularAccessError('Unable to authorize school membership', denied.status);
  const org = await db.from('organizations').select('id').eq('id', user.org_id).eq('organization_type', 'school').maybeSingle<{ id: string }>();
  if (org.error) throw org.error;
  ensure(org.data, 'Active school organization is required');
  if (administrator) return { schoolId: user.org_id, type: 'admin', id: user.org_id };
  const profile = await db.from('school_educators').select('id').eq('user_id', user.sub)
    .eq('school_id', user.org_id).eq('account_status', 'active').maybeSingle<{ id: string }>();
  if (profile.error) throw profile.error;
  if (!profile.data) throw new CurricularAccessError('Active school educator profile is required');
  return { schoolId: user.org_id, type: 'educator', id: profile.data.id };
}

const clubActions: Record<string, readonly string[]> = {
  'get-clubs': [],
  'create-club': ['name', 'category', 'description', 'capacity', 'meeting_day', 'meeting_time', 'location', 'mentor_email', 'mentor_type', 'mentor_educator_id', 'mentor_school_id', 'school_id'],
  'enroll-learner': ['club_id', 'learner_email'], 'remove-learner': ['club_id', 'learner_email'],
  'get-club-members': ['club_id'], 'get-club-details': ['club_id'],
  'get-club-attendance': ['club_id', 'session_date'],
  'mark-attendance': ['club_id', 'session_date', 'session_topic', 'attendance_records'],
  'update-club': ['club_id', 'name', 'category', 'description', 'capacity', 'meeting_day', 'meeting_time', 'location', 'mentor_type', 'mentor_educator_id', 'mentor_school_id'],
  'delete-club': ['club_id'],
};
const competitionActions: Record<string, readonly string[]> = {
  'get-all': ['status'], 'create': ['name', 'level', 'date', 'description', 'category', 'status', 'participatingClubs', 'registration_deadline', 'venue', 'eligibility_criteria', 'rules', 'prizes'],
  'register': ['comp_id', 'learner_email', 'team_members', 'notes', 'team_name', 'special_requirements'], 'get-registrations': ['comp_id'],
  'add-result': ['comp_id', 'learner_email', 'rank', 'score', 'award', 'category', 'performance_notes'],
  'get-results': ['comp_id'], 'update-registration': ['registration_id', 'team_members', 'notes', 'team_name', 'special_requirements', 'status'],
  'delete-registration': ['registration_id'],
  'update': ['comp_id', 'name', 'level', 'date', 'description', 'category', 'status', 'participatingClubs'],
  'delete': ['comp_id'],
};

/** Guard the owning records and references before the service-client dispatcher. */
export async function authorizeCurricularAction(db: SupabaseClient, scope: CurricularScope,
  kind: 'club' | 'competition', action: string, params: Record<string, unknown>) {
  const actions = kind === 'club' ? clubActions : competitionActions;
  ensure(typeof action === 'string' && Object.hasOwn(actions, action), 'Unknown curricular action', 400);
  const allowed = actions[action];
  ensure(allowed && Object.keys(params).every(key => allowed.includes(key)), 'Unknown action or unsupported curricular fields', 400);
  for (const key of ['meeting_day', 'meeting_time', 'location']) if (params[key] === '') params[key] = null;
  if (params.school_id !== undefined) ensure(params.school_id === scope.schoolId, 'School cannot be selected by the request');
  const owned = async (table: 'clubs' | 'competitions', key: 'club_id' | 'comp_id', id: unknown) => {
    ensure(text(id), 'Missing curricular record identifier', 400);
    const found = await db.from(table).select(key).eq(key, id).eq('school_id', scope.schoolId).maybeSingle();
    if (found.error) throw found.error;
    ensure(found.data, 'Curricular record is outside the active school');
  };
  let compId = params.comp_id;
  if (kind === 'competition' && ['update-registration', 'delete-registration'].includes(action)) {
    ensure(text(params.registration_id), 'Missing registration identifier', 400);
    const found = await db.from('competition_registrations').select('comp_id').eq('registration_id', params.registration_id)
      .maybeSingle<{ comp_id: string }>();
    if (found.error) throw found.error;
    if (!found.data) throw new CurricularAccessError('Registration is unavailable');
    compId = found.data.comp_id;
  }
  if (kind === 'club' && action !== 'get-clubs' && action !== 'create-club') await owned('clubs', 'club_id', params.club_id);
  if (kind === 'competition' && action !== 'get-all' && action !== 'create') await owned('competitions', 'comp_id', compId);

  const learner = async (email: unknown) => {
    ensure(text(email), 'Learner email is required', 400);
    const found = await db.from('learners').select('id').eq('school_id', scope.schoolId).eq('email', email).eq('is_deleted', false).maybeSingle();
    if (found.error) throw found.error;
    ensure(found.data, 'Learner is outside the active school');
  };
  if (params.learner_email !== undefined || ['enroll-learner', 'remove-learner', 'register', 'add-result'].includes(action)) await learner(params.learner_email);
  if (params.participatingClubs !== undefined) {
    const ids = params.participatingClubs;
    if (!Array.isArray(ids) || !ids.every(text)) throw new CurricularAccessError('Invalid participating clubs', 400);
    const unique = [...new Set(ids)];
    if (unique.length) {
      const rows = await readAllRows<{ club_id: string }>(db.from('clubs').select('club_id').eq('school_id', scope.schoolId).in('club_id', unique).order('club_id'));
      ensure(rows.length === unique.length, 'Participating club is outside the active school');
    }
  }
  if (action === 'mark-attendance') {
    ensure(text(params.session_date) && text(params.session_topic), 'Session date and topic are required', 400);
    if (!Array.isArray(params.attendance_records)) throw new CurricularAccessError('Attendance records are required', 400);
    const emails = new Set<string>();
    for (const entry of params.attendance_records) {
      if (!record(entry) || !text(entry.learner_email) || !text(entry.status)
        || !ATTENDANCE_STATUSES.some(status => status === entry.status)
        || !Object.keys(entry).every(key => ['learner_email', 'status'].includes(key)) || emails.has(entry.learner_email)) {
        throw new CurricularAccessError('Invalid or duplicate attendance record', 400);
      }
      emails.add(entry.learner_email);
      await learner(entry.learner_email);
      const member = await db.from('club_memberships').select('membership_id').eq('club_id', params.club_id)
        .eq('learner_email', entry.learner_email).eq('status', 'active').maybeSingle();
      if (member.error) throw member.error;
      ensure(member.data, 'Attendance learner is not an active club member');
    }
  }
  if (params.capacity !== undefined) ensure(typeof params.capacity === 'number' && Number.isSafeInteger(params.capacity) && params.capacity > 0, 'Capacity must be a positive integer', 400);
  if (kind === 'club' && params.category !== undefined) ensure(CLUB_CATEGORIES.some(category => category === params.category), 'Invalid club category', 400);
  if (kind === 'competition' && params.status !== undefined) {
    const statuses: readonly string[] = action === 'update-registration' ? REGISTRATION_STATUSES : COMPETITION_STATUSES;
    ensure(statuses.some(status => status === params.status), 'Invalid curricular status', 400);
  }
  if (kind === 'competition' && params.level !== undefined) ensure(COMPETITION_LEVELS.some(level => level === params.level), 'Invalid competition level', 400);
  if (action === 'get-club-attendance') ensure(text(params.session_date), 'Session date is required', 400);
  if (action === 'create-club') {
    ensure(text(params.name) && text(params.category) && text(params.description) && params.capacity !== undefined, 'Club name, category, description and capacity are required', 400);
  }
  if (kind === 'club' && ['create-club', 'update-club'].includes(action)) {
    if (params.mentor_type != null) ensure(params.mentor_type === 'educator' || params.mentor_type === 'school', 'Invalid mentor type', 400);
    if (params.mentor_school_id != null) ensure(params.mentor_school_id === scope.schoolId, 'Mentor school is outside the active school');
    if (params.mentor_educator_id != null || params.mentor_email) {
      let query = db.from('school_educators').select('id').eq('school_id', scope.schoolId).eq('account_status', 'active');
      if (params.mentor_educator_id != null) query = query.eq('id', params.mentor_educator_id);
      if (params.mentor_email) query = query.eq('email', params.mentor_email);
      const mentor = await query.maybeSingle();
      if (mentor.error) throw mentor.error;
      ensure(mentor.data, 'Mentor is outside the active school');
    }
  }
  for (const key of ['name', 'category', 'level', 'date', 'status', 'meeting_day', 'meeting_time', 'location', 'description', 'notes', 'award', 'performance_notes', 'registration_deadline', 'venue', 'eligibility_criteria', 'rules', 'team_name', 'special_requirements']) {
    if (params[key] !== undefined && params[key] !== null) ensure(typeof params[key] === 'string', `Invalid ${key}`, 400);
  }
  if (action === 'update-club') for (const key of ['name', 'category', 'description']) {
    if (params[key] !== undefined) ensure(text(params[key]), `Invalid ${key}`, 400);
  }
  if (params.team_members != null) {
    const team = params.team_members;
    ensure(record(team) && Object.keys(team).length === 1 && Array.isArray(team.members) && team.members.every(text), 'Invalid team members', 400);
  }
  for (const key of ['rank', 'score']) if (params[key] !== undefined) ensure(typeof params[key] === 'number' && Number.isFinite(params[key]), `Invalid ${key}`, 400);
  return { scope, compId };
}
