import { readZohoProjectionConfig } from './zoho-config';
import { z } from 'zod';
import { createDb, type DbClient } from './db';
import { LEARNER_SSO_ROLES, mapRolesToOrgMemberRole } from './role-mapper';
import {
  FacultyCreatedSchema,
  MembershipPayloadSchema,
  MembershipRemovedSchema,
  OrganizationCreatedSchema,
  OrganizationDeletedSchema,
  OrganizationUpdatedSchema,
  SubscriptionCancelledSchema,
  SubscriptionCreatedSchema,
  SubscriptionUpdatedSchema,
  TeacherCreatedSchema,
  UserCreatedSchema,
  UserDeletedSchema,
  UserEmailVerifiedSchema,
  type MembershipPayloadData
} from './sync-schemas';
import { syncPlanCache, syncUserShadow } from './sync-shadow';
import { matchSchoolClass, type SchoolClassSeats } from '../../src/shared/lib/schoolClassPlacement';
import type { PagesEnv } from './types';

export type SyncResult =
  | { success: true }
  | { success: false; error: string; retryable: boolean; errorCode?: string };

function ok(): SyncResult {
  return { success: true };
}

function fail(code: string, message: string, retryable: boolean): SyncResult {
  return { success: false, errorCode: code, error: message, retryable };
}

function safeParseJSON(value: string, fallback: unknown[]): unknown[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/** DD-MM-YYYY / DD/MM/YYYY / YYYY-MM-DD → YYYY-MM-DD for date-typed columns. */
function toISODate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const match = trimmed.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
  if (match) {
    const [, day, month, year] = match;
    const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const date = new Date(iso);
    if (date.getFullYear() === Number(year) && date.getMonth() === Number(month) - 1 && date.getDate() === Number(day)) {
      return iso;
    }
  }
  return undefined;
}

function truncate(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? trimmed.substring(0, max) : trimmed;
}

function isUUID(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/**
 * Map an SSO `learner_profile` payload to `learners` table columns — the same
 * column reference the learner Settings page reads/writes
 * (learnerSettingsService.js `fieldMapping`: phone→contactNumber,
 * alternatePhone→alternate_number, registrationNumber→registration_number,
 * enrollmentNumber→enrollmentNumber, rollNumber→roll_number, guardian*→guardian*,
 * bloodGroup→bloodGroup, dateOfBirth→dateOfBirth, ...). Unknown keys are
 * dropped; length/date/uuid guards mirror the column definitions so a bad
 * CSV cell can never fail the sync insert.
 */
export function mapLearnerProfileToColumns(profile: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!profile || typeof profile !== 'object') return {};
  const columns: Record<string, unknown> = {};
  const set = (column: string, value: unknown) => {
    if (value !== undefined && value !== null && value !== '') {
      columns[column] = value;
    }
  };
  set('contactNumber', truncate(profile.contactNumber, 20));
  set('alternate_number', truncate(profile.alternate_number, 20));
  set('dateOfBirth', toISODate(profile.dateOfBirth));
  set('gender', truncate(profile.gender, 20));
  set('enrollmentNumber', truncate(profile.enrollmentNumber, 100));
  set('registration_number', truncate(profile.registration_number, 100));
  set('roll_number', truncate(profile.roll_number, 50));
  set('admission_number', truncate(profile.admission_number, 100));
  set('category', truncate(profile.category, 50));
  set('quota', truncate(profile.quota, 50));
  set('admission_academic_year', truncate(profile.admission_academic_year, 10));
  set('bloodGroup', truncate(profile.bloodGroup, 5));
  set('district_name', truncate(profile.district_name, 100));
  set('university', truncate(profile.university, 150));
  set('profilePicture', truncate(profile.profilePicture, 500));
  set('guardianName', truncate(profile.guardianName, 200));
  set('guardianPhone', truncate(profile.guardianPhone, 20));
  set('guardianEmail', truncate(profile.guardianEmail, 255));
  set('guardianRelation', truncate(profile.guardianRelation, 50));
  set('address', truncate(profile.address, 1000));
  set('city', truncate(profile.city, 100));
  set('state', truncate(profile.state, 100));
  set('country', truncate(profile.country, 100));
  set('pincode', truncate(profile.pincode, 10));
  if (isUUID(profile.program_id)) {
    columns.program_id = profile.program_id;
  }
  set('grade', truncate(profile.grade, 10));
  set('section', truncate(profile.section, 10));
  return columns;
}

const COLLEGE_EDUCATOR_ROLE = 'college_educator';
const SCHOOL_EDUCATOR_ROLE = 'school_educator';

/** Mirrors the DB constraint chk_college_lecturers_email_format. */
function isLecturerEmail(value: string): boolean {
  return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value);
}

type EducatorKind = 'college' | 'school' | null;

interface EducatorProfileRow {
  id: string;
  orgId: string;
  status: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

type EducatorPreflight =
  | { ok: false; result: SyncResult }
  | {
    ok: true;
    user: { email: string | null; firstName: string | null; lastName: string | null };
    orgType: string | null;
    kind: EducatorKind;
    existing: EducatorProfileRow | null;
  };

export class SyncService {
  private db: DbClient;
  private env: PagesEnv;

  constructor(env: PagesEnv) {
    this.env = env;
    this.db = createDb(env);
  }

  /** Obsolete generic replay must never reconstruct a private imported identity. */
  private async genericIdentitySyncAllowed(userId: string): Promise<boolean> {
    const { data, error } = await this.db.rpc('zoho_generic_identity_sync_policy', { p_user: userId });
    if (error || !data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 3 ||
        data.version !== 1 || typeof data.genericSyncAllowed !== 'boolean' || typeof data.requiresCanonicalPolicy !== 'boolean')
      throw new Error('Identity synchronization policy unavailable');
    if (!data.genericSyncAllowed) return false;
    const source = this.env.ZOHO_CANDIDATE_SOURCE;
    if (!data.requiresCanonicalPolicy && !source && !readZohoProjectionConfig(this.env).projectionDelivery) return true;
    if (typeof source?.getSubjectSyncPolicy !== 'function') throw new Error('Canonical identity policy unavailable');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([Promise.resolve().then(() => source.getSubjectSyncPolicy!({ userId })),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Canonical identity policy unavailable')), 5000); })]);
      if (!result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).length !== 2 ||
          !('version' in result) || result.version !== 1 || !('genericSyncAllowed' in result) || typeof result.genericSyncAllowed !== 'boolean')
        throw new Error('Canonical identity policy unavailable');
      return result.genericSyncAllowed;
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }

  async syncUser(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof UserCreatedSchema>;
    try {
      parsed = UserCreatedSchema.parse(data);
    } catch (err) {
      return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid user data', false);
    }
    if (!await this.genericIdentitySyncAllowed(parsed.id)) return ok();
    const userMetadata = parsed.user_metadata ?? {};

    const updatePayload: Record<string, unknown> = { id: parsed.id };
    if (userMetadata.subscription_selection_required === true) {
      const { data: existing, error } = await this.db.from('users').select('metadata').eq('id', parsed.id).maybeSingle();
      if (error) return fail('DB_ERROR', error.message, true);
      if (existing?.metadata?.subscription_selection_required === undefined) {
        updatePayload.metadata = { ...existing?.metadata, subscription_selection_required: true };
      }
    }
    if (parsed.email !== undefined) updatePayload.email = parsed.email;

    if (userMetadata.firstName != null) {
      updatePayload.firstName = userMetadata.firstName;
    } else if (userMetadata.first_name != null) {
      updatePayload.firstName = userMetadata.first_name;
    }

    if (userMetadata.lastName != null) {
      updatePayload.lastName = userMetadata.lastName;
    } else if (userMetadata.last_name != null) {
      updatePayload.lastName = userMetadata.last_name;
    }

    if (userMetadata.role !== undefined) {
      updatePayload.role = userMetadata.role;
    }

    if (userMetadata.contact_number !== undefined) {
      updatePayload.phone = userMetadata.contact_number;
    } else if (userMetadata.phone !== undefined) {
      updatePayload.phone = userMetadata.phone;
    }

    const { error } = await this.db.from('users').upsert(updatePayload, { onConflict: 'id' });
    if (error) return fail('DB_ERROR', error.message, true);
    return ok();
  }

  async deleteUser(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof UserDeletedSchema>;
    try { parsed = UserDeletedSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid delete user data', false); }
    const { error } = await this.db.from('users').delete().eq('id', parsed.user_id);
    if (error) return fail('DB_ERROR', error.message, true);
    return ok();
  }

  async verifyEmail(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof UserEmailVerifiedSchema>;
    try { parsed = UserEmailVerifiedSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid verify email data', false); }
    const { data: existing, error: readError } = await this.db.from('users')
      .select('metadata')
      .eq('id', parsed.user_id)
      .maybeSingle();
    if (readError) return fail('DB_ERROR', readError.message, true);
    if (!existing) return fail('NOT_FOUND', 'User profile is still being synchronized', true);

    const existingMetadata = (typeof existing?.metadata === 'object' && existing?.metadata !== null && !Array.isArray(existing.metadata)
      ? existing.metadata as Record<string, unknown>
      : {});
    const { data: updated, error } = await this.db.from('users')
      .update({ metadata: { ...existingMetadata, is_email_verified: true } })
      .eq('id', parsed.user_id).select('id').maybeSingle();
    if (error) return fail('DB_ERROR', error.message, true);
    if (!updated) return fail('NOT_FOUND', 'User profile is still being synchronized', true);
    return ok();
  }

  async syncOrgCreated(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof OrganizationCreatedSchema>;
    try { parsed = OrganizationCreatedSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid org created data', false); }
    const metadata = parsed.metadata ?? {};

    const orgPayload: Record<string, unknown> = {
      id: parsed.id,
      name: parsed.name,
    };

    if (metadata.organization_type !== undefined) orgPayload.organization_type = metadata.organization_type;
    if (metadata.email !== undefined) orgPayload.email = metadata.email;
    if (metadata.phone !== undefined) orgPayload.phone = metadata.phone;
    if (metadata.address !== undefined) orgPayload.address = metadata.address;
    if (metadata.city !== undefined) orgPayload.city = metadata.city;
    if (metadata.state !== undefined) orgPayload.state = metadata.state;
    if (metadata.country !== undefined) orgPayload.country = metadata.country;
    if (metadata.pincode !== undefined) orgPayload.pincode = metadata.pincode;
    if (metadata.website !== undefined) orgPayload.website = metadata.website;
    if (metadata.established_year !== undefined) orgPayload.established_year = metadata.established_year;

    orgPayload.verification_status = 'approved';
    orgPayload.is_active = true;
    orgPayload.approval_status = 'approved';
    orgPayload.account_status = 'active';

    if (parsed.created_by) {
      orgPayload.admin_id = parsed.created_by;
    }

    const { error } = await this.db.from('organizations').upsert(orgPayload, { onConflict: 'id' });
    if (error) return fail('DB_ERROR', error.message, true);
    return ok();
  }

  async syncOrgUpdated(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof OrganizationUpdatedSchema>;
    try { parsed = OrganizationUpdatedSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid org updated data', false); }
    const metadata = parsed.metadata ?? {};

    const updatePayload: Record<string, unknown> = {};
    if (parsed.name !== undefined) updatePayload.name = parsed.name;
    else if (metadata.name !== undefined) updatePayload.name = metadata.name;
    if (metadata.organization_type !== undefined) updatePayload.organization_type = metadata.organization_type;
    if (metadata.email !== undefined) updatePayload.email = metadata.email;
    if (metadata.phone !== undefined) updatePayload.phone = metadata.phone;
    if (metadata.address !== undefined) updatePayload.address = metadata.address;
    if (metadata.city !== undefined) updatePayload.city = metadata.city;
    if (metadata.state !== undefined) updatePayload.state = metadata.state;
    if (metadata.country !== undefined) updatePayload.country = metadata.country;
    if (metadata.pincode !== undefined) updatePayload.pincode = metadata.pincode;
    if (metadata.website !== undefined) updatePayload.website = metadata.website;
    if (metadata.established_year !== undefined) updatePayload.established_year = metadata.established_year;

    updatePayload.updated_at = new Date().toISOString();

    const { error } = await this.db.from('organizations')
      .update(updatePayload)
      .eq('id', parsed.id);
    if (error) return fail('DB_ERROR', error.message, true);
    return ok();
  }

  /**
   * Organization removed on the auth side (soft or hard delete).
   *
   * Deliberately never issues a real DELETE on skillpassport's own
   * `organizations` row: that table has ON DELETE CASCADE from dozens of
   * academic tables (courses, classes, attendance, learner reports, library
   * books, etc.) — a real delete here could destroy unrelated institutional
   * data far beyond what the auth side ever touches. Regardless of whether
   * the admin chose soft or hard delete upstream, this always just
   * deactivates the org record and drops its stale subscription_cache rows.
   */
  async syncOrgDeleted(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof OrganizationDeletedSchema>;
    try { parsed = OrganizationDeletedSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid org deleted data', false); }

    const { error: orgError } = await this.db.from('organizations')
      .update({ account_status: 'inactive', is_active: false, updated_at: new Date().toISOString() })
      .eq('id', parsed.id);
    if (orgError) return fail('DB_ERROR', orgError.message, true);

    // Best-effort — subscription_cache is just a read shadow, not authoritative.
    await this.db.from('subscription_cache').delete().eq('organization_id', parsed.id);

    return ok();
  }

  async syncMembership(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof MembershipPayloadSchema>;
    try { parsed = MembershipPayloadSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid membership data', false); }
    if (!await this.genericIdentitySyncAllowed(parsed.user_id)) return ok();
    const roles = parsed.roles ?? ['member'];

    const inviteEducator = parsed.source === 'invite'
      && (parsed.status ?? 'active') === 'active'
      && roles.some(r => r === COLLEGE_EDUCATOR_ROLE || r === SCHOOL_EDUCATOR_ROLE);
    if (!inviteEducator) return this.syncMembershipBase(parsed, roles);

    // Invite-sourced educator: validate everything before any write.
    const pre = await this.educatorPreflight(parsed, roles);
    if (!pre.ok) return pre.result;

    const base = await this.syncMembershipBase(parsed, roles);
    if (!base.success) {
      if (base.errorCode === 'NOT_FOUND') return base; // 404, retried by the consumer
      // handleSyncRequest maps every other failure to 400 (acked, never retried); rethrow retryable ones.
      if (base.retryable) throw new Error(base.error);
      return base;
    }
    // Outside any try/catch so throws reach handleSyncRequest (500, retried).
    return this.createEducatorProfile(parsed, roles, pre);
  }

  /** Existing membership sync, unchanged: organization_members, users.organizationId, learner profile. */
  private async syncMembershipBase(parsed: MembershipPayloadData, roles: string[]): Promise<SyncResult> {
    try {
      const orgMemberRole = mapRolesToOrgMemberRole(roles);

      const { error: memberError } = await this.db.from('organization_members').upsert({
        user_id: parsed.user_id,
        organization_id: parsed.organization_id,
        role: orgMemberRole,
        status: parsed.status ?? 'active',
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id,organization_id' });
      if (memberError) return fail('DB_ERROR', memberError.message, true);

      const { error: userError } = await this.db.from('users')
        .update({ organizationId: parsed.organization_id })
        .eq('id', parsed.user_id);
      if (userError) return fail('DB_ERROR', userError.message, true);

      if (roles.some(r => LEARNER_SSO_ROLES.has(r))) {
        return await this.handleLearnerOrgAssignment(parsed);
      }

      return ok();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const errorCode = err instanceof Error && 'code' in err ? (err as { code: string }).code : '';
      const isFkViolation = errorCode === '23503' || message.includes('23503') || message.includes('foreign key constraint');
      if (isFkViolation) {
        if (message.includes('user_id')) {
          return fail('NOT_FOUND', `User ${parsed.user_id} not found`, true);
        }
        if (message.includes('organization_id')) {
          return fail('NOT_FOUND', `Organization ${parsed.organization_id} not found`, true);
        }
      }
      return fail('INTERNAL_ERROR', message, true);
    }
  }

  /**
   * Read-only checks for an invite-sourced educator event. Runs before any write so a
   * missing user/org (NOT_FOUND, retried) or a profile in another org (PROFILE_CONFLICT)
   * never leaves a half-provisioned membership behind. Read errors throw (500, retried).
   */
  private async educatorPreflight(parsed: MembershipPayloadData, roles: string[]): Promise<EducatorPreflight> {
    const { data: user, error: userError } = await this.db.from('users')
      .select('email, firstName, lastName')
      .eq('id', parsed.user_id)
      .maybeSingle();
    if (userError) throw new Error(`[sync] educator preflight users read failed: ${userError.code ?? 'unknown'}`);
    if (!user) {
      return { ok: false, result: fail('NOT_FOUND', `User ${parsed.user_id} not found for educators`, true) };
    }

    const { data: org, error: orgError } = await this.db.from('organizations')
      .select('organization_type')
      .eq('id', parsed.organization_id)
      .maybeSingle();
    if (orgError) throw new Error(`[sync] educator preflight organizations read failed: ${orgError.code ?? 'unknown'}`);
    if (!org) {
      return { ok: false, result: fail('NOT_FOUND', `Organization ${parsed.organization_id} not found`, true) };
    }

    // Kind comes from the role AND the DB org type, never from the payload.
    const orgType: string | null = org.organization_type ?? null;
    let kind: EducatorKind = null;
    if (orgType === 'college' && roles.includes(COLLEGE_EDUCATOR_ROLE)) kind = 'college';
    else if (orgType === 'school' && roles.includes(SCHOOL_EDUCATOR_ROLE)) kind = 'school';

    let existing: EducatorProfileRow | null = null;
    if (kind === 'college') {
      const { data, error } = await this.db.from('college_lecturers')
        .select('id, collegeId, accountStatus, first_name, last_name, email')
        .eq('user_id', parsed.user_id)
        .maybeSingle();
      if (error) throw new Error(`[sync] educator preflight college_lecturers read failed: ${error.code ?? 'unknown'}`);
      if (data) {
        existing = {
          id: data.id, orgId: data.collegeId, status: data.accountStatus,
          first_name: data.first_name, last_name: data.last_name, email: data.email,
        };
      }
    } else if (kind === 'school') {
      const { data, error } = await this.db.from('school_educators')
        .select('id, school_id, account_status, first_name, last_name, email')
        .eq('user_id', parsed.user_id)
        .maybeSingle();
      if (error) throw new Error(`[sync] educator preflight school_educators read failed: ${error.code ?? 'unknown'}`);
      if (data) {
        existing = {
          id: data.id, orgId: data.school_id, status: data.account_status,
          first_name: data.first_name, last_name: data.last_name, email: data.email,
        };
      }
    }

    if (existing && existing.orgId !== parsed.organization_id) {
      return {
        ok: false,
        result: fail('PROFILE_CONFLICT', 'Educator profile belongs to another organization', false),
      };
    }

    return { ok: true, user, orgType, kind, existing };
  }

  /**
   * Idempotently create (or reactivate) the educator profile row the review picker reads.
   * Only reactivates `inactive`/`pending` rows of the same org; never touches admin-set states.
   */
  private async createEducatorProfile(
    parsed: MembershipPayloadData,
    roles: string[],
    pre: Extract<EducatorPreflight, { ok: true }>,
  ): Promise<SyncResult> {
    if (pre.kind === null) {
      console.error('[sync] educator role/org type mismatch', {
        user_id: parsed.user_id, organization_id: parsed.organization_id, roles, orgType: pre.orgType,
      });
      return ok();
    }

    const email = typeof pre.user.email === 'string' ? pre.user.email.trim().toLowerCase() : '';
    if (!isLecturerEmail(email)) {
      return fail('VALIDATION_ERROR', 'Educator email is not valid', false);
    }
    const nameMax = pre.kind === 'college' ? 255 : 100;
    const firstName = truncate(pre.user.firstName, nameMax) ?? null;
    const lastName = truncate(pre.user.lastName, nameMax) ?? null;
    const table = pre.kind === 'college' ? 'college_lecturers' : 'school_educators';
    const statusColumn = pre.kind === 'college' ? 'accountStatus' : 'account_status';

    if (pre.existing) {
      const { status } = pre.existing;
      if (status === 'active' || status === 'inactive' || status === 'pending') {
        const update: Record<string, unknown> = {};
        if (status !== 'active') update[statusColumn] = 'active';
        if (!pre.existing.first_name && firstName) update.first_name = firstName;
        if (!pre.existing.last_name && lastName) update.last_name = lastName;
        if (!pre.existing.email) update.email = email;
        if (Object.keys(update).length === 0) return ok();
        const { error } = await this.db.from(table).update(update).eq('id', pre.existing.id);
        return error ? this.classifyProfileError(error, table) : ok();
      }
      console.warn('[sync] educator profile left unchanged (non-reactivatable status)', {
        user_id: parsed.user_id, organization_id: parsed.organization_id, table, status,
      });
      return ok();
    }

    const row = pre.kind === 'college'
      ? {
        user_id: parsed.user_id, collegeId: parsed.organization_id, accountStatus: 'active',
        first_name: firstName, last_name: lastName, email, metadata: { source: 'sso_invite' },
      }
      : {
        user_id: parsed.user_id, school_id: parsed.organization_id, account_status: 'active',
        first_name: firstName, last_name: lastName, email, role: 'subject_teacher',
        onboarding_status: 'active', metadata: { source: 'sso_invite' },
      };
    const { error } = await this.db.from(table).insert(row);
    return error ? this.classifyProfileError(error, table) : ok();
  }

  /** 23514 permanent, 23503 retryable NOT_FOUND; everything else (incl. 23505) throws so it is retried. */
  private classifyProfileError(error: { code?: string; message?: string }, table: string): SyncResult {
    if (error.code === '23514') return fail('VALIDATION_ERROR', `Educator profile rejected by ${table} constraint`, false);
    if (error.code === '23503') return fail('NOT_FOUND', `Educator profile reference missing for ${table}`, true);
    throw new Error(`[sync] ${table} write failed: ${error.code ?? 'unknown'}`);
  }

  private async handleLearnerOrgAssignment(parsed: MembershipPayloadData): Promise<SyncResult> {
    const { data: users } = await this.db.from('users')
      .select('email, firstName, lastName')
      .eq('id', parsed.user_id);
    const user = users?.[0];

    if (!user) {
      // FK order: membership arrived before user — retry after user.created
      return fail('NOT_FOUND', `User ${parsed.user_id} not found for learners`, true);
    }

    const { data: orgs } = await this.db.from('organizations')
      .select('organization_type')
      .eq('id', parsed.organization_id);
    const orgType = orgs?.[0]?.organization_type;

    const learnerName = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email;
    const learnerPayload: Record<string, unknown> = {
      user_id: parsed.user_id,
      name: learnerName,
      email: user.email,
      approval_status: 'approved',
      ...mapLearnerProfileToColumns(parsed.learner_profile),
    };

    let schoolClass: SchoolClassSeats | null = null;
    let previousClassId: string | null = null;
    if (orgType === 'school') {
      learnerPayload.school_id = parsed.organization_id;
      // Bulk import sends grade, section and academic year; link the learner to that exact class.
      const found = await this.findLearnerSchoolClass(parsed.organization_id, parsed.learner_profile);
      if ('error' in found) return found.error;
      schoolClass = found.schoolClass;
      if (schoolClass) {
        const { data: existing, error } = await this.db.from('learners').select('school_class_id').eq('user_id', parsed.user_id).maybeSingle();
        if (error) return fail('DB_ERROR', error.message, true);
        previousClassId = existing?.school_class_id ?? null;
        learnerPayload.school_class_id = schoolClass.id;
      }
    } else if (orgType === 'college') {
      learnerPayload.college_id = parsed.organization_id;
    }

    const { error: learnerError } = await this.db.from('learners').upsert(learnerPayload, { onConflict: 'user_id' });
    if (learnerError) return fail('DB_ERROR', learnerError.message, true);

    if (schoolClass) {
      const seated = await this.settleSchoolClassSeat(schoolClass, parsed.user_id, previousClassId);
      if (!seated.success) return seated;
      if (previousClassId && previousClassId !== schoolClass.id) return this.refreshClassCount(previousClassId);
    }
    return ok();
  }

  /** The one active class matching the learner's grade, section and academic year; null when none matches. */
  private async findLearnerSchoolClass(
    schoolId: string,
    profile: Record<string, unknown> | undefined,
  ): Promise<{ schoolClass: SchoolClassSeats | null } | { error: SyncResult }> {
    if (!profile?.grade || !profile?.section) return { schoolClass: null };
    const { data, error } = await this.db.from('school_classes')
      .select('id, grade, section, academic_year, max_learners')
      .eq('school_id', schoolId)
      .eq('account_status', 'active');
    if (error) return { error: fail('DB_ERROR', error.message, true) };
    const classes = (data ?? []) as SchoolClassSeats[];
    const placement = matchSchoolClass({ grade: profile.grade, section: profile.section, academicYear: profile.admission_academic_year }, classes);
    if (placement.error) console.warn('[sync] learner not linked to a class', { school_id: schoolId, reason: placement.error });
    return { schoolClass: classes.find((c) => c.id === placement.classId) ?? null };
  }

  /**
   * Same capacity rule as class-management add-learners: count after linking and undo the link when the
   * class went over max_learners (e.g. two imports took the last seat at once), then store the count.
   */
  private async settleSchoolClassSeat(schoolClass: SchoolClassSeats, userId: string, previousClassId: string | null): Promise<SyncResult> {
    const counted = await this.countClassLearners(schoolClass.id);
    if (typeof counted !== 'number') return counted;
    if (schoolClass.max_learners != null && counted > schoolClass.max_learners) {
      const { error } = await this.db.from('learners')
        .update({ school_class_id: previousClassId })
        .eq('user_id', userId)
        .eq('school_class_id', schoolClass.id);
      if (error) return fail('DB_ERROR', error.message, true);
      console.warn('[sync] class is full; learner not linked', { class_id: schoolClass.id, user_id: userId });
    }
    return this.refreshClassCount(schoolClass.id);
  }

  private async countClassLearners(classId: string): Promise<number | SyncResult> {
    const { count, error } = await this.db.from('learners')
      .select('id', { count: 'exact', head: true })
      .eq('school_class_id', classId);
    return error ? fail('DB_ERROR', error.message, true) : count ?? 0;
  }

  private async refreshClassCount(classId: string): Promise<SyncResult> {
    const counted = await this.countClassLearners(classId);
    if (typeof counted !== 'number') return counted;
    const { error } = await this.db.from('school_classes')
      .update({ current_learners: counted, updated_at: new Date().toISOString() })
      .eq('id', classId);
    return error ? fail('DB_ERROR', error.message, true) : ok();
  }

  /**
   * Sync a faculty member created via bulk import.
   * Idempotent: re-creates the users profile if missing (insert-if-absent) and
   * skips the college_lecturers insert when a row already exists for this
   * user_id + collegeId. Returns 404-equivalent NOT_FOUND when the target
   * college org row is missing (FK dependency on organizations), so the
   * auth-sync-consumer can retry once the org exists.
   */
  async syncFaculty(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof FacultyCreatedSchema>;
    try { parsed = FacultyCreatedSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid faculty data', false); }

    const name = [parsed.first_name, parsed.last_name].filter(Boolean).join(' ');

    // users profile (FK target for college_lecturers.user_id) — insert if absent
    const { data: existingUser } = await this.db.from('users')
      .select('id')
      .eq('id', parsed.user_id)
      .maybeSingle();
    if (!existingUser) {
      const { error: userError } = await this.db.from('users').insert({
        id: parsed.user_id,
        email: parsed.email.toLowerCase(),
        firstName: parsed.first_name ?? '',
        lastName: parsed.last_name ?? '',
        role: 'college_educator',
        organizationId: parsed.college_id,
        isActive: true,
        metadata: {
          source: 'bulk_faculty_import',
          collegeId: parsed.college_id,
          staffRole: parsed.role ?? 'faculty',
          fullName: name,
          entityType: 'college_staff',
        },
      });
      if (userError) {
        const message = userError.message ?? String(userError);
        if (message.includes('23503') || message.includes('foreign key')) {
          if (message.includes('organization')) {
            return fail('NOT_FOUND', `College organization ${parsed.college_id} not found`, true);
          }
        }
        return fail('DB_ERROR', message, true);
      }
    }

    // college_lecturers — skip when already present (idempotency)
    const { data: existingLecturer } = await this.db.from('college_lecturers')
      .select('id')
      .eq('user_id', parsed.user_id)
      .eq('collegeId', parsed.college_id)
      .maybeSingle();
    if (existingLecturer) {
      return ok();
    }

    const { error: lecturerError } = await this.db.from('college_lecturers').insert({
      user_id: parsed.user_id,
      collegeId: parsed.college_id,
      employeeId: parsed.employee_id ?? null,
      department: parsed.department ?? null,
      specialization: parsed.specialization ?? null,
      qualification: parsed.qualification ?? null,
      experienceYears: parsed.experience_years ?? null,
      accountStatus: 'active',
      metadata: {
        first_name: parsed.first_name ?? '',
        last_name: parsed.last_name ?? '',
        email: parsed.email.toLowerCase(),
        phone: parsed.phone ?? null,
        role: parsed.role ?? 'faculty',
        created_by: 'bulk_import',
      },
    });
    if (lecturerError) return fail('DB_ERROR', lecturerError.message, true);

    return ok();
  }

  /**
   * Sync a school teacher created via the bulk CSV import (event teacher.created).
   * Mirrors /user/create-teacher's app-DB rows. Idempotent: users insert-if-absent,
   * school_educators skipped when a row already exists for the user. Missing school
   * org -> NOT_FOUND (retried). Bulk teachers are active without documents; the
   * Teachers list offers "Upload documents" (metadata.source = 'bulk_teacher_import').
   * No temporary password is stored.
   */
  async syncTeacher(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof TeacherCreatedSchema>;
    try { parsed = TeacherCreatedSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid teacher data', false); }

    const email = parsed.email.toLowerCase();

    const { data: org, error: orgError } = await this.db.from('organizations')
      .select('organization_type')
      .eq('id', parsed.school_id)
      .maybeSingle();
    if (orgError) return fail('DB_ERROR', orgError.message, true);
    if (!org) return fail('NOT_FOUND', `School organization ${parsed.school_id} not found`, true);
    if (org.organization_type !== 'school') return fail('VALIDATION_ERROR', 'Teacher import target is not a school', false);

    const { data: existingUser, error: userReadError } = await this.db.from('users')
      .select('id')
      .eq('id', parsed.user_id)
      .maybeSingle();
    if (userReadError) return fail('DB_ERROR', userReadError.message, true);
    if (!existingUser) {
      const { error: userError } = await this.db.from('users').insert({
        id: parsed.user_id,
        email,
        firstName: parsed.first_name,
        lastName: parsed.last_name,
        role: 'school_educator',
        organizationId: parsed.school_id,
        isActive: true,
        metadata: {
          source: 'bulk_teacher_import',
          schoolId: parsed.school_id,
          addedBy: parsed.admin_id ?? null,
          teacherRole: parsed.role,
          entityType: 'educator',
        },
      });
      if (userError) return fail('DB_ERROR', userError.message, true);
    }

    const { data: existingTeacher, error: teacherReadError } = await this.db.from('school_educators')
      .select('id')
      .eq('user_id', parsed.user_id)
      .maybeSingle();
    if (teacherReadError) return fail('DB_ERROR', teacherReadError.message, true);
    if (existingTeacher) return ok();

    const row = {
      user_id: parsed.user_id,
      school_id: parsed.school_id,
      email,
      first_name: parsed.first_name,
      last_name: parsed.last_name,
      phone_number: parsed.phone ?? null,
      dob: parsed.dob ?? null,
      address: parsed.address ?? null,
      qualification: parsed.qualification ?? null,
      designation: parsed.designation ?? null,
      department: parsed.department ?? null,
      specialization: parsed.specialization ?? null,
      experience_years: parsed.experience_years ?? null,
      date_of_joining: new Date().toISOString().split('T')[0],
      role: parsed.role,
      subject_expertise: parsed.subject_expertise,
      subjects_handled: parsed.subject_expertise.map((s) => s.name),
      onboarding_status: 'active',
      account_status: 'active',
      employee_id: parsed.employee_id ?? null,
      gender: parsed.gender ?? null,
      city: parsed.city ?? null,
      state: parsed.state ?? null,
      country: parsed.country ?? null,
      pincode: parsed.pincode ?? null,
      metadata: { source: 'bulk_teacher_import', created_by: parsed.admin_id ?? null, documents_pending: true },
    };
    const { error: insertError } = await this.db.from('school_educators').insert(row);
    if (!insertError) return ok();

    // Employee ID taken since the precheck (unique per school): keep the teacher, drop the ID, record it.
    const employeeIdTaken = insertError.code === '23505' && (insertError.message ?? '').includes('employee_id');
    if (employeeIdTaken && row.employee_id) {
      console.warn('[sync] teacher employee_id already used; importing without it', { user_id: parsed.user_id, school_id: parsed.school_id });
      const { error: retryError } = await this.db.from('school_educators').insert({
        ...row,
        employee_id: null,
        metadata: { ...row.metadata, requested_employee_id: row.employee_id },
      });
      if (!retryError) return ok();
      return this.classifyProfileError(retryError, 'school_educators');
    }
    return this.classifyProfileError(insertError, 'school_educators');
  }

  async removeMembership(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof MembershipRemovedSchema>;
    try { parsed = MembershipRemovedSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid remove membership data', false); }

    const { error: deleteError } = await this.db.from('organization_members')
      .delete()
      .eq('user_id', parsed.user_id)
      .eq('organization_id', parsed.organization_id);
    if (deleteError) return fail('DB_ERROR', deleteError.message, true);

    const { data: remaining } = await this.db.from('organization_members')
      .select('organization_id')
      .eq('user_id', parsed.user_id);
    const { error: updateError } = await this.db.from('users')
      .update({ organizationId: remaining?.[0]?.organization_id ?? null })
      .eq('id', parsed.user_id);
    if (updateError) return fail('DB_ERROR', updateError.message, true);

    return ok();
  }

  async syncSubscriptionCreated(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof SubscriptionCreatedSchema>;
    try { parsed = SubscriptionCreatedSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid subscription created data', false); }

    const isOrgSub = typeof parsed.is_organization_subscription === 'string'
      ? parsed.is_organization_subscription === 'true'
      : (parsed.is_organization_subscription ?? false);

    // New org subs must have explicit capacity; keep 1 only for individual
    if (isOrgSub && parsed.seat_count === undefined) {
      return fail('VALIDATION_ERROR', 'seat_count is required for organization subscriptions', false);
    }

    const { data: existing } = await this.db.from('subscription_cache')
      .select('seat_count, assigned_seats, auth_updated_at, is_organization_subscription, organization_id')
      .eq('id', parsed.id)
      .maybeSingle() as { data: { seat_count: number; assigned_seats: number; auth_updated_at: string | null; is_organization_subscription: boolean; organization_id: string | null } | null };

    // Stale-event guard: reject if incoming is older than existing
    const incomingTs = parsed.updated_at ? new Date(parsed.updated_at).getTime() : 0;
    const existingTs = existing?.auth_updated_at ? new Date(existing.auth_updated_at as string).getTime() : 0;
    if (existing && incomingTs && existingTs && incomingTs < existingTs) {
      return ok();
    }

    const subPayload: Record<string, unknown> = {
      id: parsed.id,
      user_id: parsed.user_id,
      organization_id: parsed.organization_id ?? existing?.organization_id ?? null,
      plan_id: parsed.plan_id ?? null,
      plan_code: parsed.plan_code,
      plan_name: parsed.plan_type ?? null,
      plan_type: parsed.plan_type ?? null,
      plan_amount: parsed.plan_amount ?? 0,
      billing_cycle: parsed.billing_cycle ?? null,
      status: parsed.status ?? 'pending',
      features: Array.isArray(parsed.features)
        ? parsed.features
        : typeof parsed.features === 'string'
          ? safeParseJSON(parsed.features, [])
          : [],
      subscription_start_date: parsed.subscription_start_date ?? null,
      subscription_end_date: parsed.subscription_end_date ?? null,
      is_organization_subscription: isOrgSub,
      seat_count: parsed.seat_count ?? (existing ? (existing.seat_count as number) : (isOrgSub ? undefined as unknown as number : 1)),
      assigned_seats: parsed.assigned_seats ?? (existing ? (existing.assigned_seats as number) : 0),
      product_id: parsed.product_id ?? null,
      auth_updated_at: parsed.updated_at ?? new Date().toISOString(),
      ...(parsed.plan_revision_id === undefined ? {} : {
        plan_revision_id: parsed.plan_revision_id,
        lifecycle_state: parsed.lifecycle_state,
        lifecycle_policy: parsed.lifecycle_policy,
        lifecycle_activated_at: parsed.lifecycle_activated_at,
      }),
    };

    // Guard for org create with no capacity: already failed above, but double-check
    if (isOrgSub && subPayload.seat_count === undefined) {
      return fail('VALIDATION_ERROR', 'seat_count is required for organization subscriptions', false);
    }
    if (!isOrgSub && subPayload.seat_count === undefined) subPayload.seat_count = 1;

    // Preserve assigned_seats locally maintained if incoming is stale/missing
    if (existing && parsed.assigned_seats === undefined) {
      subPayload.assigned_seats = existing.assigned_seats;
    }

    // Self-heal: subscription_cache.user_id has an FK -> users_shadow(id).
    // The generic user.created sync only writes public.users, never
    // users_shadow (that table is otherwise populated only by the
    // purchase/payment flows via syncUserShadow). Any subscription-creating
    // path that doesn't go through a purchase flow (e.g. admin-provisioned
    // hybrid org creation) would violate that FK without this. Mirrors the
    // same self-heal already done in heal-user.ts.
    const { data: existingUser } = await this.db.from('users')
      .select('email')
      .eq('id', parsed.user_id)
      .maybeSingle();
    await syncUserShadow(this.db, parsed.user_id, existingUser?.email as string | undefined);

    const { error } = await this.db.from('subscription_cache').upsert(subPayload, { onConflict: 'id' });
    if (error) return fail('DB_ERROR', error.message, true);
    return ok();
  }

  /** A queue event is a reference, never a cached authorization snapshot.
   * Read the current canonical row so delayed publication events cannot undo a retirement. */
  async syncPlanUpdated(data: unknown): Promise<SyncResult> {
    const reference = z.object({ id: z.string().uuid() }).strict().safeParse(data);
    if (!reference.success) return fail('VALIDATION_ERROR', 'Exact plan reference required', false);
    if (!this.env.SSO_SERVICE) return fail('UNAVAILABLE', 'Canonical plan owner unavailable', true);
    const required = ['plan_code', 'name', 'business_type', 'applicable_entities', 'pricing_matrix', 'base_features',
      'entity_config', 'display_order', 'product_id', 'updated_at'];
    const current = z.object({ plans: z.array(z.object({ id: z.string().uuid(), is_active: z.boolean() }).passthrough()
      .refine(row => required.every(key => Object.hasOwn(row, key)), 'Complete canonical plan required')) })
      .parse(await this.env.SSO_SERVICE.syncPlans());
    const matches = current.plans.filter(plan => plan.id === reference.data.id);
    if (matches.length !== 1) return fail('NOT_FOUND', 'Canonical plan does not resolve exactly once', false);
    await syncPlanCache(this.db, matches[0]);
    return ok();
  }

  async syncSubscriptionUpdated(data: unknown): Promise<SyncResult> {
    let parsed: z.infer<typeof SubscriptionUpdatedSchema>;
    try { parsed = SubscriptionUpdatedSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid subscription updated data', false); }

    const { data: existing } = await this.db.from('subscription_cache')
      .select('seat_count, assigned_seats, auth_updated_at')
      .eq('id', parsed.id)
      .maybeSingle() as { data: { seat_count: number; assigned_seats: number; auth_updated_at: string | null } | null };

    // Stale-event guard
    const incomingTs = parsed.updated_at ? new Date(parsed.updated_at).getTime() : 0;
    const existingTs = existing?.auth_updated_at ? new Date(existing.auth_updated_at as string).getTime() : 0;
    if (existing && incomingTs && existingTs && incomingTs < existingTs) {
      return ok();
    }

    const subPayload: Record<string, unknown> = {};

    if (parsed.user_id !== undefined) subPayload.user_id = parsed.user_id;
    if (parsed.organization_id !== undefined) subPayload.organization_id = parsed.organization_id;
    if (parsed.plan_id !== undefined) subPayload.plan_id = parsed.plan_id;
    if (parsed.plan_code !== undefined) subPayload.plan_code = parsed.plan_code;
    if (parsed.plan_type !== undefined) {
      subPayload.plan_type = parsed.plan_type;
      subPayload.plan_name = parsed.plan_type;
    }
    if (parsed.plan_amount !== undefined) subPayload.plan_amount = parsed.plan_amount;
    if (parsed.billing_cycle !== undefined) subPayload.billing_cycle = parsed.billing_cycle;
    if (parsed.status !== undefined) subPayload.status = parsed.status;
    if (parsed.features !== undefined) {
      subPayload.features = Array.isArray(parsed.features)
        ? parsed.features
        : typeof parsed.features === 'string'
          ? safeParseJSON(parsed.features, [])
          : [];
    }
    if (parsed.subscription_start_date !== undefined) subPayload.subscription_start_date = parsed.subscription_start_date;
    if (parsed.subscription_end_date !== undefined) subPayload.subscription_end_date = parsed.subscription_end_date;
    if (parsed.is_organization_subscription !== undefined) {
      subPayload.is_organization_subscription =
        typeof parsed.is_organization_subscription === 'string'
          ? parsed.is_organization_subscription === 'true'
          : parsed.is_organization_subscription;
    }
    if (parsed.seat_count !== undefined) subPayload.seat_count = parsed.seat_count;
    else if (existing) {
      // Preserve existing capacity when omitted (do not fallback to 1)
    }
    if (parsed.assigned_seats !== undefined) subPayload.assigned_seats = parsed.assigned_seats;
    else if (existing) {
      // Preserve locally maintained assigned_seats
    }
    if (parsed.product_id !== undefined) subPayload.product_id = parsed.product_id;
    if (parsed.plan_revision_id !== undefined) {
      subPayload.plan_revision_id = parsed.plan_revision_id;
      subPayload.lifecycle_state = parsed.lifecycle_state;
      subPayload.lifecycle_policy = parsed.lifecycle_policy;
      subPayload.lifecycle_activated_at = parsed.lifecycle_activated_at;
    }

    subPayload.auth_updated_at = parsed.updated_at ?? new Date().toISOString();

    // Nothing to update except timestamp and existing values preserved
    if (Object.keys(subPayload).length === 1 && subPayload.auth_updated_at) {
      // Still need to check if we should update timestamp when stale
      return ok();
    }

    const { error } = await this.db.from('subscription_cache')
      .update(subPayload)
      .eq('id', parsed.id);
    if (error) return fail('DB_ERROR', error.message, true);
    return ok();
  }

  async syncSubscriptionCancelledOrExpired(data: unknown, eventType: 'subscription.cancelled' | 'subscription.expired'): Promise<SyncResult> {
    let parsed: z.infer<typeof SubscriptionCancelledSchema>;
    try { parsed = SubscriptionCancelledSchema.parse(data); }
    catch (err) { return fail('VALIDATION_ERROR', err instanceof Error ? err.message : 'Invalid subscription cancelled data', false); }
    const status = eventType === 'subscription.cancelled' ? 'cancelled' : 'expired';
    const { error } = await this.db.from('subscription_cache')
      .update({ status, auth_updated_at: new Date().toISOString() })
      .eq('id', parsed.id);
    if (error) return fail('DB_ERROR', error.message, true);
    return ok();
  }
}
