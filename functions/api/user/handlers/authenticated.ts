import { resolveAdmissionsScope, type AdmissionsActor } from '../../../lib/admissions-scope';
import { requireAdminRequestFeature } from '../../../lib/admin-gate';
/**
 * Authenticated handlers (Admin creates users)
 * - Create learner (admin adds learner)
 * - Create teacher (admin adds teacher)
 * - Create college staff (college admin adds staff)
 * - Update learner documents
 */

import { FacultyCredentialsError, facultyLoginUrl, generateFacultyPassword, recordCredentialStatus, requireFacultyAdmin, sendFacultyCredentials } from '../../../lib/faculty-credentials';
import { apiDbError, apiError, apiSuccess } from '../../../lib/response';
import { resolveUserOrganization } from '../../../lib/resolve-organization';
import { activeSchoolClasses } from '../../../lib/school-classes';
import { ssoCreateMember } from '../../../lib/sso-client';
import { createSupabaseAdminClient } from '../../../lib/supabase';
import type { PagesEnv } from '../../../lib/types';
import { normalizeAcademicYear, placeLearnersInSchoolClasses } from '../../../../src/shared/lib/schoolClassPlacement';
import type { Fetcher } from "@cloudflare/workers-types";
import {
  generatePassword,
  splitName,
  validateEmail,
} from '../utils/helpers';

/** True for a link that our own upload endpoint returned and that fits the 500 characters the learner sync keeps. */
function isUploadedPicture(value: unknown, env: PagesEnv, request: Request): value is string {
  const storage = env.CLOUDFLARE_R2_PUBLIC_URL?.replace(/\/+$/, '') || `${new URL(request.url).origin}/api/storage`;
  return typeof value === 'string' && value.length <= 500 && value.startsWith(`${storage}/`);
}

/**
 * Handle admin creating a learner
 */
export async function handleCreateLearner(request: Request, env: PagesEnv, actor: AdmissionsActor): Promise<Response> {
  const supabaseAdmin = createSupabaseAdminClient(env);

  const body = await request.json() as {
    learner: {
      name: string;
      email: string;
      contactNumber: string;
      dateOfBirth?: string;
      gender?: string;
      enrollmentNumber?: string;
      grade?: string;
      section?: string;
      academicYear?: string;
      guardianName?: string;
      guardianPhone?: string;
      guardianEmail?: string;
      guardianRelation?: string;
      profilePicture?: string;
      rollNumber?: string;
      category?: string;
      quota?: string;
      address?: string;
      city?: string;
      state?: string;
      country?: string;
      pincode?: string;
      district?: string;
      bloodGroup?: string;
    };
    userEmail: string;
    schoolId?: string;
    collegeId?: string;
  };

  const { learner, schoolId: requestSchoolId, collegeId: requestCollegeId } = body;

  if (!learner || !learner.name || !learner.email || !learner.contactNumber) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required fields: name, email, and contactNumber', request);
  }

  if (!validateEmail(learner.email)) {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid email format', request);
  }
  if (learner.guardianEmail && !validateEmail(learner.guardianEmail)) {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid guardian email format', request);
  }

  let scope;
  try {
    if (requestSchoolId && requestCollegeId) throw new Error('Specify only one institution');
    scope = await resolveAdmissionsScope(supabaseAdmin, actor, requestSchoolId || requestCollegeId);
    if ((requestSchoolId && scope.type !== 'school') || (requestCollegeId && scope.type !== 'college'))
      throw new Error('Institution type does not match your organization');
  } catch {
    return apiError(403, 'FORBIDDEN', 'Unable to authorize the enrollment organization', request);
  }
  const gateHeaders = new Headers({ 'Content-Type': 'application/json' });
  const authorization = request.headers.get('Authorization');
  if (authorization) gateHeaders.set('Authorization', authorization);
  const gateRequest = new Request(new URL('/api/college-admin/admissions', request.url), {
    method: 'POST', headers: gateHeaders,
    body: JSON.stringify({ action: 'create-application' }),
  });
  const denied = await requireAdminRequestFeature(env, gateRequest, {
    sub: actor.id, roles: actor.roles, org_id: scope.organizationId,
  });
  if (denied) return denied;
  const userId = actor.id;
  const institutionType = scope.type;
  const organizationId = scope.organizationId;
  const schoolId = scope.type === 'school' ? organizationId : null;
  const collegeId = scope.type === 'college' ? organizationId : null;

  // The class and the picture are for school admins only; educator requests, including their CSV rows, stay as they were.
  const isSchoolAdmin = Boolean(schoolId && actor.roles?.includes('school_admin'));
  // Any other link is dropped, not refused: the educator CSV template, which school admins can also use, has outside links.
  const profilePicture = isSchoolAdmin && isUploadedPicture(learner.profilePicture, env, request) ? learner.profilePicture : undefined;

  // The sync only logs a missing or full class, so check it before the account exists.
  let grade = learner.grade;
  let section = learner.section;
  let academicYear: string | null = null;
  if (isSchoolAdmin && schoolId && learner.academicYear) {
    const { data: classes, error } = await activeSchoolClasses(supabaseAdmin, schoolId);
    if (error) return apiDbError(error, request);
    const [placement] = placeLearnersInSchoolClasses([learner], classes);
    const schoolClass = classes.find(c => c.id === placement.classId);
    if (!schoolClass) {
      return apiError(400, 'VALIDATION_ERROR', placement.error || 'Grade, section and academic year are required', request);
    }
    grade = schoolClass.grade;
    section = schoolClass.section;
    academicYear = normalizeAcademicYear(schoolClass.academic_year);
  }

  // NEW APPROACH: Call SSO Worker's createLearnerUser RPC
  // This creates user in SSO, syncs to Skillpassport, and queues invitation email
  try {
    if (!env.SSO_SERVICE) {
      return apiError(500, 'SSO_ERROR', 'SSO_SERVICE not configured', request);
    }

    const ssoResult = await env.SSO_SERVICE.createLearnerUser({
      email: learner.email.toLowerCase(),
      name: learner.name,
      organization_id: organizationId!,
      contact_number: learner.contactNumber,
      enrollment_number: learner.enrollmentNumber || undefined,
      metadata: {
        dateOfBirth: learner.dateOfBirth || undefined,
        gender: learner.gender || undefined,
        grade: grade || undefined,
        section: section || undefined,
        admission_academic_year: academicYear || undefined,
        guardianName: learner.guardianName || undefined,
        guardianPhone: learner.guardianPhone || undefined,
        guardianEmail: learner.guardianEmail || undefined,
        guardianRelation: learner.guardianRelation || undefined,
        profilePicture,
        roll_number: learner.rollNumber || undefined,
        category: learner.category || undefined,
        quota: learner.quota || undefined,
        address: learner.address || undefined,
        city: learner.city || undefined,
        state: learner.state || undefined,
        country: learner.country || undefined,
        pincode: learner.pincode || undefined,
        district_name: learner.district || undefined,
        bloodGroup: learner.bloodGroup || undefined,
        school_id: schoolId,
        college_id: collegeId,
        learner_type: institutionType === 'college' ? 'direct' : 'learner',
        approval_status: 'approved',
        source: `${institutionType}_admin_added`,
        addedBy: userId,
      },
    });

    if (!ssoResult.success) {
      if ((ssoResult as { errorCode?: string }).errorCode === 'SEAT_LIMIT_EXCEEDED') {
        return apiError(403, 'SEAT_LIMIT_EXCEEDED', ssoResult.error || 'Seat limit reached. Please upgrade or purchase additional seats.', request);
      }
      // SSO rejects an email that already has an account; surface it as a clear 409, not a 500.
      if (/already exists/i.test(ssoResult.error || '')) {
        return apiError(409, 'LEARNER_ALREADY_EXISTS', `A learner with email ${learner.email.toLowerCase()} already exists.`, request);
      }
      return apiError(500, 'SSO_ERROR', ssoResult.error || 'Failed to create learner in SSO', request);
    }

    if (!ssoResult.user_id) {
      return apiError(500, 'SSO_ERROR', 'SSO did not return a user ID', request);
    }

    console.log(`[handleCreateLearner] Created learner ${ssoResult.user_id} via SSO, invitation email queued`);

    // Email will be sent via learner-email-queue

    return apiSuccess({
      message: `Learner ${learner.name} created successfully. Invitation email will be sent shortly.`,
      data: {
        authUserId: ssoResult.user_id,
        learnerId: ssoResult.user_id, // SSO user ID; learner record will be created via sync queue
        email: learner.email.toLowerCase(),
        name: learner.name,
        password: ssoResult.temp_password,
        institutionType,
        schoolId,
        collegeId,
      },
    }, request);
  } catch (error) {
    console.error('[handleCreateLearner] Error calling SSO:', error);
    const errorMsg = error instanceof Error ? error.message : 'Unknown error';
    return apiError(500, 'INTERNAL_ERROR', errorMsg, request);
  }
}

/**
 * Handle admin creating a teacher
 */
export async function handleCreateTeacher(request: Request, env: PagesEnv, user: { id: string; email: string; org_id?: string }): Promise<Response> {
  const supabaseAdmin = createSupabaseAdminClient(env);

  const body = await request.json() as {
    teacher: {
      first_name: string;
      last_name: string;
      email: string;
      phone_number?: string;
      date_of_birth?: string;
      address?: string;
      qualification?: string;
      role?: string;
      designation?: string;
      department?: string;
      specialization?: string;
      experience_years?: number;
      date_of_joining?: string;
      subject_expertise?: any[]; // Can be array of strings or objects
      subjects_handled?: string[];
      // Additional personal information
      employee_id?: string;
      gender?: string;
      city?: string;
      state?: string;
      dob?: string;
      country?: string;
      pincode?: string;
    };
  };

  const { teacher } = body;

  console.log('📥 Received teacher data in API:', JSON.stringify(teacher, null, 2));

  if (!teacher || !teacher.first_name || !teacher.last_name || !teacher.email) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required fields: first_name, last_name, and email', request);
  }

  if (!validateEmail(teacher.email)) {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid email format', request);
  }

  // Get school ID via shared org resolution helper
  const resolved = await resolveUserOrganization(supabaseAdmin, {
    userId: user.id,
    email: user.email,
    orgType: 'school',
  });

  const schoolId = resolved?.organizationId || null;

  if (!schoolId) {
    return apiError(400, 'VALIDATION_ERROR', 'School ID not found', request);
  }

  // Pre-check for an existing teacher profile in the app DB (fast, friendly error).
  // The SSO worker is the source of truth for the auth user and will reject
  // duplicate emails too.
  const { data: existingTeacher } = await supabaseAdmin
    .from('school_educators')
    .select('id')
    .eq('email', teacher.email.toLowerCase())
    .maybeSingle();
  if (existingTeacher) {
    return apiError(400, 'VALIDATION_ERROR', `Teacher with email ${teacher.email} already exists`, request);
  }

  // The new teacher must join the admin's organization in the SSO DB.
  const ssoOrgId = user.org_id;
  if (!ssoOrgId) {
    return apiError(400, 'VALIDATION_ERROR', 'Admin organization not found in session', request);
  }

  // Guard: email delivery must be available before we create any account.
  // This matches the college admin staff onboarding behaviour — no account is
  // created when the email service is absent so the admin knows to retry.
  if (!env.EMAIL_SERVICE) {
    return apiError(503, 'EMAIL_UNAVAILABLE', 'Email delivery is not configured. No account was created.', request);
  }

  let loginUrl: string;
  try {
    loginUrl = facultyLoginUrl(env, request.url);
  } catch {
    return apiError(503, 'EMAIL_UNAVAILABLE', 'The application email URL is not configured correctly. No account was created.', request);
  }

  const teacherPassword = generateFacultyPassword();

  // ── Create the AUTH user in the SSO worker (never Supabase Auth) ──
  // This makes the teacher a real, active SSO member of the school's org with
  // the school_educator role, so they can log in via SSO. Access is granted
  // through the organization's subscription/seats — no personal subscription.
  if (!env.SSO_SERVICE) {
    return apiError(500, 'SSO_ERROR', 'SSO_SERVICE not configured', request);
  }

  let ssoUserId: string;
  let recovering = false;
  try {
    // A previous attempt can leave the SSO member without an app profile. Only that
    // exact state is recovered (same rules as college faculty onboarding).
    const existing = await env.SSO_SERVICE.getUserByEmail(teacher.email.toLowerCase());
    if (existing) {
      const [target, memberships, profile] = await Promise.all([
        env.SSO_SERVICE.getUserById(existing.id),
        env.SSO_SERVICE.getUserMemberships(existing.id),
        supabaseAdmin.from('school_educators').select('id').eq('user_id', existing.id).maybeSingle(),
      ]);
      const matching = memberships.memberships?.some(m => m.org_id === ssoOrgId && m.status === 'active' && (m.roles ?? [m.role]).includes('school_educator'));
      if (profile.error || profile.data || !matching || !target || target.is_blocked || !target.is_email_verified || existing.id === user.id)
        return apiError(409, 'VALIDATION_ERROR', 'This email already belongs to an account that cannot be recovered through teacher onboarding.', request);
      ssoUserId = existing.id;
      recovering = true;
    } else {
      const ssoMember = await ssoCreateMember(
        { SSO_SERVICE: env.SSO_SERVICE as unknown as Fetcher },
        {
        email: teacher.email.toLowerCase(),
        password: teacherPassword,
        role: 'school_educator',
        org_id: ssoOrgId,
      });
      if (!ssoMember?.user_id) throw new Error('SSO member creation returned invalid user_id');
      ssoUserId = ssoMember.user_id;
    }
  } catch (ssoErr) {
    return apiError(400, 'VALIDATION_ERROR', (ssoErr as Error).message || 'Failed to create teacher account', request);
  }

  try {
    // Create app-DB users profile row (FK target for school_educators).
    // Mirrors the SSO user id; this is a profile shadow, not an auth record.
    const { data: shadow, error: shadowError } = await supabaseAdmin.from('users').select('id,organizationId').eq('id', ssoUserId).maybeSingle();
    if (shadowError || (shadow?.organizationId && shadow.organizationId !== schoolId)) throw new Error('Could not safely recover the teacher profile.');
    const { error: userInsertError } = shadow ? { error: null } : await supabaseAdmin.from('users').insert({
      id: ssoUserId,
      email: teacher.email.toLowerCase(),
      firstName: teacher.first_name,
      lastName: teacher.last_name,
      organizationId: schoolId,
      isActive: true,
      metadata: {
        source: 'school_admin_added',
        schoolId,
        addedBy: user.id,
        teacherRole: teacher.role,
        entityType: 'educator',
      },
    });
    if (userInsertError) {
      throw new Error(`Failed to create user profile: ${userInsertError.message}`);
    }

    // Create school_educators record
    const educatorData = {
      user_id: ssoUserId,
      school_id: schoolId,
      email: teacher.email.toLowerCase(),
      first_name: teacher.first_name,
      last_name: teacher.last_name,
      phone_number: teacher.phone_number || null,
      dob: teacher.dob || teacher.date_of_birth || null, // Handle both field names
      address: teacher.address || null,
      qualification: teacher.qualification || null,
      designation: teacher.designation || null,
      department: teacher.department || null,
      specialization: teacher.specialization || null,
      experience_years: teacher.experience_years || null,
      date_of_joining: teacher.date_of_joining || null,
      role: teacher.role || 'subject_teacher',
      subject_expertise: teacher.subject_expertise || [],
      subjects_handled: teacher.subjects_handled || (Array.isArray(teacher.subject_expertise) ? teacher.subject_expertise.map((s: any) => typeof s === 'string' ? s : s.name) : []),
      onboarding_status: 'active',
      // Additional personal information
      employee_id: teacher.employee_id || null,
      gender: teacher.gender || null,
      city: teacher.city || null,
      state: teacher.state || null,
      country: teacher.country || null,
      pincode: teacher.pincode || null,
      // Credential delivery tracking — mirrors college_lecturers pattern
      credentials_email_status: 'sending',
      credentials_email_attempted_at: new Date().toISOString(),
      metadata: {
        created_by: user.id,
        source: 'school_admin_added',
        // temporary_password intentionally NOT stored — email delivery is authoritative
      },
    };

    console.log('📝 Inserting educator data:', JSON.stringify(educatorData, null, 2));

    const { data: teacherRecord, error: teacherError } = await supabaseAdmin
      .from('school_educators')
      .insert(educatorData)
      .select()
      .single();

    if (teacherError) {
      console.error('❌ Failed to create teacher profile:', teacherError);
      throw new Error(`Failed to create teacher profile: ${teacherError.message}`);
    }

    console.log('✅ Teacher record created successfully:', teacherRecord);

    // A recovered SSO member gets a fresh password before the credentials email.
    let canSend = true;
    if (recovering) {
      try {
        const reset = await env.SSO_SERVICE.adminResetPassword({ admin_user_id: user.id, admin_roles: ['school_admin'], admin_org_id: ssoOrgId, target_user_id: ssoUserId, new_password: teacherPassword });
        canSend = reset?.success === true;
      } catch { canSend = false; }
    }

    // Send credentials email — password is never returned to the browser.
    const teacherFullName = `${teacher.first_name} ${teacher.last_name}`;
    const emailStatus = canSend ? await sendFacultyCredentials(env, teacher.email.toLowerCase(), teacherFullName, teacherPassword, loginUrl, 'school') : 'failed';

    // Persist delivery status so the admin can see if it failed and retry.
    try {
      await supabaseAdmin
        .from('school_educators')
        .update({ credentials_email_status: emailStatus })
        .eq('id', teacherRecord.id);
    } catch {
      // Status write failure is non-fatal; the account and email attempt stand.
    }

    return apiSuccess({
      message: `Teacher ${teacherFullName} created successfully`,
      authUserId: ssoUserId,
      teacherId: teacherRecord.id,
      email: teacher.email,
      name: teacherFullName,
      role: teacher.role,
      emailStatus,
    }, request);
  } catch (error) {
    // Best-effort rollback of the app-DB profile row. The SSO member is kept and
    // recovered when the admin retries onboarding with the same email.
    if (ssoUserId) {
      await supabaseAdmin.from('users').delete().eq('id', ssoUserId);
    }
    return apiError(400, 'VALIDATION_ERROR', (error as Error).message, request);
  }
}

/**
 * Handle updating learner documents
 */
export async function handleUpdateLearnerDocuments(request: Request, env: PagesEnv, actor: AdmissionsActor): Promise<Response> {
  const supabaseAdmin = createSupabaseAdminClient(env);

  const body = await request.json() as {
    learnerId?: string;
    learnerUserId?: string;
    documents: Array<{
      name: string;
      url: string;
      size: number;
      type: string;
    }>;
  };

  const { learnerId, learnerUserId, documents } = body;

  if ((!learnerId && !learnerUserId) || (learnerId && learnerUserId)) {
    return apiError(400, 'VALIDATION_ERROR', 'Specify exactly one learnerId or learnerUserId', request);
  }

  if (!documents || !Array.isArray(documents)) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing or invalid documents array', request);
  }

  try {
    let scope;
    try { scope = await resolveAdmissionsScope(supabaseAdmin, actor); }
    catch { return apiError(403, 'FORBIDDEN', 'Unable to authorize the enrollment organization', request); }
    const gateHeaders = new Headers({ 'Content-Type': 'application/json' });
    const authorization = request.headers.get('Authorization');
    if (authorization) gateHeaders.set('Authorization', authorization);
    const gateRequest = new Request(new URL('/api/college-admin/admissions', request.url), {
      method: 'POST', headers: gateHeaders,
      body: JSON.stringify({ action: 'create-application' }),
    });
    const denied = await requireAdminRequestFeature(env, gateRequest, { ...actor, sub: actor.id, org_id: scope.organizationId });
    if (denied) return denied;
    const { data: existingLearner, error: fetchError } = await supabaseAdmin
      .from('learners').select('id, documents')
      .eq(learnerUserId ? 'user_id' : 'id', learnerUserId || learnerId)
      .eq(scope.type === 'college' ? 'college_id' : 'school_id', scope.organizationId)
      .maybeSingle();
    if (fetchError) return apiError(503, 'PROFILE_UNAVAILABLE', 'Learner projection could not be checked.', request);
    if (!existingLearner) {
      return learnerUserId
        ? apiError(409, 'LEARNER_PROJECTION_PENDING', 'The account exists, but its learner record is not ready in this institution. Do not create another account.', request)
        : apiError(404, 'NOT_FOUND', 'Learner not found in this institution', request);
    }

    // Format documents for storage
    const formattedDocuments = documents.map(doc => ({
      url: doc.url,
      name: doc.name,
      type: doc.type || 'general',
      uploadedAt: new Date().toISOString(),
      size: doc.size || 0
    }));

    // Get existing documents and merge with new ones
    const existingDocuments = existingLearner.documents || [];
    const existingUrls = new Set(existingDocuments.map((doc: { url: string }) => doc.url));
    const newDocuments = formattedDocuments.filter(doc => {
      if (existingUrls.has(doc.url)) return false;
      existingUrls.add(doc.url);
      return true;
    });
    const updatedDocuments = [...existingDocuments, ...newDocuments];

    // Update learner record with documents
    const { data: updatedLearner, error: updateError } = await supabaseAdmin
      .from('learners')
      .update({ documents: updatedDocuments })
      .eq('id', existingLearner.id).eq(scope.type === 'college' ? 'college_id' : 'school_id', scope.organizationId)
      .select('id').maybeSingle();

    if (updateError) {
      return apiError(500, 'INTERNAL_ERROR', `Failed to update learner documents: ${updateError.message}`, request);
    }

    if (!updatedLearner) return apiError(409, 'LEARNER_CHANGED', 'The learner record changed before its documents could be linked.', request);

    return apiSuccess({
      message: `Successfully updated learner documents`,
      data: {
        learnerId: existingLearner.id,
        documentsCount: formattedDocuments.length,
        totalDocuments: updatedDocuments.length
      }
    }, request);
  } catch (error) {
    return apiError(500, 'INTERNAL_ERROR', (error as Error).message, request);
  }
}

/**
 * Handle college admin creating a staff member
 * Supports roles: College Admin, HoD, Faculty, Lecturer, Exam Cell, Finance Admin, Placement Officer
 */
export async function handleCreateCollegeStaff(request: Request, env: PagesEnv, user: { id: string; email: string; org_id?: string }): Promise<Response> {
  const supabaseAdmin = createSupabaseAdminClient(env);

  const body = await request.json() as {
    staff: {
      name: string;
      email: string;
      phone?: string;
      roles: string[];
      employee_id?: string;
      department_id?: string;
      specialization?: string;
      qualification?: string;
      experience_years?: number;
    };
    collegeId?: string;
  };

  const { staff, collegeId: requestCollegeId } = body;

  if (!staff || !staff.name || !staff.email) {
    return apiError(400, 'VALIDATION_ERROR', 'Missing required fields: name and email', request);
  }

  if (!staff.roles || staff.roles.length === 0) {
    return apiError(400, 'VALIDATION_ERROR', 'At least one role must be selected', request);
  }

  if (!validateEmail(staff.email)) {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid email format', request);
  }

  // ── Resolve the APP-DB college id (organizations row) ──
  // This is the FK target for college_lecturers.collegeId. It is distinct from
  // the SSO org id used for membership below.
  let collegeId: string;
  let ssoOrgId: string;
  try {
    const scope = await requireFacultyAdmin(env, supabaseAdmin, user);
    collegeId = scope.collegeId;
    ssoOrgId = scope.ssoOrgId;
    if (requestCollegeId && requestCollegeId !== collegeId)
      return apiError(403, 'FORBIDDEN', 'You can only add faculty to your college.', request);
  } catch (error) {
    return apiError(error instanceof FacultyCredentialsError ? error.status : 503, 'FORBIDDEN', 'Active college administrator access is required.', request);
  }
  if (!env.EMAIL_SERVICE)
    return apiError(503, 'EMAIL_UNAVAILABLE', 'Email delivery is not configured. No account was created.', request);

  // Pre-check for an existing staff profile in the app DB (fast, friendly error).
  // The SSO worker is the source of truth for the auth user and rejects
  // duplicate emails too.
  const { data: existingLecturer, error: existingLecturerError } = await supabaseAdmin
    .from('college_lecturers')
    .select('id')
    .eq('metadata->>email', staff.email.toLowerCase())
    .maybeSingle();
  if (existingLecturerError) return apiError(503, 'PROFILE_LOOKUP_FAILED', 'Could not check existing faculty. Please retry.', request);
  if (existingLecturer) {
    return apiError(400, 'VALIDATION_ERROR', `Staff member with email ${staff.email} already exists`, request);
  }

  let loginUrl: string;
  try { loginUrl = facultyLoginUrl(env, request.url); } catch {
    return apiError(503, 'EMAIL_UNAVAILABLE', 'The application email URL is not configured correctly. No account was created.', request);
  }
  const staffPassword = generateFacultyPassword();
  const { firstName, lastName } = splitName(staff.name);

  // Map the selected UI role to the app-DB internal role string.
  const roleMap: Record<string, string> = {
    'College Admin': 'college_admin',
    'HoD': 'hod',
    'Faculty': 'faculty',
    'Lecturer': 'lecturer',
    'Exam Cell': 'exam_cell',
    'Finance Admin': 'finance_admin',
    'Placement Officer': 'placement_officer',
  };
  const primaryRole = roleMap[staff.roles[0]] || 'faculty';

  // SSO role must be a valid name in the SSO roles table. A College Admin staff
  // member maps to college_admin; all other college staff map to college_educator.
  const ssoRole = primaryRole === 'college_admin' ? 'college_admin' : 'college_educator';

  // ── Create the AUTH user in the SSO worker (never Supabase Auth) ──
  // Makes the staff a real, active SSO member of the college's org. Access is
  // granted through the organization's subscription/seats — no personal sub.
  let ssoUserId: string;
  let recovering = false;
  try {
    const existing = await env.SSO_SERVICE!.getUserByEmail(staff.email.toLowerCase());
    if (existing) {
      const [target, memberships, profile] = await Promise.all([
        env.SSO_SERVICE!.getUserById(existing.id),
        env.SSO_SERVICE!.getUserMemberships(existing.id),
        supabaseAdmin.from('college_lecturers').select('id').eq('user_id', existing.id).maybeSingle(),
      ]);
      const matching = memberships.memberships?.some(m => m.org_id === ssoOrgId && m.status === 'active' && (m.roles ?? [m.role]).includes(ssoRole));
      if (profile.error || profile.data || !matching || !target || target.is_blocked || !target.is_email_verified || existing.id === user.id)
        return apiError(409, 'VALIDATION_ERROR', 'This email already belongs to an account that cannot be recovered through faculty onboarding.', request);
      ssoUserId = existing.id;
      recovering = true;
    } else {
      const ssoMember = await ssoCreateMember(env as unknown as { SSO_SERVICE: Fetcher }, {
        email: staff.email.toLowerCase(), password: staffPassword, role: ssoRole, org_id: ssoOrgId,
      });
      if (!ssoMember?.user_id) throw new Error('SSO member creation returned invalid user_id');
      ssoUserId = ssoMember.user_id;
    }
  } catch (ssoErr) {
    return apiError(400, 'VALIDATION_ERROR', (ssoErr as Error).message || 'Failed to create staff account', request);
  }

  try {
    // Create app-DB users profile row (FK target). Mirrors the SSO user id;
    // this is a profile shadow, not an auth record. users.role is the
    // user_role enum (college_admin | college_educator); the fine-grained staff
    // role (faculty/hod/lecturer/...) is preserved in metadata.
    const { data: shadow, error: shadowError } = await supabaseAdmin.from('users').select('id,organizationId').eq('id', ssoUserId).maybeSingle();
    if (shadowError || (shadow?.organizationId && shadow.organizationId !== collegeId)) throw new Error('Could not safely recover the faculty profile.');
    const { error: userInsertError } = shadow ? { error: null } : await supabaseAdmin.from('users').insert({
      id: ssoUserId,
      email: staff.email.toLowerCase(),
      firstName,
      lastName,
      organizationId: collegeId,
      isActive: true,
      metadata: {
        source: 'college_admin_added',
        collegeId,
        addedBy: user.id,
        staffRole: primaryRole,
        roles: staff.roles,
        fullName: staff.name,
        entityType: 'college_staff',
      },
    });

    if (userInsertError) {
      throw new Error(`Failed to create user profile: ${userInsertError.message}`);
    }

    // Create college_lecturers record (snake_case user_id; other columns are
    // camelCase per the table schema).
    const { data: staffRecord, error: staffError } = await supabaseAdmin
      .from('college_lecturers')
      .insert({
        user_id: ssoUserId,
        collegeId: collegeId,
        employeeId: staff.employee_id || null,
        department: staff.department_id || null,
        specialization: staff.specialization || null,
        qualification: staff.qualification || null,
        experienceYears: staff.experience_years || null,
        accountStatus: 'active',
        first_name: firstName,
        last_name: lastName,
        email: staff.email.toLowerCase(),
        phone: staff.phone || null,
        credentials_email_status: 'sending',
        credentials_email_attempted_at: new Date().toISOString(),
        metadata: {
          first_name: firstName,
          last_name: lastName,
          email: staff.email.toLowerCase(),
          phone: staff.phone || null,
          role: primaryRole,
          roles: staff.roles,
          created_by: user.email,
        },
      })
      .select()
      .single();

    if (staffError) {
      throw new Error(`Failed to create staff profile: ${staffError.message}`);
    }

    let canSend = true;
    if (recovering) {
      try {
        const reset = await env.SSO_SERVICE!.adminResetPassword({ admin_user_id: user.id, admin_roles: ['college_admin'], admin_org_id: ssoOrgId, target_user_id: ssoUserId, new_password: staffPassword });
        canSend = reset?.success === true;
      } catch { canSend = false; }
    }
    const emailStatus = canSend ? await sendFacultyCredentials(env, staff.email.toLowerCase(), staff.name, staffPassword, loginUrl, 'college') : 'failed';
    const statusSaved = await recordCredentialStatus(supabaseAdmin, staffRecord.id, emailStatus);
    // Never return the password to the browser.
    return apiSuccess({
      message: `Staff member ${staff.name} created successfully`,
      authUserId: ssoUserId,
      staffId: staffRecord.id,
      email: staff.email,
      name: staff.name,
      roles: staff.roles,
      emailStatus,
      statusSaved,
      collegeId,
    }, request);
  } catch (error) {
    // Preserve the SSO identity and any saved shadow profile so a retry can finish.
    return apiError(503, 'PROFILE_SAVE_FAILED', 'The account could not be fully saved. Retry onboarding with the same email to finish creating the faculty profile.', request);
  }
}
