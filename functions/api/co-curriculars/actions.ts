import { withAuth } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { apiSuccess, apiDbError, apiError } from '../../lib/response';

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  let body: Record<string, any>;
  try { body = await context.request.json() as any; } catch { return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON', context.request); }

  const { action, ...params } = body;
  if (!action) return apiError(400, 'VALIDATION_ERROR', 'Missing action', context.request);

  const startTime = Date.now();

  try {
    switch (action) {

      case 'fetch-co-curriculars': {
        const { userEmail, page: pageParam, limit: limitParam } = params as { userEmail: string; page?: number; limit?: number };
        if (!userEmail) return apiError(400, 'VALIDATION_ERROR', 'userEmail is required', context.request, { startTime });

        // Pagination over the learner's own club memberships only — everything
        // else returned by this action (achievements/certificates/stat sources)
        // is already small (bounded by how many competitions/certs one learner
        // can realistically have) and isn't part of what was asked to paginate.
        const limit = Math.min(Math.max(1, Number(limitParam) || 2), 50);
        const page = Math.max(1, Number(pageParam) || 1);
        const offset = (page - 1) * limit;

        const [membershipsRes, statsMembershipsRes, resultsRes, certificatesRes, memberCountsRes] = await Promise.all([
          supabase
            .from('club_memberships')
            .select(`membership_id, club_id, learner_email, status, enrolled_at, total_sessions_attended, total_sessions_held, attendance_percentage, performance_score, clubs!inner(club_id, name, category, description, meeting_day, meeting_time, location, capacity, is_active, mentor_type, mentor_educator_id)`, { count: 'exact' })
            .eq('learner_email', userEmail)
            .eq('status', 'active')
            .order('enrolled_at', { ascending: true })
            .range(offset, offset + limit - 1),
          // Unpaginated, lightweight (no description/location/mentor join) — used
          // only to compute stats (avg attendance, upcoming-activities list) that
          // must reflect ALL of the learner's clubs, not just the current page.
          supabase
            .from('club_memberships')
            .select(`attendance_percentage, clubs!inner(name, meeting_day, meeting_time)`)
            .eq('learner_email', userEmail)
            .eq('status', 'active'),
          supabase
            .from('competition_results')
            .select(`result_id, rank, score, award, performance_notes, competitions!inner(comp_id, name, level, category, competition_date, status)`)
            .eq('learner_email', userEmail)
            .order('rank', { ascending: true }),
          supabase
            .from('club_certificates')
            .select(`certificate_id, title, description, certificate_type, issued_date, credential_id, metadata, competitions(name, level, category)`)
            .eq('learner_email', userEmail)
            // Only show certificates that are actually verified — an unverified/revoked
            // cert (is_verified=false) was previously displayed identically to a real one.
            .eq('is_verified', true)
            .order('issued_date', { ascending: false }),
          supabase
            .from('club_memberships')
            .select('club_id')
            .eq('status', 'active'),
        ]);

        if (membershipsRes.error) return apiDbError(membershipsRes.error, context.request, { startTime });
        if (statsMembershipsRes.error) return apiDbError(statsMembershipsRes.error, context.request, { startTime });
        if (resultsRes.error) return apiDbError(resultsRes.error, context.request, { startTime });
        if (certificatesRes.error) return apiDbError(certificatesRes.error, context.request, { startTime });
        if (memberCountsRes.error) return apiDbError(memberCountsRes.error, context.request, { startTime });

        const educatorIds = Array.from(new Set(
          (membershipsRes.data || [])
            .map((m: any) => m.clubs?.mentor_type === 'educator' ? m.clubs?.mentor_educator_id : null)
            .filter(Boolean)
        ));
        let mentorNameById: Record<string, string> = {};
        if (educatorIds.length > 0) {
          const { data: mentors } = await supabase
            .from('school_educators')
            .select('id, first_name, last_name')
            .in('id', educatorIds);
          mentorNameById = Object.fromEntries(
            (mentors || []).map((e: any) => [e.id, `${e.first_name || ''} ${e.last_name || ''}`.trim()])
          );
        }
        const memberships = (membershipsRes.data || []).map((m: any) => ({
          ...m,
          mentor_name: m.clubs?.mentor_type === 'educator' ? (mentorNameById[m.clubs?.mentor_educator_id] || null) : null,
        }));

        return apiSuccess({
          memberships,
          totalClubs: membershipsRes.count || 0,
          allActiveMemberships: statsMembershipsRes.data || [],
          results: resultsRes.data,
          certificates: certificatesRes.data,
          memberCounts: memberCountsRes.data,
        }, context.request, { startTime });
      }

      case 'fetch-my-competitions': {
        const { userEmail } = params as { userEmail: string };
        if (!userEmail) return apiError(400, 'VALIDATION_ERROR', 'userEmail is required', context.request, { startTime });

        const { data, error } = await supabase
          .from('competition_registrations')
          .select(`registration_id, comp_id, team_name, team_members, registration_date, status, competitions!inner(comp_id, name, level, category, description, competition_date, venue, status, team_size_min, team_size_max), competition_results(rank, score, award)`)
          .eq('learner_email', userEmail)
          .order('registration_date', { ascending: false });

        if (error) return apiDbError(error, context.request, { startTime });

        const competitions = (data || []).map((reg: any) => {
          const comp = Array.isArray(reg.competitions) ? reg.competitions[0] : reg.competitions;
          const result = Array.isArray(reg.competition_results) ? reg.competition_results[0] : reg.competition_results;
          return {
            registration_id: reg.registration_id,
            comp_id: reg.comp_id,
            name: comp?.name || '',
            level: comp?.level || '',
            category: comp?.category || '',
            description: comp?.description || null,
            competition_date: comp?.competition_date || null,
            venue: comp?.venue || null,
            competition_status: comp?.status || 'upcoming',
            team_size_max: comp?.team_size_max ?? 1,
            registration_status: reg.status || 'registered',
            team_name: reg.team_name || null,
            team_members: reg.team_members || [],
            rank: result?.rank ?? null,
            score: result?.score ?? null,
            award: result?.award ?? null,
          };
        });

        return apiSuccess({ competitions }, context.request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request, { startTime });
    }
  } catch (error: any) {
    console.error(`[co-curriculars/actions] action=${action}:`, error?.message || error);
    return apiDbError(error, context.request, { startTime });
  }
});
