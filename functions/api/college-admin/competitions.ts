/**
 * College Admin - Competitions API
 * POST: Action-based dispatch for competitions, clubs, registrations, results
 */
import { withAuth } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { apiSuccess, apiDbError, apiError, apiMethodNotAllowed } from '../../lib/response';
import { authorizeCurricularAction, CurricularAccessError, resolveCurricularScope } from '../../lib/curricular-access';
import { publishErpNotification } from '../../lib/college-erp-notifications';
import { validateCompetitionSchedule } from '../../../shared/competitionSchedule';

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  let body: Record<string, any>;
  try {
    body = await context.request.json() as any;
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', context.request);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) return apiError(400, 'VALIDATION_ERROR', 'Invalid request body', context.request);
  const { action, ...params } = body;
  if (!action) return apiError(400, 'VALIDATION_ERROR', 'Missing action parameter', context.request);

  const startTime = Date.now();

  try {
    const ctx = await resolveCurricularScope(supabase, context);
    const grant = await authorizeCurricularAction(supabase, ctx, 'competition', action, params);
    switch (action) {
      case 'get-all': {
        let query = supabase.from('competitions').select('*').eq('school_id', ctx.schoolId).order('competition_date', { ascending: true });
        const { data: competitions, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });

        const withClubs = await Promise.all((competitions || []).map(async (comp: any) => {
          const { data: clubsData } = await supabase.from('competition_clubs').select('club_id').eq('comp_id', comp.comp_id);
          const { data: resultsData } = await supabase.from('competition_results').select('*').eq('comp_id', comp.comp_id);
          const { count: registrationsCount } = await supabase.from('competition_registrations').select('*', { count: 'exact', head: true }).eq('comp_id', comp.comp_id);
          return { ...comp, participatingClubs: clubsData?.map((c: any) => c.club_id) || [], results: resultsData || [], registrations_count: registrationsCount || 0 };
        }));
        return apiSuccess(withClubs, context.request, { startTime });
      }

      case 'create': {
        const { name, level, date, participatingClubs, ...rest } = params;
        if (!date) return apiError(400, 'VALIDATION_ERROR', 'Competition date is required', context.request, { startTime });
        const scheduleError = validateCompetitionSchedule(date, rest.status ?? 'upcoming');
        if (scheduleError) return apiError(400, 'VALIDATION_ERROR', scheduleError, context.request, { startTime });
        const newCompetition: any = { ...rest, school_id: ctx.schoolId, name, level, competition_date: date, status: rest.status || 'upcoming', team_size_min: 1, team_size_max: 1, created_by_type: ctx.type };
        if (ctx.type === 'educator') newCompetition.created_by_educator_id = ctx.id;
        else newCompetition.created_by_admin_id = ctx.id;
        const { data, error } = await supabase.from('competitions').insert([newCompetition]).select().single();
        if (error) return apiDbError(error, context.request, { startTime });

        if (participatingClubs?.length > 0) {
          const clubRecords = (participatingClubs as string[]).map((clubId: string) => ({
            comp_id: data.comp_id,
            club_id: clubId,
            registered_by_type: ctx.type,
            registered_by_educator_id: ctx.type === 'educator' ? ctx.id : null,
            registered_by_admin_id: ctx.type === 'admin' ? ctx.id : null,
          }));
          const { error: clubsError } = await supabase.from('competition_clubs').insert(clubRecords);
          if (clubsError) return apiDbError(clubsError, context.request, { startTime });
        }
        return apiSuccess({ ...data, participatingClubs: participatingClubs || [], results: [] }, context.request, { startTime });
      }

      case 'register': {
        const { comp_id, learner_email, ...regData } = params;
        const registration = { comp_id, learner_email, status: 'registered', ...regData };
        const { data, error } = await supabase.from('competition_registrations').insert([registration]).select().single();
        if (error) return apiDbError(error, context.request, { startTime });

        // Fire-and-forget, same pattern as clubs.ts's enroll-learner notification —
        // never blocks or fails the registration response itself. A learner with no
        // linked user_id yet (not onboarded to SSO) simply gets no recipient resolved.
        context.waitUntil((async () => {
          const [{ data: competition }, { data: learner }] = await Promise.all([
            supabase.from('competitions').select('name').eq('comp_id', comp_id).maybeSingle(),
            supabase.from('learners').select('user_id').eq('email', learner_email).eq('school_id', ctx.schoolId).maybeSingle(),
          ]);
          if (!learner?.user_id) return;
          await publishErpNotification(supabase, context.env, 'competition_registration', {
            recipient_id: learner.user_id,
            competition_name: competition?.name || 'a competition',
          });
        })());

        return apiSuccess(data, context.request, { startTime });
      }

      case 'get-registrations': {
        const { comp_id } = params;
        const { data, error } = await supabase.from('competition_registrations').select('*').eq('comp_id', comp_id).order('registration_date', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'add-result': {
        const { comp_id, learner_email, ...resultData } = params;
        const result = { comp_id, learner_email, certificate_issued: false, ...resultData };
        const { data, error } = await supabase.from('competition_results').insert([result]).select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'get-results': {
        const { comp_id } = params;
        const { data, error } = await supabase.from('competition_results').select('*').eq('comp_id', comp_id).order('rank', { ascending: true });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'update-registration': {
        const { registration_id, ...updates } = params;
        const { data, error } = await supabase.from('competition_registrations').update(updates).eq('registration_id', registration_id).eq('comp_id', grant.compId).select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'delete-registration': {
        const { registration_id } = params;
        // .select() here returns the deleted row so comp_id/learner_email are still
        // available for the notification below — the row no longer exists to look
        // up separately once the delete has gone through.
        const { data: deleted, error } = await supabase.from('competition_registrations')
          .delete()
          .eq('registration_id', registration_id)
          .eq('comp_id', grant.compId)
          .select('comp_id, learner_email')
          .maybeSingle();
        if (error) return apiDbError(error, context.request, { startTime });

        if (deleted) {
          // Fire-and-forget, same pattern as the register action's notification above —
          // never blocks or fails the removal response itself.
          context.waitUntil((async () => {
            const [{ data: competition }, { data: learner }] = await Promise.all([
              supabase.from('competitions').select('name').eq('comp_id', deleted.comp_id).maybeSingle(),
              supabase.from('learners').select('user_id').eq('email', deleted.learner_email).eq('school_id', ctx.schoolId).maybeSingle(),
            ]);
            if (!learner?.user_id) return;
            await publishErpNotification(supabase, context.env, 'competition_removal', {
              recipient_id: learner.user_id,
              competition_name: competition?.name || 'a competition',
            });
          })());
        }

        return apiSuccess(null, context.request, { startTime });
      }

      case 'update': {
        const { comp_id, ...updates } = params;
        const { data: existingComp, error: dateError } = await supabase.from('competitions')
          .select('competition_date,status').eq('comp_id', comp_id).eq('school_id', ctx.schoolId).maybeSingle();
        if (dateError) return apiDbError(dateError, context.request, { startTime });
        if (!existingComp) return apiError(404, 'NOT_FOUND', 'Competition not found', context.request, { startTime });
        const dateChanged = updates.date !== undefined && updates.date !== existingComp.competition_date;
        const statusChanged = updates.status !== undefined && updates.status !== existingComp.status;
        // Stale schedules must not block edits to unrelated competition details.
        if (dateChanged || statusChanged) {
          const scheduleError = validateCompetitionSchedule(
            updates.date === undefined ? existingComp.competition_date : updates.date,
            updates.status === undefined ? existingComp.status : updates.status,
          );
          if (scheduleError) return apiError(400, 'VALIDATION_ERROR', scheduleError, context.request, { startTime });
        }
        const updateData: any = {};
        if (updates.name) updateData.name = updates.name;
        if (updates.level) updateData.level = updates.level;
        if (updates.date) {
          updateData.competition_date = updates.date;
        }
        if (updates.description !== undefined) updateData.description = updates.description;
        if (updates.category !== undefined) updateData.category = updates.category;
        if (updates.status !== undefined) updateData.status = updates.status;

        let currentIds = new Set<string>();
        if (updates.participatingClubs !== undefined) {
          const { data: currentClubs, error: linksError } = await supabase.from('competition_clubs').select('club_id').eq('comp_id', comp_id);
          if (linksError) return apiDbError(linksError, context.request, { startTime });
          currentIds = new Set((currentClubs ?? []).map((club: { club_id: string }) => club.club_id));
        }
        // Compare the validated snapshot in the UPDATE itself, not in another read.
        let guardedUpdate = supabase.from('competitions').update(updateData)
          .eq('comp_id', comp_id).eq('school_id', ctx.schoolId);
        guardedUpdate = existingComp.competition_date == null
          ? guardedUpdate.is('competition_date', null)
          : guardedUpdate.eq('competition_date', existingComp.competition_date);
        guardedUpdate = existingComp.status == null
          ? guardedUpdate.is('status', null)
          : guardedUpdate.eq('status', existingComp.status);
        const { data: savedCompetition, error: updateError } = await guardedUpdate.select('comp_id').maybeSingle();
        if (updateError) return apiDbError(updateError, context.request, { startTime });
        if (!savedCompetition) return apiError(409, 'CONFLICT', 'Competition changed. Refresh and try again.', context.request, { startTime });

        if (updates.participatingClubs !== undefined) {
          const newIds = new Set(updates.participatingClubs as string[]);
          const toRemove = [...currentIds].filter(id => !newIds.has(id));
          const toAdd = [...newIds].filter(id => !currentIds.has(id));
          if (toRemove.length > 0) {
            const { error: removalError } = await supabase.from('competition_clubs').delete().eq('comp_id', comp_id).in('club_id', toRemove);
            if (removalError) return apiDbError(removalError, context.request, { startTime });
          }
          if (toAdd.length > 0) {
            const clubRecords = toAdd.map((clubId: string) => ({
              comp_id,
              club_id: clubId,
              registered_by_type: ctx.type,
              registered_by_educator_id: ctx.type === 'educator' ? ctx.id : null,
              registered_by_admin_id: ctx.type === 'admin' ? ctx.id : null,
            }));
            const { error: clubsError } = await supabase.from('competition_clubs').insert(clubRecords);
            if (clubsError) return apiDbError(clubsError, context.request, { startTime });
          }
        }
        return apiSuccess(null, context.request, { startTime });
      }

      case 'delete': {
        const { comp_id } = params;
        // Existing foreign keys cascade child removal within this one statement.
        const { error } = await supabase.from('competitions').delete().eq('comp_id', comp_id).eq('school_id', ctx.schoolId);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(null, context.request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request, { startTime });
    }
  } catch (error: any) {
    if (error instanceof CurricularAccessError) return apiError(error.status, error.code, error.message, context.request, { startTime });
    console.error(`[competitions POST] action=${action}:`, error?.message || error);
    return apiDbError(error, context.request, { startTime });
  }
});

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => {
  return apiMethodNotAllowed(context.request);
});
