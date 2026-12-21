import React, { useState, useRef, useLayoutEffect } from 'react';
import {
  Activity,
  Calendar,
  Clock,
  MapPin,
  Users,
  Trophy,
  TrendingUp,
  Award,
  GraduationCap,
  Medal
} from 'lucide-react';
import {
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from '@/shared/ui/Pagination';

export interface SchoolClub {
  club_id: string;
  name: string;
  category: string;
  description: string;
  meeting_day: string;
  meeting_time: string;
  location: string;
  mentor_type: string;
  mentor_name: string;
  mentor_email?: string;
  mentor_phone?: string;
  is_active: boolean;
  capacity: number;
  memberCount: number;
  membership_id: string;
  enrolled_at: string;
  total_sessions_attended: number;
  total_sessions_held: number;
  attendance_percentage: number;
  performance_score?: number;
  avgAttendance: number;
  upcomingActivities: any[];
  meetingDay: string;
  meetingTime: string;
}

export interface SchoolAchievement {
  result_id: string;
  name: string;
  rank: number;
  score?: number;
  award: string;
  level: string;
  category: string;
  date: string;
  status: string;
  notes?: string;
}

export interface SchoolCertificate {
  certificate_id: string;
  title: string;
  description: string;
  certificate_type: string;
  issued_date: string;
  credential_id?: string;
  metadata?: {
    rank?: number;
    score?: number;
  };
  competitions?: {
    name: string;
    level: string;
    category: string;
  };
}

export interface SchoolActivity {
  title: string;
  clubName: string;
  date: Date;
  type: string;
}

// Mirrors the shape returned by functions/api/co-curriculars/actions.ts's
// 'fetch-my-competitions' action (functions/lib already flattens the
// competitions/competition_results embeds into these plain fields).
export interface SchoolCompetitionRegistration {
  registration_id: string;
  comp_id: string;
  name: string;
  level: string;
  category: string;
  description?: string | null;
  competition_date: string | null;
  venue: string | null;
  competition_status: string;
  team_size_max: number;
  registration_status: string;
  team_name: string | null;
  team_members: string[];
  rank: number | null;
  score: number | null;
  award: string | null;
}

// Measures the actual rendered text against the real card width/font instead of
// guessing from character count, so the button only appears when the description
// genuinely overflows 2 lines — and never for one that merely happens to be long
// in characters but still fits (e.g. short words wrapping narrowly).
const ClubDescription: React.FC<{ description?: string }> = ({ description }) => {
  const [expanded, setExpanded] = useState(false);
  const [isClamped, setIsClamped] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    // Measured while still collapsed (line-clamp-2 applied), so scrollHeight vs
    // clientHeight reliably reflects whether the full text exceeds 2 lines.
    setIsClamped(el.scrollHeight > el.clientHeight + 1);
  }, [description]);

  return (
    <>
      <p
        ref={textRef}
        className={`text-gray-600 text-sm leading-relaxed ${!expanded ? 'line-clamp-2' : ''}`}
      >
        {description || 'No description available for this club.'}
      </p>
      {isClamped && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="text-xs font-semibold text-blue-600 hover:text-blue-700 mt-1"
        >
          {expanded ? 'Show Less' : 'Show More'}
        </button>
      )}
    </>
  );
};

const categoryColors: Record<string, string> = {
  robotics: "bg-blue-100 text-blue-700",
  literature: "bg-violet-100 text-violet-700",
  science: "bg-emerald-100 text-emerald-700",
  sports: "bg-rose-100 text-rose-700",
  arts: "bg-pink-100 text-pink-700",
  music: "bg-purple-100 text-purple-700",
  debate: "bg-amber-100 text-amber-700",
  drama: "bg-indigo-100 text-indigo-700",
  technology: "bg-cyan-100 text-cyan-700",
  community: "bg-teal-100 text-teal-700",
};

const registrationStatusStyles: Record<string, string> = {
  registered: 'bg-blue-50 text-blue-700 border-blue-200',
  confirmed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  withdrawn: 'bg-gray-100 text-gray-600 border-gray-200',
  disqualified: 'bg-red-50 text-red-700 border-red-200',
};

const formatCompDate = (date?: string | null) => {
  if (!date) return 'TBD';
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return 'TBD';
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

// Same clamp/measure/toggle behavior as ClubDescription above, kept as its own
// copy (rather than reusing ClubDescription directly) so this addition can't
// affect the Clubs tab at all and can be reverted by deleting just this
// component + its one usage below, with no shared-code risk either way.
const CompetitionDescription: React.FC<{ description?: string | null }> = ({ description }) => {
  const [expanded, setExpanded] = useState(false);
  const [isClamped, setIsClamped] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    setIsClamped(el.scrollHeight > el.clientHeight + 1);
  }, [description]);

  return (
    <>
      <p
        ref={textRef}
        className={`text-gray-600 text-sm leading-relaxed ${!expanded ? 'line-clamp-2' : ''}`}
      >
        {description || 'No description available for this competition.'}
      </p>
      {isClamped && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="text-xs font-semibold text-blue-600 hover:text-blue-700 mt-1"
        >
          {expanded ? 'Show Less' : 'Show More'}
        </button>
      )}
    </>
  );
};

// Renders one competition card. `hidden` renders it with `invisible` (keeps its
// real layout box/height, just not painted) so it can be used as a same-size
// filler on a page with fewer than COMPETITIONS_PER_PAGE real cards — that way
// the page's total height always matches a full page, with zero guessed pixel
// values, and pagination below it never shifts position.
const CompetitionCard: React.FC<{ comp: SchoolCompetitionRegistration; hidden?: boolean }> = ({ comp, hidden = false }) => (
  <div
    aria-hidden={hidden || undefined}
    className={`bg-white border border-gray-200 rounded-lg p-6 hover:border-blue-300 hover:shadow-sm transition-all duration-200 ${hidden ? 'invisible' : ''}`}
  >
    <div className="flex items-start justify-between mb-4">
      <div className="flex-1">
        <div className="flex items-center gap-3 mb-2 flex-wrap">
          <h4 className="text-lg font-bold text-black">
            {comp.name || 'Unnamed Competition'}
          </h4>
          <span className={`px-3 py-1 rounded-full text-xs font-medium border ${
            categoryColors[comp.category?.toLowerCase()] || 'bg-gray-100 text-gray-700'
          }`}>
            {comp.category?.charAt(0).toUpperCase() + comp.category?.slice(1).toLowerCase() || 'General'}
          </span>
        </div>
        <p className="text-sm text-gray-500 capitalize mb-2">{comp.level || 'School'} Level</p>
        <CompetitionDescription description={comp.description} />
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
      <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border border-gray-100">
        <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
          <Calendar className="w-4 h-4 text-blue-600" />
        </div>
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Date</p>
          <p className="text-sm font-semibold text-black">{formatCompDate(comp.competition_date)}</p>
        </div>
      </div>

      <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border border-gray-100">
        <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
          <MapPin className="w-4 h-4 text-blue-600" />
        </div>
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Venue</p>
          <p className="text-sm font-semibold text-black">{comp.venue || 'TBD'}</p>
        </div>
      </div>

      <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border border-gray-100">
        <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
          <Users className="w-4 h-4 text-blue-600" />
        </div>
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Team</p>
          <p className="text-sm font-semibold text-black">
            {comp.team_name || (comp.team_size_max > 1 ? `Up to ${comp.team_size_max}` : 'Individual')}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border border-gray-100">
        <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
          <Activity className="w-4 h-4 text-blue-600" />
        </div>
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Status</p>
          <p className="text-sm font-semibold text-black capitalize">{comp.competition_status || 'upcoming'}</p>
        </div>
      </div>
    </div>

    <div className="flex items-center justify-between pt-4 border-t border-gray-100 flex-wrap gap-2">
      <span className={`px-3 py-1 rounded-full text-xs font-medium border capitalize ${
        registrationStatusStyles[comp.registration_status] || 'bg-gray-100 text-gray-700 border-gray-200'
      }`}>
        {comp.registration_status || 'registered'}
      </span>
    </div>
  </div>
);

// Renders one club card. `hidden` renders it with `invisible` (keeps its real
// layout box/height, just not painted) so it can be used as a same-size filler
// on a page with fewer than clubsPerPage real cards — same technique as
// CompetitionCard above, so the pagination row below never shifts position
// regardless of how many real cards are on the current (server-paginated) page.
const ClubCard: React.FC<{ club: SchoolClub; hidden?: boolean }> = ({ club, hidden = false }) => (
  <div
    aria-hidden={hidden || undefined}
    className={`bg-white border border-gray-200 rounded-lg p-6 hover:border-blue-300 hover:shadow-sm transition-all duration-200 ${hidden ? 'invisible' : ''}`}
  >
    {/* Club Header */}
    <div className="flex items-start justify-between mb-4">
      <div className="flex-1">
        <div className="flex items-center gap-3 mb-2">
          <h4 className="text-lg font-bold text-black">
            {club.name?.charAt(0).toUpperCase() + club.name?.slice(1).toLowerCase() || 'Unnamed Club'}
          </h4>
          <span className={`px-3 py-1 rounded-full text-xs font-medium border ${
            categoryColors[club.category?.toLowerCase()] || 'bg-gray-100 text-gray-700'
          }`}>
            {club.category?.charAt(0).toUpperCase() + club.category?.slice(1).toLowerCase() || 'General'}
          </span>
        </div>
        <ClubDescription description={club.description} />
      </div>
    </div>

    {/* Club Details Grid */}
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
      <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border border-gray-100">
        <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
          <Calendar className="w-4 h-4 text-blue-600" />
        </div>
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Meeting Day</p>
          <p className="text-sm font-semibold text-black">
            {club.meeting_day?.charAt(0).toUpperCase() + club.meeting_day?.slice(1).toLowerCase() || 'TBD'}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border border-gray-100">
        <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
          <Clock className="w-4 h-4 text-blue-600" />
        </div>
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Time</p>
          <p className="text-sm font-semibold text-black">{club.meeting_time || 'TBD'}</p>
        </div>
      </div>

      <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border border-gray-100">
        <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
          <MapPin className="w-4 h-4 text-blue-600" />
        </div>
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Location</p>
          <p className="text-sm font-semibold text-black">
            {club.location?.charAt(0).toUpperCase() + club.location?.slice(1).toLowerCase() || 'TBD'}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg border border-gray-100">
        <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
          <Users className="w-4 h-4 text-blue-600" />
        </div>
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">Members</p>
          <p className="text-sm font-semibold text-black">
            {club.memberCount || 0} / {club.capacity || 30}
          </p>
        </div>
      </div>
    </div>

    {/* Club Footer */}
    <div className="flex items-center justify-end pt-4 border-t border-gray-100">
      <div className="flex items-center gap-2 bg-blue-50 px-3 py-2 rounded-lg border border-blue-200">
        <TrendingUp className="w-4 h-4 text-blue-600" />
        <span className="text-sm font-bold text-blue-700">
          {club.avgAttendance || 0}%
        </span>
        <span className="text-xs text-gray-600">attendance</span>
      </div>
    </div>
  </div>
);

interface SchoolCoCurricularsTabProps {
  clubs: SchoolClub[];
  achievements: SchoolAchievement[];
  certificates: SchoolCertificate[];
  upcomingActivities: SchoolActivity[];
  loading?: boolean;
  totalClubs: number;
  avgAttendance: number;
  clubsPage: number;
  clubsPerPage: number;
  clubsLoading?: boolean;
  onClubsPageChange: (page: number) => void;
  competitions?: SchoolCompetitionRegistration[];
  competitionsLoading?: boolean;
}

const CoCurricularsTab: React.FC<SchoolCoCurricularsTabProps> = ({
  clubs,
  certificates,
  upcomingActivities,
  loading = false,
  totalClubs,
  avgAttendance,
  clubsPage,
  clubsPerPage,
  clubsLoading = false,
  onClubsPageChange,
  competitions = [],
  competitionsLoading = false,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'clubs' | 'competitions'>('clubs');
  const [competitionsPage, setCompetitionsPage] = useState(1);
  const COMPETITIONS_PER_PAGE = 2;
  const totalClubPages = Math.max(1, Math.ceil(totalClubs / clubsPerPage));
  const totalCompetitionPages = Math.max(1, Math.ceil(competitions.length / COMPETITIONS_PER_PAGE));
  // Clamp rather than trust state directly: competitions can shrink (e.g. after
  // a refetch) leaving competitionsPage pointing past the new last page.
  const currentCompPage = Math.min(competitionsPage, totalCompetitionPages);
  const pagedCompetitions = competitions.slice(
    (currentCompPage - 1) * COMPETITIONS_PER_PAGE,
    currentCompPage * COMPETITIONS_PER_PAGE
  );
  // Derived client-side from the already-fetched competitions list (same data
  // the Competitions tab itself renders) — no new backend call. Mapped into the
  // same {title, clubName, date} shape the sidebar card already expects so the
  // card markup below needs no change beyond swapping its data source.
  const upcomingCompetitionActivities: SchoolActivity[] = competitions
    .filter((comp) => comp.competition_status === 'upcoming' && comp.competition_date)
    .sort((a, b) => new Date(a.competition_date as string).getTime() - new Date(b.competition_date as string).getTime())
    .map((comp) => ({
      title: comp.name,
      clubName: comp.venue || comp.level,
      date: new Date(comp.competition_date as string),
      type: 'competition',
    }));
  const sidebarActivities = activeSubTab === 'clubs' ? upcomingActivities : upcomingCompetitionActivities;
  const sidebarActivitiesTitle = activeSubTab === 'clubs' ? 'Upcoming Activities' : 'Upcoming Competitions';
  const sidebarActivitiesEmptyText = activeSubTab === 'clubs' ? 'No upcoming activities' : 'No upcoming competitions';
  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="bg-white border border-gray-200 rounded-lg p-6 animate-pulse">
              <div className="h-4 bg-gray-200 rounded w-3/4 mb-2"></div>
              <div className="h-8 bg-gray-200 rounded w-1/2"></div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            {[...Array(2)].map((_, i) => (
              <div key={i} className="bg-white border border-gray-200 rounded-lg p-6 animate-pulse">
                <div className="h-6 bg-gray-200 rounded w-1/3 mb-4"></div>
                <div className="space-y-3">
                  <div className="h-4 bg-gray-200 rounded"></div>
                  <div className="h-4 bg-gray-200 rounded w-2/3"></div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6">
        <h2 className="text-2xl font-bold text-gray-900 mb-2">Co-Curricular Activities</h2>
        <p className="text-gray-600">Your clubs, achievements, and extracurricular involvement</p>
      </div>

      {/* Stats Overview */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-8">
        <div className="bg-white border border-gray-200 rounded-lg p-6 hover:border-blue-300 transition-colors">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-600 mb-1">Active Clubs</p>
              <p className="text-3xl font-bold text-black">{totalClubs}</p>
            </div>
            <div className="w-12 h-12 bg-blue-50 rounded-lg flex items-center justify-center">
              <Activity className="w-6 h-6 text-blue-600" />
            </div>
          </div>
        </div>

        <div className="bg-white border border-gray-200 rounded-lg p-6 hover:border-blue-300 transition-colors">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-600 mb-1">Competitions Registered</p>
              <p className="text-3xl font-bold text-black">{competitions.length}</p>
            </div>
            <div className="w-12 h-12 bg-blue-50 rounded-lg flex items-center justify-center">
              <Trophy className="w-6 h-6 text-blue-600" />
            </div>
          </div>
        </div>

        <div className="bg-white border border-gray-200 rounded-lg p-6 hover:border-blue-300 transition-colors">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-600 mb-1">Upcoming Co-Curricular Events</p>
              <p className="text-3xl font-bold text-black">{upcomingActivities.length + upcomingCompetitionActivities.length}</p>
            </div>
            <div className="w-12 h-12 bg-blue-50 rounded-lg flex items-center justify-center">
              <Calendar className="w-6 h-6 text-blue-600" />
            </div>
          </div>
        </div>

        <div className="bg-white border border-gray-200 rounded-lg p-6 hover:border-blue-300 transition-colors">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-600 mb-1">Avg Attendance</p>
              <p className="text-3xl font-bold text-black">{avgAttendance}%</p>
            </div>
            <div className="w-12 h-12 bg-blue-50 rounded-lg flex items-center justify-center">
              <TrendingUp className="w-6 h-6 text-blue-600" />
            </div>
          </div>
        </div>
      </div>

      {/* Clubs / Competitions Toggle */}
      <div className="inline-flex items-center gap-1 bg-gray-100 p-1 rounded-lg mb-6">
        <button
          type="button"
          onClick={() => setActiveSubTab('clubs')}
          className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
            activeSubTab === 'clubs' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          <Users className="w-4 h-4" />
          Clubs
          <span className="px-1.5 py-0.5 rounded-full text-xs bg-gray-200 text-gray-700">{totalClubs}</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveSubTab('competitions')}
          className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-colors ${
            activeSubTab === 'competitions' ? 'bg-white text-blue-700 shadow-sm' : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          <Medal className="w-4 h-4" />
          Competitions
          <span className="px-1.5 py-0.5 rounded-full text-xs bg-gray-200 text-gray-700">{competitions.length}</span>
        </button>
      </div>

      {/* Main Content Grid — left side switches between Clubs/Competitions;
          the sidebar (Upcoming Activities + Certificates) stays the same in both. */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
      <div className="lg:col-span-2">
      {activeSubTab === 'clubs' ? (
        <div>
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
                <Activity className="w-5 h-5 text-blue-600" />
              </div>
              <h3 className="text-xl font-bold text-black">My Clubs</h3>
            </div>
            <div className="flex items-center gap-2 text-sm text-gray-600 bg-gray-100 px-3 py-1 rounded-full">
              <span className="w-2 h-2 bg-blue-600 rounded-full"></span>
              {totalClubs} active
            </div>
          </div>

          {totalClubs === 0 ? (
            <div className="bg-white border border-gray-200 rounded-lg p-12 text-center">
              <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <GraduationCap className="w-8 h-8 text-gray-400" />
              </div>
              <h3 className="text-lg font-semibold text-black mb-2">No Clubs Joined</h3>
              <p className="text-gray-600 max-w-sm mx-auto">
                You haven't joined any clubs yet. Explore available clubs to start your co-curricular journey.
              </p>
            </div>
          ) : (
            // Invisible filler cards (real DOM, same markup, just unpainted) pad a
            // short last page up to a full clubsPerPage count, so every page is
            // exactly the same total height and the pagination row below never
            // shifts position — same technique as the Competitions tab's
            // CompetitionCard filler (see Part AO), just using this page's own
            // first real club as the filler's dummy data source since clubs are
            // server-paginated (no full unpaginated list to pull from here).
            <div className={`space-y-6 transition-opacity ${clubsLoading ? 'opacity-50 pointer-events-none' : ''}`}>
              {clubs.map((club) => (
                <ClubCard key={club.club_id} club={club} />
              ))}
              {clubs.length > 0 && Array.from({ length: clubsPerPage - clubs.length }).map((_, i) => (
                <ClubCard key={`filler-${i}`} club={clubs[0]} hidden />
              ))}
            </div>
          )}

          {totalClubs > 0 && totalClubPages > 1 && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-gray-600">
                Showing {((clubsPage - 1) * clubsPerPage) + 1}-{Math.min(clubsPage * clubsPerPage, totalClubs)} of {totalClubs} clubs
              </p>
              <PaginationContent className="gap-1">
                <PaginationItem>
                  <PaginationPrevious
                    href="#"
                    onClick={(e) => {
                      e.preventDefault();
                      if (clubsPage > 1 && !clubsLoading) onClubsPageChange(clubsPage - 1);
                    }}
                    className={clubsPage === 1 || clubsLoading ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                  />
                </PaginationItem>
                {Array.from({ length: totalClubPages }, (_, i) => i + 1).map((pageNum) => (
                  <PaginationItem key={pageNum}>
                    <PaginationLink
                      href="#"
                      isActive={clubsPage === pageNum}
                      onClick={(e) => {
                        e.preventDefault();
                        if (pageNum !== clubsPage && !clubsLoading) onClubsPageChange(pageNum);
                      }}
                      className={clubsLoading ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                    >
                      {pageNum}
                    </PaginationLink>
                  </PaginationItem>
                ))}
                <PaginationItem>
                  <PaginationNext
                    href="#"
                    onClick={(e) => {
                      e.preventDefault();
                      if (clubsPage < totalClubPages && !clubsLoading) onClubsPageChange(clubsPage + 1);
                    }}
                    className={clubsPage === totalClubPages || clubsLoading ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                  />
                </PaginationItem>
              </PaginationContent>
            </div>
          )}
        </div>
      ) : (
        <div>
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 bg-amber-100 rounded-lg flex items-center justify-center">
                <Medal className="w-5 h-5 text-amber-600" />
              </div>
              <h3 className="text-xl font-bold text-black">My Competitions</h3>
            </div>
            <div className="flex items-center gap-2 text-sm text-gray-600 bg-gray-100 px-3 py-1 rounded-full">
              <span className="w-2 h-2 bg-amber-600 rounded-full"></span>
              {competitions.length} registered
            </div>
          </div>

          {competitionsLoading ? (
            <div className="space-y-6">
              {[...Array(2)].map((_, i) => (
                <div key={i} className="bg-white border border-gray-200 rounded-lg p-6 animate-pulse">
                  <div className="h-6 bg-gray-200 rounded w-1/2 mb-4"></div>
                  <div className="h-4 bg-gray-200 rounded mb-2"></div>
                  <div className="h-4 bg-gray-200 rounded w-2/3"></div>
                </div>
              ))}
            </div>
          ) : competitions.length === 0 ? (
            <div className="bg-white border border-gray-200 rounded-lg p-12 text-center">
              <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-4">
                <Medal className="w-8 h-8 text-gray-400" />
              </div>
              <h3 className="text-lg font-semibold text-black mb-2">No Competition Registrations</h3>
              <p className="text-gray-600 max-w-sm mx-auto">
                You haven't registered for any competitions yet.
              </p>
            </div>
          ) : (
            <>
              {/* Single-column, full-width stacked cards — matches My Clubs'
                  own list layout exactly, instead of a narrower 2-up grid.
                  Invisible filler cards (real DOM, same markup, just unpainted)
                  pad a short last page up to a full COMPETITIONS_PER_PAGE count,
                  so every page is exactly the same total height and the
                  pagination row below never shifts position — no guessed pixel
                  height involved, since the filler is literally the same card. */}
              <div className="space-y-6">
                {pagedCompetitions.map((comp) => (
                  <CompetitionCard key={comp.registration_id} comp={comp} />
                ))}
                {Array.from({ length: COMPETITIONS_PER_PAGE - pagedCompetitions.length }).map((_, i) => (
                  <CompetitionCard key={`filler-${i}`} comp={competitions[0]} hidden />
                ))}
              </div>

              {totalCompetitionPages > 1 && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-gray-600">
                    Showing {((currentCompPage - 1) * COMPETITIONS_PER_PAGE) + 1}-{Math.min(currentCompPage * COMPETITIONS_PER_PAGE, competitions.length)} of {competitions.length} competitions
                  </p>
                  <PaginationContent className="gap-1">
                    <PaginationItem>
                      <PaginationPrevious
                        href="#"
                        onClick={(e) => {
                          e.preventDefault();
                          if (currentCompPage > 1) setCompetitionsPage(currentCompPage - 1);
                        }}
                        className={currentCompPage === 1 ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                      />
                    </PaginationItem>
                    {Array.from({ length: totalCompetitionPages }, (_, i) => i + 1).map((pageNum) => (
                      <PaginationItem key={pageNum}>
                        <PaginationLink
                          href="#"
                          isActive={currentCompPage === pageNum}
                          onClick={(e) => {
                            e.preventDefault();
                            if (pageNum !== currentCompPage) setCompetitionsPage(pageNum);
                          }}
                          className="cursor-pointer"
                        >
                          {pageNum}
                        </PaginationLink>
                      </PaginationItem>
                    ))}
                    <PaginationItem>
                      <PaginationNext
                        href="#"
                        onClick={(e) => {
                          e.preventDefault();
                          if (currentCompPage < totalCompetitionPages) setCompetitionsPage(currentCompPage + 1);
                        }}
                        className={currentCompPage === totalCompetitionPages ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                      />
                    </PaginationItem>
                  </PaginationContent>
                </div>
              )}
            </>
          )}
        </div>
      )}
      </div>

      {/* Sidebar — shared by both Clubs and Competitions views; only the
          Upcoming Activities/Competitions card's title + data source switch
          with activeSubTab, everything else (Certificates, layout, sizing)
          stays identical in both. */}
      <div className="space-y-6">
        {/* Upcoming Activities / Upcoming Competitions */}
        {/* Fixed total card height (~ first My Clubs card, slightly shorter) —
            a hardcoded constant, not derived from My Clubs or its content. 390px
            was measured (pixel-scanned screenshot) to fit exactly 2 full activity
            rows (~131px each + gap) without mid-row clipping; a shorter value cut
            the 2nd row off mid-text. The header is fixed-size and the body below
            is a flex-1 scroll area, so the card's own height never changes with
            the activity count. */}
        <div className="bg-white border border-gray-200 rounded-lg p-6 h-[390px] flex flex-col">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
              <Calendar className="w-5 h-5 text-blue-600" />
            </div>
            <h3 className="text-lg font-bold text-black">{sidebarActivitiesTitle}</h3>
          </div>

          {sidebarActivities.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center">
              <div className="w-12 h-12 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-3">
                <Calendar className="w-6 h-6 text-gray-400" />
              </div>
              <p className="text-gray-600 text-sm">{sidebarActivitiesEmptyText}</p>
            </div>
          ) : (
            // Shows ~2 rows within the remaining fixed space; the rest scroll.
            <div className="flex-1 space-y-4 overflow-y-auto pr-1">
              {sidebarActivities.map((activity, idx) => (
                <div
                  key={idx}
                  className="bg-gray-50 border border-gray-100 rounded-lg p-5 border-l-4 border-l-blue-500"
                >
                  <p className="font-semibold text-black text-sm mb-1.5">
                    {activity.title?.charAt(0).toUpperCase() + activity.title?.slice(1) || 'Activity'}
                  </p>
                  <p className="text-xs text-gray-600 mb-2.5">
                    {activity.clubName?.charAt(0).toUpperCase() + activity.clubName?.slice(1).toLowerCase() || 'Club'}
                  </p>
                  <p className="text-xs text-gray-500">
                    {new Date(activity.date).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Achievements & Certificates */}
        <div className="bg-white border border-gray-200 rounded-lg p-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 bg-blue-100 rounded-lg flex items-center justify-center">
                <Award className="w-5 h-5 text-blue-600" />
              </div>
              <h3 className="text-lg font-bold text-gray-900">Certificates</h3>
            </div>
            {certificates.length > 0 && (
              <span className="px-2 py-1 bg-blue-50 text-blue-700 rounded-full text-xs font-medium">
                {certificates.length}
              </span>
            )}
          </div>

          {/* Fixed-height body: this card's size never depends on My Clubs or on
              how many certificates exist — short lists leave blank space below,
              long lists scroll, instead of resizing the card either way. */}
          {certificates.length === 0 ? (
            <div className="h-44 flex flex-col items-center justify-center text-center">
              <div className="w-12 h-12 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-3">
                <Award className="w-6 h-6 text-gray-400" />
              </div>
              <p className="text-gray-600 text-sm">No certificates earned yet</p>
            </div>
          ) : (
            <div className="h-44 space-y-3 overflow-y-auto pr-1">
              {certificates.map((cert, index) => (
                <div key={cert.certificate_id}>
                  <div className="border border-gray-200 rounded-xl p-4 hover:border-blue-300 hover:shadow-sm transition-all duration-200 bg-white">
                    {/* Header with icon and title */}
                    <div className="flex items-center gap-3 mb-2">
                      <div className="w-7 h-7 bg-blue-100 rounded-lg flex items-center justify-center flex-shrink-0">
                        <Award className="w-4 h-4 text-blue-600" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <h4 className="font-semibold text-gray-900 text-sm leading-tight truncate">
                          {cert.title?.charAt(0).toUpperCase() + cert.title?.slice(1) || 'Certificate'}
                        </h4>
                      </div>
                    </div>

                    {/* Description */}
                    <p className="text-xs text-gray-600 mb-3 pl-10 leading-relaxed line-clamp-2">
                      {cert.description}
                    </p>

                    {/* Tags and metadata */}
                    <div className="pl-10 space-y-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-1 bg-blue-50 text-blue-700 rounded-md text-xs font-medium capitalize">
                          {cert.certificate_type?.replace('_', ' ') || 'Competition'}
                        </span>
                        <span className="text-xs text-gray-500">
                          {new Date(cert.issued_date).toLocaleDateString('en-US', {
                            month: 'short',
                            year: 'numeric'
                          })}
                        </span>
                      </div>

                      {/* Rank and score */}
                      {cert.metadata?.rank && (
                        <div className="flex items-center gap-3">
                          <div className="flex items-center gap-1">
                            <span className="text-xs text-gray-500">Rank:</span>
                            <span className="text-xs font-bold text-blue-700 bg-blue-50 px-2 py-1 rounded-md">
                              #{cert.metadata.rank}
                            </span>
                          </div>
                          {cert.metadata?.score && (
                            <div className="flex items-center gap-1">
                              <span className="text-xs text-gray-500">Score:</span>
                              <span className="text-xs font-medium text-gray-700 bg-gray-100 px-2 py-1 rounded-md">
                                {cert.metadata.score}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {cert.metadata?.performance_notes && (
                        <p className="text-xs text-gray-500 italic">
                          "{cert.metadata.performance_notes}"
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Subtle separator between certificates (except last one) */}
                  {index < certificates.length - 1 && (
                    <div className="flex justify-center my-2">
                      <div className="w-8 h-px bg-gray-200"></div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      </div>
    </div>
  );
};

export default CoCurricularsTab;