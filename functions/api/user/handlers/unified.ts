/**
 * Unified Signup Handler for User API (SSO-compatible)
 * 
 * Creates the application profile (public.users + role-specific record)
 * for a user who has already been created in the SSO system.
 * 
 * The SSO user ID is passed in the request body as `userId`.
 * Authentication is handled by the SSO JWT (via withAuth middleware or ssoClient.fetch).
 */

import { createSupabaseAdminClient } from '../../../lib/supabase';
import { getShadowRoles, pickPrimaryRole } from '../../../lib/user-roles';
import { apiSuccess, apiError } from '../../../lib/response';
import type { PagesEnv } from '../../../lib/types';
import type { UnifiedSignupRequest } from '../types';
import { sendWelcomeEmail } from '../utils/email';
import { apiLogger } from '../../../lib/logger';
import {
  capitalizeFirstLetter,
  validateEmail,
} from '../utils/helpers';

/**
 * Handle unified signup for all user types (SSO-compatible).
 * 
 * Expects the SSO user to already exist. Creates:
 * 1. public.users record (app profile)
 * 2. Role-specific record (learners, school_educators, recruiters, etc.)
 * 
 * The `userId` field in the request body is the SSO user ID (from ssoClient.signup/signupMember).
 * The `authenticatedUserId` is extracted from the JWT via withAuth middleware.
 */
export async function handleUnifiedSignup(
  request: Request,
  env: PagesEnv,
  authenticatedUserId?: string,
  options: { sendWelcomeEmail?: boolean } = {},
): Promise<Response> {
  const supabaseAdmin = createSupabaseAdminClient(env);

  try {
    const body = (await request.json()) as UnifiedSignupRequest & { userId?: string };

    // Validate required fields
    if (!body.email || !body.firstName || !body.lastName || !body.role) {
      return apiError(400, 'VALIDATION_ERROR', 'Missing required fields: email, firstName, lastName, role', request);
    }

    if (!body.userId) {
      return apiError(400, 'VALIDATION_ERROR', 'Missing userId. The SSO user must be created first.', request);
    }

    // Security: validate that the JWT sub matches the claimed userId
    if (authenticatedUserId && body.userId !== authenticatedUserId) {
      return apiError(403, 'USER_ID_MISMATCH', 'Authenticated user does not match the claimed userId', request);
    }

    if (!validateEmail(body.email)) {
      return apiError(400, 'VALIDATION_ERROR', 'Invalid email format', request);
    }

    const email = body.email.trim().toLowerCase();
    const firstName = capitalizeFirstLetter(body.firstName);
    const lastName = capitalizeFirstLetter(body.lastName);
    const fullName = `${firstName} ${lastName}`.trim();
    const userId = body.userId;

    // Check if profile already exists by SSO user ID (idempotency)
    const { data: existingUser, error: profileLookupError } = await supabaseAdmin
      .from('users')
      .select('id, metadata')
      .eq('id', userId)
      .maybeSingle();
    if (profileLookupError) throw new Error('Unable to verify profile synchronization. Please retry.');

    async function completeExistingProfile(existingUser: { id: string; role?: string | null; metadata?: Record<string, unknown> | null }): Promise<Response> {
      if (body.role === 'learner' && existingUser.metadata?.subscription_selection_required === undefined) {
        const { error } = await supabaseAdmin.from('users').update({
          metadata: { ...existingUser.metadata, subscription_selection_required: true },
        }).eq('id', userId);
        if (error) throw new Error('Unable to initialize plan selection');
      }
      if (body.referralCode) {
        const { data: existingMetadataRow } = await supabaseAdmin
          .from('users')
          .select('metadata')
          .eq('id', userId)
          .maybeSingle();
        await supabaseAdmin
          .from('users')
          .update({
            metadata: {
              ...((existingMetadataRow?.metadata || {}) as Record<string, unknown>),
              referralCode: body.referralCode,
            },
            updatedAt: new Date().toISOString(),
          })
          .eq('id', userId);
      }

      // Profile exists, but we must verify the role-specific record exists
      // because previous failed signups might have left the users record orphaned.
      let roleExists = false;
      const checkRole = pickPrimaryRole(await getShadowRoles(supabaseAdmin, userId).catch(() => [])) || body.role;
      let roleTable = null;

      if (checkRole === 'learner') roleTable = 'learners';
      else if (checkRole === 'recruiter') roleTable = 'recruiters';

      if (roleTable) {
        const { data: existingRoleRec } = await supabaseAdmin
          .from(roleTable)
          .select('user_id')
          .eq('user_id', userId)
          .maybeSingle();
        roleExists = !!existingRoleRec;
      } else {
        // Admin or educator roles that don't need a self-signup table record
        roleExists = true;
      }

      if (roleExists) {
        return apiSuccess(
          { message: 'Profile already exists', data: { userId } },
          request
        );
      } else {
        // Repair missing role record
        console.log(`[Signup] Repairing missing ${checkRole} record for existing user ${userId}`);
        try {
          await createRoleSpecificRecord(supabaseAdmin, userId, email, fullName, body);
        } catch (repairError) {
          console.error('Failed to repair missing role record:', repairError);
          throw repairError;
        }

        return apiSuccess(
          { message: 'Profile role record repaired successfully', data: { userId } },
          request
        );
      }
    }

    if (existingUser) return completeExistingProfile(existingUser);

    // Email alone is not authority to delete or reassign an existing identity.
    const { data: existingByEmail, error: emailLookupError } = await supabaseAdmin
      .from('users').select('id, metadata').eq('email', email).maybeSingle();
    if (emailLookupError) throw new Error('Unable to verify the existing profile. Please retry.');
    if (existingByEmail) {
      if (existingByEmail.id === userId) return completeExistingProfile(existingByEmail);
      return apiError(409, 'PROFILE_IDENTITY_CONFLICT', 'This email is linked to another application account. Please contact support to reconcile it; your SSO account has been preserved.', request);
    }

    try {
      // 1. Create public.users record (app profile)
      const { error: userError } = await supabaseAdmin.from('users').insert({
        id: userId,
        email,
        firstName,
        lastName,
        isActive: true,
        phone: body.phone || null,
        organizationId: null,
        metadata: {
          fullName,
          dateOfBirth: body.dateOfBirth,
          country: body.country,
          state: body.state,
          city: body.city,
          preferredLanguage: body.preferredLanguage,
          referralCode: body.referralCode,
          registrationDate: new Date().toISOString(),
          source: 'sso_signup',
          ...(body.role === 'learner' ? { subscription_selection_required: true } : {}),
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      if (userError) {
        if (userError.code === '23505') {
          // Sync or a parallel signup request can win after both existence reads.
          const { data: winner, error: winnerError } = await supabaseAdmin.from('users')
            .select('id, metadata, email').eq('id', userId).maybeSingle();
          if (winnerError) throw new Error('Unable to verify profile synchronization. Please retry.');
          if (winner && winner.email?.trim().toLowerCase() === email) return completeExistingProfile(winner);
          return apiError(409, 'PROFILE_IDENTITY_CONFLICT', 'A profile with these details already exists. Your account is preserved; please retry or contact support.', request);
        }
        throw new Error(`Failed to create user record: ${userError.message}`);
      }

      // 2. Create role-specific record
      try {
        await createRoleSpecificRecord(supabaseAdmin, userId, email, fullName, body);
      } catch (roleError) {
        // Preserve the committed profile; a retry repairs its missing role record.
        throw roleError;
      }

      // 4. Send welcome email
      const baseUrl = new URL(request.url).origin;
      const welcomeSkipped = options.sendWelcomeEmail === false;
      let emailSent = !welcomeSkipped;
      try {
        if (!welcomeSkipped) {
          await sendWelcomeEmail(env, baseUrl, email, fullName, body.role, '');
        }
      } catch (emailError) {
        emailSent = false;
        apiLogger.error('Welcome email failed', emailError as Error);
      }

      return apiSuccess({
        message: 'Account created successfully!',
        data: {
          userId,
          email,
          name: fullName,
          role: body.role,
          emailSent: emailSent
        },
        ...(emailSent || welcomeSkipped ? {} : {
          warning: 'Account created but welcome email could not be sent. Please check your email or contact support.'
        })
      }, request);
    } catch (error) {
      // Profile creation failed — SSO user still exists but has no app profile.
      // The frontend should handle this gracefully (retry or show error).
      console.error('Profile creation error:', error);
      throw error;
    }
  } catch (error) {
    console.error('Unified signup error:', error);
    return apiError(500, 'INTERNAL_ERROR', error instanceof Error ? error.message : 'Failed to create profile', request);
  }
}

/**
 * Create role-specific record based on user role
 * Note: Educator records are NOT created during self-signup because they require a school_id
 * Educators will have their records created when they join an organization or are onboarded by an admin
 */
async function createRoleSpecificRecord(
  supabaseAdmin: any,
  userId: string,
  email: string,
  fullName: string,
  body: UnifiedSignupRequest
): Promise<void> {
  const { role, phone, dateOfBirth } = body;

  switch (role) {
    case 'learner': {
      const { error } = await supabaseAdmin.from('learners').insert({
        user_id: userId,
        name: fullName,
        email,
        contact_number: phone,
        date_of_birth: dateOfBirth || null,
        approval_status: 'approved', // Auto-approve learners
      });
      if (error) {
        throw new Error(`Failed to create learner record: ${error.message}`);
      }
      break;
    }

    // Educator records require school_id/college_id which is not available during self-signup
    // These records will be created when:
    // 1. Admin onboards the educator via TeacherOnboarding/FacultyOnboarding
    // 2. Educator joins an organization via OrganizationSetup
    case 'school_educator':
    case 'college_educator':
      // No record created - will be created when educator joins an organization
      console.log(`Educator signup: ${role} - record will be created when joining organization`);
      break;

    case 'recruiter':
    case 'company_admin': {
      const { error } = await supabaseAdmin.from('recruiters').insert({
        user_id: userId,
        name: fullName,
        email,
        phone,
        verificationstatus: 'pending',
        isactive: true,
      });
      if (error) {
        throw new Error(`Failed to create recruiter record: ${error.message}`);
      }
      break;
    }

    // Admin roles don't need additional records - they create organizations later
    case 'school_admin':
    case 'college_admin':
    case 'university_admin':
      // No additional record needed - organization will be created via OrganizationSetup
      break;

    default:
      console.warn(`Unknown role: ${role}, no role-specific record created`);
  }
}
