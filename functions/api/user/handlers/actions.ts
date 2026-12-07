import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../../lib/types';
import { getContextUser, withAuth, withAuthAllowUnverified } from '../../../lib/auth';
import { apiDbError, apiError, apiSuccess } from '../../../lib/response';
import { resolveSchoolRole } from '../../../lib/schoolRole';
import { getServiceClient } from '../../../lib/supabase';

export const onRequestPostUnverified = withAuthAllowUnverified(async (context: AuthenticatedContext) => {
  const user = getContextUser(context);
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  let body: Record<string, any>;
  try { body = await context.request.json() as any; } catch { return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON', context.request); }

  const { action, ...params } = body;
  if (!action) return apiError(400, 'VALIDATION_ERROR', 'Missing action', context.request);

  const startTime = Date.now();

  try {
    switch (action) {

      case 'createUserProfile': {
        const { id, email, firstName, lastName, phone, role } = params;
        console.log('[createUserProfile] Called with:', { id, email, firstName, lastName, role });

        if (!id || !email) return apiError(400, 'VALIDATION_ERROR', 'Missing id or email', context.request, { startTime });

        const { data, error } = await supabase.from('users').upsert({
          id, email, firstName, lastName, phone: phone || null, role: role || 'recruiter',
        }).select().single();

        if (error) {
          console.error('[createUserProfile] Failed to create user:', error);
          return apiDbError(error, context.request, { startTime });
        }

        console.log('[createUserProfile] User created:', { id, email, role });

        // 🔧 FIX: Create OR UPDATE recruiter record if role is recruiter or company_admin
        if (role === 'recruiter' || role === 'company_admin') {
          console.log('[createUserProfile] Creating/updating recruiter record for:', { id, email, firstName, lastName });
          const fullName = `${firstName || ''} ${lastName || ''}`.trim() || email;

          // Check if recruiter record exists by email
          const { data: existingRecruiter } = await supabase
            .from('recruiters')
            .select('id, user_id')
            .eq('email', email)
            .maybeSingle();

          if (existingRecruiter) {
            // Update existing recruiter record with new user_id
            console.log('[createUserProfile] Updating existing recruiter record:', {
              recruiterId: existingRecruiter.id,
              oldUserId: existingRecruiter.user_id,
              newUserId: id
            });

            const { error: updateError } = await supabase
              .from('recruiters')
              .update({
                user_id: id, // Update to SSO user_id
                name: fullName,
                phone: phone || null,
                updatedat: new Date().toISOString(),
              })
              .eq('id', existingRecruiter.id);

            if (updateError) {
              console.error('[createUserProfile] ❌ Failed to update recruiter record:', updateError);
            } else {
              console.log('[createUserProfile] ✓ Recruiter record updated successfully');
            }
          } else {
            // Create new recruiter record
            const { data: recruiterData, error: recruiterError } = await supabase.from('recruiters').insert({
              user_id: id,
              name: fullName,
              email: email,
              phone: phone || null,
              verificationstatus: 'approved',
              isactive: true,
              createdat: new Date().toISOString(),
              updatedat: new Date().toISOString(),
            }).select().single();

            if (recruiterError) {
              console.error('[createUserProfile] ❌ Failed to create recruiter record:', {
                error: recruiterError,
                code: recruiterError.code,
                message: recruiterError.message,
                details: recruiterError.details
              });
            } else {
              console.log('[createUserProfile] ✓ Recruiter record created successfully:', {
                recruiterId: recruiterData?.id,
                userId: id,
                email: email,
                name: fullName
              });
            }
          }
        } else {
          console.log('[createUserProfile] Not creating recruiter record - role is:', role);
        }

        return apiSuccess(data, context.request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request, { startTime });
    }
  } catch (error: any) {
    console.error(`[user/actions] action=${action}:`, error?.message || error);
    return apiDbError(error, context.request, { startTime });
  }
});

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const user = getContextUser(context);
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  let body: Record<string, any>;
  try { body = await context.request.json() as any; } catch { return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON', context.request); }

  const { action, ...params } = body;
  if (!action) return apiError(400, 'VALIDATION_ERROR', 'Missing action', context.request);

  const startTime = Date.now();

  try {
    switch (action) {

      case 'add-document': {
        const { p_user_id, p_document_type, p_document_name, p_document_url, p_file_size, p_file_type } = params;
        if (!p_user_id || !p_document_type || !p_document_name || !p_document_url) {
          return apiError(400, 'VALIDATION_ERROR', 'Missing required document fields', context.request, { startTime });
        }
        const { data, error } = await supabase.rpc('add_user_document', {
          p_user_id, p_document_type, p_document_name, p_document_url, p_file_size, p_file_type,
        });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ document: data }, context.request, { startTime });
      }

      case 'verify-document': {
        const { documentId, verification_status, verified_at, verified_by, rejection_reason } = params;
        if (!documentId || !verification_status) {
          return apiError(400, 'VALIDATION_ERROR', 'Missing documentId or verification_status', context.request, { startTime });
        }
        const updateData: any = { verification_status, verified_at, verified_by };
        if (verification_status === 'rejected' && rejection_reason) {
          updateData.rejection_reason = rejection_reason;
        }
        const { error } = await supabase.from('user_documents').update(updateData).eq('id', documentId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ verified: true }, context.request, { startTime });
      }

      case 'create-bulk-import': {
        const { imported_by, file_name, file_url } = params;
        if (!imported_by || !file_name || !file_url) {
          return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request, { startTime });
        }
        const { data, error } = await supabase.from('user_bulk_imports').insert({
          imported_by, file_name, file_url, status: 'pending',
        }).select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'get-bulk-import-status': {
        const { importId } = params;
        if (!importId) return apiError(400, 'VALIDATION_ERROR', 'Missing importId', context.request, { startTime });
        const { data, error } = await supabase.from('user_bulk_imports').select('*').eq('id', importId).single();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'get-current-user-role': {
        // TODO(§7.5/7.10 frontend-resolver reconciliation): lookup endpoint returning
        // `users.role` by arbitrary userId — NOT an in-handler authz decision; deferred.
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const { data, error } = await supabase.from('users').select('role').eq('id', userId).single();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        return apiSuccess({ role: data?.role || null }, context.request, { startTime });
      }

      case 'get-permissions': {
        // SCHOOL-INTERNAL permission lookup — routed through `resolveSchoolRole`
        // (task 12.2/19, bugfix §8.5). The permission `role_code` is now resolved for the
        // CURRENT authenticated user instead of read from the shadow `users.role` column
        // (which P4 drops): for SSO roles that are themselves permission codes
        // (school_admin / college_admin / college_educator / school_educator) it comes
        // straight from the verified JWT — the SAME value `users.role` carried for synced
        // users; for genuinely school-internal sub-roles (principal / it_admin /
        // class_teacher / …) it comes from `school_educators` (the chosen source per the
        // decision record). The resolved code feeds the
        // `college_role_module_permissions.role_code` join — P4 task 20 re-typed this lookup
        // off the legacy `role_type` (`user_role` enum) column onto the app-owned
        // `role_code` FK (→ `school_internal_roles.code`). This query is correct once the
        // P4 Expand (20.1) + backfill (20.2) are applied; the school_internal_roles seed
        // (17.2/20.3) now includes college_admin/college_educator/school_educator so EVERY
        // value resolveSchoolRole can return is a valid role_code (behavior preserved vs the
        // old role_type query — same role → same permission set).
        //
        // NOT an authorization decision (Property 7 / FC-10) — purely which feature-permission
        // set applies. `null` (no role found) → empty permissions, matching the legacy
        // `!userData?.role` branch; NO subject_teacher default is introduced.
        //
        // `userId` is still required for API-contract stability; resolution uses the
        // authenticated user. The only caller (`permissionService.getUserPermissions`)
        // passes the current user's own id, so this preserves behavior while removing the
        // client-supplied-identity trust on the resolution path (spec §7.5/7.10 direction).
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const roleCode = await resolveSchoolRole(supabase, user);
        if (!roleCode) return apiSuccess({ permissions: {} }, context.request, { startTime });
        const { data: permissionsData, error: permError } = await supabase
          .from('college_role_module_permissions')
          .select(`college_setting_modules(module_name), college_setting_permissions(permission_name)`)
          .eq('role_code', roleCode);
        if (permError) return apiDbError(permError, context.request, { startTime });
        const permissions: Record<string, string[]> = {};
        (permissionsData || []).forEach((item: any) => {
          const mod = item.college_setting_modules?.module_name;
          const perm = item.college_setting_permissions?.permission_name;
          if (mod && perm) {
            if (!permissions[mod]) permissions[mod] = [];
            permissions[mod].push(perm);
          }
        });
        return apiSuccess({ permissions }, context.request, { startTime });
      }

      case 'get-current-user-school-role': {
        // CURRENT-USER, JWT-BACKED school-internal role resolution (task 13.1).
        //
        // Feeds the UX-only `useUserRole` hook (advisory display only — real
        // authorization is enforced by the Functions guards). Resolves the
        // AUTHENTICATED user's school-internal role via `resolveSchoolRole`
        // (the same resolveSchoolRole-backed path `get-permissions` uses):
        //   - SSO roles that ARE permission codes (school_admin / college_admin /
        //     college_educator / school_educator) come straight from the verified
        //     JWT — no DB read.
        //   - genuinely school-internal sub-roles (principal / it_admin /
        //     class_teacher / …) come from `school_educators` for THIS user.
        //
        // Takes NO email / userId / URL param — identity is the authenticated
        // user only (`getContextUser(context)`), eliminating the client-supplied
        // identity + URL-inference anti-patterns the legacy frontend resolver used.
        //
        // NOT an authorization decision (Property 7 / FC-10). `null` simply means
        // "no school-internal role found" → the caller renders LEAST privilege;
        // there is NO `subject_teacher` / `school_admin` default.
        const roleCode = await resolveSchoolRole(supabase, user);
        return apiSuccess({ role: roleCode }, context.request, { startTime });
      }

      case 'get-user-settings': {
        const { userId } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        let { data, error } = await supabase.from('user_settings').select('*').eq('user_id', userId).maybeSingle();
        if (error && error.code !== 'PGRST116') return apiDbError(error, context.request, { startTime });
        if (!data) {
          const defaultSettings = {
            user_id: userId,
            notification_preferences: {
              emailNotifications: true, applicationUpdates: true, newOpportunities: true,
              recruitingMessages: true, weeklyDigest: false, monthlyReport: false,
            },
            privacy_settings: {
              profileVisibility: 'public', showEmail: false, showPhone: false,
              showLocation: true, allowRecruiterContact: true, showInTalentPool: true,
            },
            ui_preferences: {},
            communication_preferences: {},
          };
          const { data: newData, error: createError } = await supabase.from('user_settings').insert(defaultSettings).select().single();
          if (createError) return apiDbError(createError, context.request, { startTime });
          data = newData;
        }
        return apiSuccess(data, context.request, { startTime });
      }

      case 'update-user-settings': {
        const { userId, settings } = params;
        if (!userId || !settings) return apiError(400, 'VALIDATION_ERROR', 'Missing userId or settings', context.request, { startTime });
        const { data, error } = await supabase.from('user_settings').update({
          ...settings, updated_at: new Date().toISOString(), updated_by: userId,
        }).eq('user_id', userId).select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'get-learner-by-email': {
        const { email } = params;
        if (!email) return apiError(400, 'VALIDATION_ERROR', 'Missing email', context.request, { startTime });
        const { data, error } = await supabase.from('learners').select('id, profile').eq('profile->>email', email).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ learner: data }, context.request, { startTime });
      }

      case 'get-learner-name': {
        const { id, email } = params;
        if (!id && !email) return apiError(400, 'VALIDATION_ERROR', 'Missing id or email', context.request, { startTime });

        let learnerQuery = supabase.from('learners').select('name');
        if (id) learnerQuery = learnerQuery.eq('user_id', id);
        else learnerQuery = learnerQuery.eq('email', email);

        const { data: learnerData, error: learnerError } = await learnerQuery.maybeSingle();
        if (learnerError && learnerError.code !== 'PGRST116') return apiDbError(learnerError, context.request, { startTime });

        if (learnerData?.name) {
          return apiSuccess({ name: learnerData.name }, context.request, { startTime });
        }

        // Fallback: try users table firstName + lastName
        if (id) {
          const { data: userData, error: userError } = await supabase
            .from('users')
            .select('"firstName", "lastName"')
            .eq('id', id)
            .maybeSingle();
          if (userError && userError.code !== 'PGRST116') return apiDbError(userError, context.request, { startTime });
          if (userData?.firstName || userData?.lastName) {
            const fullName = [userData.firstName, userData.lastName].filter(Boolean).join(' ');
            return apiSuccess({ name: fullName || null }, context.request, { startTime });
          }
        }

        return apiSuccess({ name: null }, context.request, { startTime });
      }

      case 'get-learner-data': {
        /**
         * Fetch learner type, educator type, college/school name, and course initiative for certificate generation
         * Used to determine which certificate template to use (learner vs educator vs 100k initiative)
         * 
         * Request: { action: 'get-learner-data', learnerId: 'uuid', courseId: 'uuid' }
         * Response: { 
         *   success: true, 
         *   data: { 
         *     learner_type: string, 
         *     educator_type: string | null, // From event_registrations metadata or learner_type
         *     college_school_name: string,
         *     event_code: string | null, // From course metadata or event_registrations
         *     event_id: string | null // e.g. EVT-RM-EDU100-2026-002, EVT-RM-LRN100-2026-001
         *   } 
         * }
         */
        const { learnerId, courseId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });

        try {
          // Query learners table for learner_type and college_school_name (match id or user_id)
          const { data: learnerData, error: learnerError } = await supabase
            .from('learners')
            .select('id, user_id, email, learner_type, college_school_name')
            .or(`id.eq.${learnerId},user_id.eq.${learnerId}`)
            .maybeSingle();

          // Handle learner database errors (excluding not found)
          if (learnerError && learnerError.code !== 'PGRST116') {
            console.error('[user/actions] get-learner-data: Learner database error', {
              error: learnerError.message,
              code: learnerError.code,
              learnerId
            });
            return apiDbError(learnerError, context.request, { startTime });
          }

          // Query course metadata for initiative (e.g., '100k_learners', '100k_educators')
          let eventCode: string | null = null;

          if (courseId) {
            const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(courseId);
            const courseQuery = isUuid
              ? supabase.from('courses').select('metadata').eq('course_id', courseId).maybeSingle()
              : supabase.from('courses').select('metadata').eq('code', courseId).maybeSingle();

            const { data: courseData, error: courseError } = await courseQuery;

            // Handle course database errors (excluding not found)
            if (courseError && courseError.code !== 'PGRST116') {
              console.error('[user/actions] get-learner-data: Course database error', {
                error: courseError.message,
                code: courseError.code,
                courseId
              });
              // Don't fail the request - just log and continue with null event_code
            } else if (courseData?.metadata) {
              // Extract initiative from course metadata
              eventCode = (courseData.metadata as any)?.initiative || null;
            }
          }

          // STRICT: When courseId is provided for a standard course (no initiative / eventCode),
          // this is strictly a normal course. DO NOT query event_registrations or fall back to educator/initiative personas!
          if (courseId && !eventCode) {
            return apiSuccess({
              learner_type: 'learner',
              educator_type: null,
              profile_title: null,
              profile_description: null,
              college_school_name: learnerData?.college_school_name || null,
              event_code: null,
              event_id: null
            }, context.request, { startTime });
          }

          // Query event_registrations to extract educator_type, learner_type, or event_id/event_code
          let educatorType: string | null = null;
          let regLearnerType: string | null = null;
          let profileTitle: string | null = null;
          let profileDescription: string | null = null;
          let eventId: string | null = null;
          let matchedInstitutionName: string | null = null;

          const isUuidLearnerId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(learnerId);
          const userGuid = learnerData?.user_id || (isUuidLearnerId ? learnerId : null);
          const userEmail = learnerData?.email || null;

          try {
            const regConditions: string[] = [];
            if (userGuid) regConditions.push(`user_id.eq.${userGuid}`);
            if (userEmail) regConditions.push(`email.eq.${userEmail}`);

            if (regConditions.length > 0) {
              const { data: regList, error: regError } = await supabase
                .from('event_registrations')
                .select('event_id, metadata, role_type, institution_name')
                .or(regConditions.join(','))
                .order('created_at', { ascending: false });

              if (!regError && regList && regList.length > 0) {
                // Find matching registration: when courseId is provided, ONLY match registrations
                // for the course's specific event/initiative. A standard course (eventCode === null)
                // must never adopt an eventCode or discovery persona from an unrelated event registration.
                const matchedReg = eventCode
                  ? regList.find((r: any) =>
                    r.metadata?.event_code === eventCode ||
                    (eventCode === '100k_educators' && (r.event_id === 'EVT-RM-EDU100-2026-002' || r.event_id?.includes('EDU100') || r.role_type === 'educator')) ||
                    (eventCode === '100k_learners' && (r.event_id === 'EVT-RM-LRN100-2026-001' || r.event_id?.includes('LRN100')))
                  )
                  : (!courseId ? regList[0] : null);

                if (matchedReg) {
                  eventId = matchedReg.event_id || null;
                  matchedInstitutionName = matchedReg.institution_name || null;
                  const regMeta = (matchedReg.metadata as any) || {};
                  const eventData = regMeta.event_data || {};
                  educatorType = eventData.educator_type || regMeta.educator_type || (matchedReg as any).role_details?.educator_type || null;
                  regLearnerType = eventData.learner_type || regMeta.learner_type || null;
                  profileTitle = eventData.profile_title || regMeta.profile_title || null;
                  profileDescription = eventData.profile_description || eventData.description || regMeta.profile_description || regMeta.description || null;
                  // Only infer eventCode from registration if no courseId was specified in the request
                  if (!courseId) {
                    if (regMeta?.event_code) {
                      eventCode = regMeta.event_code;
                    } else if (matchedReg.event_id === 'EVT-RM-EDU100-2026-002') {
                      eventCode = '100k_educators';
                    } else if (matchedReg.event_id === 'EVT-RM-LRN100-2026-001') {
                      eventCode = '100k_learners';
                    }
                  }
                }
              }
            }
          } catch (regErr: any) {
            console.warn('[user/actions] get-learner-data: event_registrations query error', regErr?.message || regErr);
          }

          // If this is an educator initiative course, ensure educator_type is resolved
          const rawLearnerType = learnerData?.learner_type || null;
          const isEducatorRole = rawLearnerType && (rawLearnerType.toLowerCase() === 'educator' || rawLearnerType.toLowerCase() === 'teacher');
          if (eventCode === '100k_educators' && !educatorType && isEducatorRole) {
            educatorType = rawLearnerType;
          }
          const resolvedLearnerType = regLearnerType || (eventCode === '100k_educators' ? 'educator' : rawLearnerType) || 'learner';

          // Return learner data with event_code and metadata types
          return apiSuccess({
            learner_type: resolvedLearnerType,
            educator_type: educatorType,
            profile_title: profileTitle,
            profile_description: profileDescription,
            college_school_name: learnerData?.college_school_name || matchedInstitutionName || null,
            event_code: eventCode,
            event_id: eventId
          }, context.request, { startTime });

        } catch (error: any) {
          console.error('[user/actions] get-learner-data: Exception', {
            error: error?.message || error,
            learnerId,
            courseId
          });
          return apiError(500, 'INTERNAL_ERROR', 'Failed to fetch learner data', context.request, { startTime });
        }
      }

      case 'update-learner-name': {
        const { id, email, fullName } = params;
        if (!fullName || (!id && !email)) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request, { startTime });

        let learnerQuery = supabase.from('learners').update({ name: fullName });
        if (id) learnerQuery = learnerQuery.eq('user_id', id);
        else learnerQuery = learnerQuery.eq('email', email);

        const { error: learnerError } = await learnerQuery;
        if (learnerError) return apiDbError(learnerError, context.request, { startTime });

        if (id) {
          const nameParts = fullName.split(' ');
          const firstName = nameParts[0] || fullName;
          const lastName = nameParts.slice(1).join(' ') || '';

          const { error: userError } = await supabase.from('users').update({ firstName, lastName }).eq('id', id);
          if (userError) return apiDbError(userError, context.request, { startTime });

          // Publish to reverse sync queue for SSO bidirectional update
          try {
            const envVars = env as any;
            if (envVars.SSO_REVERSE_SYNC_QUEUE) {
              await envVars.SSO_REVERSE_SYNC_QUEUE.send({
                event_id: crypto.randomUUID(),
                event_type: 'user_metadata.updated',
                user_id: id,
                payload: { first_name: firstName, last_name: lastName },
                timestamp: new Date().toISOString()
              });
              console.log(`[user/actions] Emitted user_metadata.updated event for user ${id}`);
            } else {
              console.warn(`[user/actions] SSO_REVERSE_SYNC_QUEUE is not bound. Name update will not sync to SSO.`);
            }
          } catch (syncErr) {
            console.error(`[user/actions] Failed to emit reverse sync event for user ${id}:`, syncErr);
          }
        }

        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'update-learner-college': {
        const { learnerId, collegeName, educatorType, learnerType, eventId, eventCode } = params;
        if (!learnerId || !collegeName) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request, { startTime });

        const { error: learnerError } = await supabase
          .from('learners')
          .update({ college_school_name: collegeName })
          .or(`id.eq.${learnerId},user_id.eq.${learnerId}`);

        if (learnerError) return apiDbError(learnerError, context.request, { startTime });

        // If educatorType or learnerType is passed, also sync event_registrations metadata
        if (educatorType || learnerType) {
          try {
            const { data: lData } = await supabase
              .from('learners')
              .select('user_id, email')
              .or(`id.eq.${learnerId},user_id.eq.${learnerId}`)
              .maybeSingle();

            const uId = lData?.user_id;
            const uEmail = lData?.email;

            if (uId || uEmail) {
              const conds: string[] = [];
              if (uId) conds.push(`user_id.eq.${uId}`);
              if (uEmail) conds.push(`email.eq.${uEmail}`);

              const { data: regList } = await supabase
                .from('event_registrations')
                .select('id, event_id, metadata')
                .or(conds.join(','))
                .order('created_at', { ascending: false });

              if (regList && regList.length > 0) {
                const targetReg = regList[0];
                const curMeta = (targetReg.metadata as any) || {};
                const curEventData = curMeta.event_data || {};
                const updatedEventData = {
                  ...curEventData,
                  ...(educatorType ? { educator_type: educatorType } : {}),
                  ...(learnerType ? { learner_type: learnerType } : {})
                };
                const updatedMeta = {
                  ...curMeta,
                  event_code: eventCode || curMeta.event_code || (targetReg.event_id === 'EVT-RM-EDU100-2026-002' ? '100k_educators' : targetReg.event_id === 'EVT-RM-LRN100-2026-001' ? '100k_learners' : undefined),
                  event_data: updatedEventData
                };
                await supabase.from('event_registrations').update({ metadata: updatedMeta, institution_name: collegeName }).eq('id', targetReg.id);
              }
            }
          } catch (syncErr: any) {
            console.warn('[user/actions] update-learner-college: sync to event_registrations warning', syncErr?.message || syncErr);
          }
        }

        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'get-recent-updates': {
        const { learnerId } = params;
        if (!learnerId) return apiError(400, 'VALIDATION_ERROR', 'Missing learnerId', context.request, { startTime });
        const { data, error } = await supabase.from('recent_updates').select('*').eq('learner_id', learnerId).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ recentUpdates: data }, context.request, { startTime });
      }

      case 'get-teacher-role-by-email': {
        // TODO(§7.5/7.10): `teachers.role` lookup by email feeding the deviant frontend
        // role resolver (useUserRole). School-internal taxonomy; reconciled to JWT/
        // resolveSchoolRole separately. Not an in-handler authz decision; deferred.
        const { email } = params;
        if (!email) return apiError(400, 'VALIDATION_ERROR', 'Missing email', context.request, { startTime });
        const { data, error } = await supabase.from('teachers').select('role').eq('email', email).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ role: data?.role || null }, context.request, { startTime });
      }

      case 'get-educator-role-by-email': {
        // TODO(§7.5/7.10): `school_educators.role` lookup by email feeding the deviant
        // frontend role resolver. School-internal taxonomy; route via resolveSchoolRole
        // (task 19). Not an in-handler authz decision; deferred.
        const { email } = params;
        if (!email) return apiError(400, 'VALIDATION_ERROR', 'Missing email', context.request, { startTime });
        const { data, error } = await supabase.from('school_educators').select('role').eq('email', email).maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ role: data?.role || null }, context.request, { startTime });
      }

      case 'lookup-user-roles': {
        // TODO(§7.10 frontend-resolver reconciliation): this IS the deviant role-
        // resolution path (roleLookupService → lookup-user-roles). It resolves a user's
        // roles by arbitrary userId across learners/recruiters/school_educators/users
        // (incl. `users.role` branching on SSO roles). NOT an in-handler authz decision.
        // To be reconciled to the SSO JWT as the canonical source separately; deferred.
        const { userId, email } = params;
        if (!userId) return apiError(400, 'VALIDATION_ERROR', 'Missing userId', context.request, { startTime });
        const foundRoles: string[] = [];
        const foundUserData: Record<string, any>[] = [];

        const { data: learnerData, error: learnerError } = await supabase.from('learners').select('*').eq('user_id', userId).maybeSingle();
        if (!learnerError && learnerData) {
          foundRoles.push('learner');
          foundUserData.push({ id: learnerData.id, email: learnerData.email, name: learnerData.name, school_id: learnerData.school_id, university_college_id: learnerData.university_college_id, role: 'learner', ...learnerData });
        }

        const { data: recruiterData, error: recruiterError } = await supabase.from('recruiters').select('*').eq('user_id', userId).maybeSingle();
        if (!recruiterError && recruiterData) {
          foundRoles.push('recruiter');
          foundUserData.push({ id: recruiterData.id, email: recruiterData.email, name: recruiterData.name, role: 'recruiter', ...recruiterData });
        }

        const { data: educatorData, error: educatorError } = await supabase.from('school_educators').select('*').eq('user_id', userId).maybeSingle();
        if (!educatorError && educatorData) {
          foundRoles.push('educator');
          const name = educatorData.first_name && educatorData.last_name
            ? `${educatorData.first_name} ${educatorData.last_name}`
            : educatorData.first_name || educatorData.last_name || undefined;
          foundUserData.push({ id: educatorData.id, email: educatorData.email, name, school_id: educatorData.school_id, role: 'educator', ...educatorData });
        }

        const { data: userData, error: userError } = await supabase.from('users').select('*').eq('id', userId).maybeSingle();
        if (!userError && userData && userData.role) {
          const userRole = userData.role as string;
          const adminRoles = ['school_admin', 'college_admin', 'university_admin'];
          const educatorRoles = ['college_educator', 'school_educator'];
          if (adminRoles.includes(userRole)) {
            foundRoles.push(userRole);
            foundUserData.push({ id: userData.id, email: userData.email || email, role: userRole, ...userData, name: userData.firstName && userData.lastName ? `${userData.firstName} ${userData.lastName}` : userData.firstName || userData.lastName });
          } else if (educatorRoles.includes(userRole)) {
            foundRoles.push('educator');
            foundUserData.push({ id: userData.id, email: userData.email || email, role: 'educator', school_id: userRole === 'school_educator' ? userData.organizationId : undefined, university_college_id: userRole === 'college_educator' ? userData.organizationId : undefined, ...userData, name: userData.firstName && userData.lastName ? `${userData.firstName} ${userData.lastName}` : userData.firstName || userData.lastName });
          } else if (['learner', 'learner'].includes(userRole)) {
            foundRoles.push('learner');
            foundUserData.push({ id: userData.id, email: userData.email || email, role: 'learner', school_id: userRole === 'learner' ? userData.organizationId : undefined, university_college_id: userRole === 'learner' ? userData.organizationId : undefined, ...userData, name: userData.firstName && userData.lastName ? `${userData.firstName} ${userData.lastName}` : userData.firstName || userData.lastName });
          } else if (userRole === 'recruiter') {
            foundRoles.push('recruiter');
            foundUserData.push({ id: userData.id, email: userData.email || email, role: 'recruiter', ...userData, name: userData.firstName && userData.lastName ? `${userData.firstName} ${userData.lastName}` : userData.firstName || userData.lastName });
          } else if (['company_admin'].includes(userRole)) {
            foundRoles.push('school_admin');
            foundUserData.push({ id: userData.id, email: userData.email || email, role: 'school_admin', ...userData, name: userData.firstName && userData.lastName ? `${userData.firstName} ${userData.lastName}` : userData.firstName || userData.lastName });
          }
        }

        const result: Record<string, any> = {};
        if (foundRoles.length === 0) {
          result.role = null; result.userData = null; result.error = 'Account not properly configured. Contact support';
        } else if (foundRoles.length === 1) {
          result.role = foundRoles[0]; result.userData = foundUserData[0];
        } else {
          result.role = null; result.roles = foundRoles; result.userData = null; result.allUserData = foundUserData;
        }
        return apiSuccess(result, context.request, { startTime });
      }

      case 'get-notification-preferences-by-email': {
        const { email } = params;
        if (!email) return apiError(400, 'VALIDATION_ERROR', 'Missing email', context.request, { startTime });
        const { data: learner, error: learnerError } = await supabase.from('learners').select('user_id').eq('email', email).maybeSingle();
        if (learnerError || !learner?.user_id) {
          return apiSuccess({ notification_preferences: null }, context.request, { startTime });
        }
        const { data: settings } = await supabase.from('user_settings').select('*').eq('user_id', learner.user_id).maybeSingle();
        return apiSuccess({ notification_preferences: settings?.notification_preferences || null, privacy_settings: settings?.privacy_settings || null }, context.request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request, { startTime });
    }
  } catch (error: any) {
    console.error(`[user/actions] action=${action}:`, error?.message || error);
    return apiDbError(error, context.request, { startTime });
  }
});
