import { useState, useCallback } from 'react';
import { SchoolClub, SchoolAchievement, SchoolCertificate, SchoolActivity, SchoolCompetitionRegistration } from '@/features/myclass';
import { normalizeRelation } from '@/features/myclass';
import { formatClubName } from '@/features/myclass';
import { apiPost } from '@/shared/api/apiClient';

export const CLUBS_PER_PAGE = 2;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Clubs store meeting_day as a full weekday name ("Monday"..."Sunday", see the
// Add/Edit Club form's <select> in SkillCurricular.tsx) and meeting_time as a
// 24h "HH:MM" string (a native <input type="time">). Computes the next real
// occurrence of that weekly slot from now — today if the slot hasn't happened
// yet today, otherwise the matching day next week — instead of just stamping
// "today" on every club regardless of its actual schedule.
const getNextMeetingDate = (meetingDay?: string | null, meetingTime?: string | null): Date | null => {
  if (!meetingDay) return null;
  const targetDow = WEEKDAYS.findIndex((d) => d.toLowerCase() === meetingDay.trim().toLowerCase());
  if (targetDow === -1) return null;

  const [hoursStr, minutesStr] = (meetingTime || '00:00').split(':');
  const hours = Number.parseInt(hoursStr, 10);
  const minutes = Number.parseInt(minutesStr, 10);

  const now = new Date();
  const next = new Date(now);
  next.setHours(Number.isFinite(hours) ? hours : 0, Number.isFinite(minutes) ? minutes : 0, 0, 0);

  let daysUntil = (targetDow - now.getDay() + 7) % 7;
  if (daysUntil === 0 && next.getTime() <= now.getTime()) {
    daysUntil = 7; // today's slot already passed — next occurrence is a week out
  }
  next.setDate(next.getDate() + daysUntil);
  return next;
};

interface UseCoCurricularsDataReturn {
  clubs: SchoolClub[];
  achievements: SchoolAchievement[];
  certificates: SchoolCertificate[];
  upcomingActivities: SchoolActivity[];
  loading: boolean;
  error: Error | null;
  fetchData: () => Promise<void>;
  totalClubs: number;
  avgAttendance: number;
  clubsPage: number;
  clubsPerPage: number;
  clubsLoading: boolean;
  goToClubsPage: (page: number) => Promise<void>;
  competitions: SchoolCompetitionRegistration[];
  competitionsLoading: boolean;
}

/**
 * Optimized co-curriculars data hook with lazy loading
 * Only fetches when explicitly called via fetchData()
 * Does NOT auto-fetch on mount
 */
export const useOptimizedCoCurricularsData = (userEmail: string | null): UseCoCurricularsDataReturn => {
  const [clubs, setClubs] = useState<SchoolClub[]>([]);
  const [totalClubs, setTotalClubs] = useState(0);
  const [avgAttendance, setAvgAttendance] = useState(0);
  const [clubsPage, setClubsPage] = useState(1);
  const [achievements, setAchievements] = useState<SchoolAchievement[]>([]);
  const [certificates, setCertificates] = useState<SchoolCertificate[]>([]);
  const [upcomingActivities, setUpcomingActivities] = useState<SchoolActivity[]>([]);
  const [loading, setLoading] = useState(false);
  const [clubsLoading, setClubsLoading] = useState(false);
  const [competitions, setCompetitions] = useState<SchoolCompetitionRegistration[]>([]);
  const [competitionsLoading, setCompetitionsLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [hasFetched, setHasFetched] = useState(false);

  const fetchPage = useCallback(async (page: number) => {
    if (!userEmail) return;

    const isFirstLoad = !hasFetched;

    try {
      setClubsLoading(true);
      if (isFirstLoad) setLoading(true);
      setError(null);

      const { data } = await apiPost('/co-curriculars/actions', {
        action: 'fetch-co-curriculars',
        userEmail: userEmail,
        page,
        limit: CLUBS_PER_PAGE,
      });
      const membershipData = { data: data?.memberships || [], error: null };
      const allActiveMemberships = data?.allActiveMemberships || [];
      const resultsData = { data: data?.results || [], error: null };
      const certificatesData = { data: data?.certificates || [], error: null };
      const allMemberCounts = { data: data?.memberCounts || [], error: null };

      // Build member count map from the parallel query
      const countMap = new Map<string, number>();
      allMemberCounts.data?.forEach((membership: any) => {
        const count = countMap.get(membership.club_id) || 0;
        countMap.set(membership.club_id, count + 1);
      });

      // Process the current page of clubs (for the card grid)
      const clubsData = membershipData.data.map((membership: any) => ({
        club_id: membership.clubs?.club_id,
        name: membership.clubs?.name,
        category: membership.clubs?.category,
        description: membership.clubs?.description || '',
        meeting_day: membership.clubs?.meeting_day,
        meeting_time: membership.clubs?.meeting_time,
        location: membership.clubs?.location,
        is_active: membership.clubs?.is_active,
        capacity: membership.clubs?.capacity || 30,
        membership_id: membership.membership_id,
        enrolled_at: membership.enrolled_at,
        total_sessions_attended: membership.total_sessions_attended,
        total_sessions_held: membership.total_sessions_held,
        attendance_percentage: membership.attendance_percentage,
        performance_score: membership.performance_score,
        memberCount: countMap.get(membership.clubs?.club_id) || 0,
        avgAttendance: Math.round(membership.attendance_percentage || 0),
        upcomingActivities: [],
        meetingDay: membership.clubs?.meeting_day || 'TBD',
        meetingTime: membership.clubs?.meeting_time || 'TBD',
        mentor_type: membership.clubs?.mentor_type || '',
        mentor_name: membership.mentor_name || ''
      }));
      setClubs(clubsData as any);
      setTotalClubs(data?.totalClubs || 0);
      setClubsPage(page);

      // Avg attendance and activities are derived from ALL of the learner's
      // active clubs, not just the current page, so these numbers stay stable
      // as you paginate.
      setAvgAttendance(
        allActiveMemberships.length > 0
          ? Math.round(
              allActiveMemberships.reduce((sum: number, m: any) => sum + (m.attendance_percentage || 0), 0) /
                allActiveMemberships.length
            )
          : 0
      );

      const activities: SchoolActivity[] = [];
      allActiveMemberships.forEach((membership: any) => {
        const club = membership.clubs;
        if (club?.meeting_day && club?.meeting_time) {
          const nextMeeting = getNextMeetingDate(club.meeting_day, club.meeting_time);
          if (nextMeeting) {
            const clubName = formatClubName(club.name);
            activities.push({
              title: `${clubName} Meeting`,
              clubName,
              date: nextMeeting,
              type: 'meeting'
            });
          }
        }
      });
      setUpcomingActivities(activities.sort((a, b) =>
        new Date(a.date).getTime() - new Date(b.date).getTime()
      ));

      // Process achievements
      if (resultsData.data) {
        const achievementsData = resultsData.data
          .filter((result: any) => result.competitions)
          .map((result: any) => {
            const competition = normalizeRelation(result.competitions);
            return {
              result_id: result.result_id,
              name: competition?.name || '',
              rank: result.rank,
              score: result.score,
              award: result.award || 'Participant',
              level: competition?.level || 'School',
              category: competition?.category || 'General',
              date: competition?.competition_date || '',
              status: competition?.status || '',
              notes: result.performance_notes
            };
          })
          .sort((a: any, b: any) => a.rank - b.rank);
        setAchievements(achievementsData);
      }

      // Process certificates
      if (certificatesData.data) {
        const processedCertificates = certificatesData.data.map((cert: any) => ({
          ...cert,
          competitions: normalizeRelation(cert.competitions) || { name: '', level: '', category: '' }
        }));
        setCertificates(processedCertificates);
      }

      setHasFetched(true);
    } catch (err) {
      setError(err as Error);
    } finally {
      setLoading(false);
      setClubsLoading(false);
    }
  }, [userEmail, hasFetched]);

  const fetchCompetitions = useCallback(async () => {
    if (!userEmail) return;
    try {
      setCompetitionsLoading(true);
      const { data } = await apiPost('/co-curriculars/actions', {
        action: 'fetch-my-competitions',
        userEmail,
      });
      setCompetitions(data?.competitions || []);
    } catch (err) {
      setError(err as Error);
    } finally {
      setCompetitionsLoading(false);
    }
  }, [userEmail]);

  const fetchData = useCallback(async () => {
    if (!userEmail || hasFetched) return;
    await Promise.all([fetchPage(1), fetchCompetitions()]);
  }, [userEmail, hasFetched, fetchPage, fetchCompetitions]);

  const goToClubsPage = useCallback(async (page: number) => {
    await fetchPage(page);
  }, [fetchPage]);

  return {
    clubs,
    achievements,
    certificates,
    upcomingActivities,
    loading,
    error,
    fetchData,
    totalClubs,
    avgAttendance,
    clubsPage,
    clubsPerPage: CLUBS_PER_PAGE,
    clubsLoading,
    goToClubsPage,
    competitions,
    competitionsLoading,
  };
};
