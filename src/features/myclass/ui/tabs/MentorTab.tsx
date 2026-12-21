import { useState, type FC, type ReactNode } from 'react';
import {
  AlertCircle,
  Award,
  BadgeCheck,
  Briefcase,
  Calendar,
  Clock,
  Mail,
  MapPin,
  Phone,
  RefreshCw,
  UserCheck,
} from 'lucide-react';
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from '@/shared/ui/Pagination';
import { MentorSkeletonLoader } from '../modals/SkeletonLoaders';
import { useLearnerMentorData, type LearnerMentorAssignment } from '../../model/useLearnerMentorData';

const MENTORS_PER_PAGE = 2;

function formatDate(dateStr?: string | null): string {
  if (!dateStr) return 'N/A';
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function getStatusBadge(status: string) {
  if (status === 'active') {
    return { label: 'Active', className: 'bg-green-100 text-green-700 border-green-200' };
  }
  if (status === 'pending') {
    return { label: 'Upcoming', className: 'bg-blue-100 text-blue-700 border-blue-200' };
  }
  return { label: status, className: 'bg-gray-100 text-gray-700 border-gray-200' };
}

function getPageNumbers(currentPage: number, totalPages: number): Array<number | '...'> {
  if (totalPages <= 5) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }
  if (currentPage <= 3) {
    return [1, 2, 3, 4, '...', totalPages];
  }
  if (currentPage >= totalPages - 2) {
    return [1, '...', totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  }
  return [1, '...', currentPage - 1, currentPage, currentPage + 1, '...', totalPages];
}

const DetailTile: FC<{ icon: FC<{ className?: string }>; label: string; children: ReactNode }> = ({
  icon: Icon,
  label,
  children,
}) => (
  <div className="bg-gray-50 rounded-lg p-3.5 flex items-start gap-3">
    <Icon className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
    <div className="min-w-0">
      <p className="text-xs font-medium text-gray-500">{label}</p>
      {children}
    </div>
  </div>
);

const MentorCard: FC<{ assignment: LearnerMentorAssignment }> = ({ assignment }) => {
  const { mentor, period, status, assigned_date } = assignment;
  const fullName = mentor
    ? `${mentor.first_name} ${mentor.last_name}`.trim() || mentor.email || 'Assigned Mentor'
    : 'Assigned Mentor';
  const initials = fullName
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('') || 'M';
  const badge = getStatusBadge(status);
  const qualificationText = [mentor?.qualification, mentor?.specialization].filter(Boolean).join(' • ');

  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
      {/* Header: mobile-first stacked, row on sm+ */}
      <div className="p-4 sm:p-6 border-b border-gray-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3 sm:gap-4 min-w-0">
          <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-blue-600 text-white font-semibold text-base sm:text-lg flex items-center justify-center shrink-0">
            {initials}
          </div>
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-semibold text-gray-900 truncate">{fullName}</h3>
            <p className="text-sm text-gray-600 truncate">{mentor?.designation || 'Faculty Mentor'}</p>
            {mentor?.department && (
              <p className="text-xs sm:text-sm text-gray-500 truncate">{mentor.department}</p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
          {mentor?.employee_id && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-700 border border-gray-200">
              <BadgeCheck className="w-3.5 h-3.5 text-gray-500" />
              {mentor.employee_id}
            </span>
          )}
          <span className={`px-3 py-1 rounded-full text-xs font-semibold border ${badge.className}`}>
            {badge.label}
          </span>
        </div>
      </div>

      {/* Details grid: 1 col mobile -> 2 col sm -> 3 col lg */}
      <div className="p-4 sm:p-6 space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <DetailTile icon={Mail} label="Email">
            {mentor?.email ? (
              <a href={`mailto:${mentor.email}`} className="text-sm text-gray-900 hover:text-blue-600 break-all">
                {mentor.email}
              </a>
            ) : (
              <p className="text-sm text-gray-500">Not provided</p>
            )}
          </DetailTile>

          <DetailTile icon={Phone} label="Phone">
            {mentor?.phone ? (
              <a href={`tel:${mentor.phone}`} className="text-sm text-gray-900 hover:text-blue-600 break-all">
                {mentor.phone}
              </a>
            ) : (
              <p className="text-sm text-gray-500">Not provided</p>
            )}
          </DetailTile>

          <DetailTile icon={Award} label="Qualification & Specialization">
            <p className={`text-sm ${qualificationText ? 'text-gray-900' : 'text-gray-500'}`}>
              {qualificationText || 'Not specified'}
            </p>
          </DetailTile>

          <DetailTile icon={Briefcase} label="Experience">
            {mentor?.experience_years !== null && mentor?.experience_years !== undefined ? (
              <p className="text-sm text-gray-900">
                {mentor.experience_years} {mentor.experience_years === 1 ? 'year' : 'years'}
              </p>
            ) : (
              <p className="text-sm text-gray-500">Not specified</p>
            )}
          </DetailTile>

          {period && (
            <DetailTile icon={Calendar} label="Mentoring Period">
              <p className="text-sm font-medium text-gray-900">
                {formatDate(period.start_date)} - {formatDate(period.end_date)}
              </p>
              {period.academic_year && (
                <p className="text-xs text-gray-500 mt-0.5">Academic Year: {period.academic_year}</p>
              )}
            </DetailTile>
          )}

          <DetailTile icon={MapPin} label="Office Location">
            <p className={`text-sm ${period?.office_location ? 'text-gray-900' : 'text-gray-500'}`}>
              {period?.office_location || 'Not specified'}
            </p>
          </DetailTile>

          <DetailTile icon={Clock} label="Available Hours">
            <p className={`text-sm ${period?.available_hours ? 'text-gray-900' : 'text-gray-500'}`}>
              {period?.available_hours || 'Not specified'}
            </p>
          </DetailTile>
        </div>

        {(assigned_date || mentor?.date_of_joining) && (
          <div className="pt-2 border-t border-gray-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs text-gray-400">
            {assigned_date && <span>Assigned on {formatDate(assigned_date)}</span>}
            {mentor?.date_of_joining && (
              <span>Faculty joined {formatDate(mentor.date_of_joining)}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const MentorTab: FC = () => {
  const { assignments, loading, error, refetch } = useLearnerMentorData(true);
  const [currentPage, setCurrentPage] = useState(1);

  if (loading) {
    return <MentorSkeletonLoader />;
  }

  if (error) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-xl p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-red-600 mt-0.5 shrink-0" />
          <div>
            <h3 className="text-sm font-semibold text-red-900">Unable to load assigned mentor</h3>
            <p className="text-sm text-red-700 mt-1">{error}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={refetch}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-red-700 bg-white border border-red-300 rounded-lg hover:bg-red-50 transition-colors self-start sm:self-center"
        >
          <RefreshCw className="w-4 h-4" />
          Try Again
        </button>
      </div>
    );
  }

  const totalPages = Math.max(1, Math.ceil(assignments.length / MENTORS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * MENTORS_PER_PAGE;
  const paginatedAssignments = assignments.slice(startIndex, startIndex + MENTORS_PER_PAGE);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h2 className="text-lg sm:text-xl font-semibold text-gray-900">My Mentor</h2>
          <p className="text-sm text-gray-500">
            View your assigned faculty mentor and consultation schedule
          </p>
        </div>
      </div>

      {assignments.length === 0 ? (
        <div className="text-center py-12 px-4 bg-gray-50 rounded-xl border border-gray-200">
          <UserCheck className="w-12 h-12 text-gray-300 mx-auto mb-3" />
          <h3 className="text-base sm:text-lg font-medium text-gray-900 mb-1">No Mentor Assigned Yet</h3>
          <p className="text-sm text-gray-500 max-w-md mx-auto">
            Your college administrator has not assigned a mentor to you yet. Check back once your allocation is complete.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="space-y-4">
            {paginatedAssignments.map((assignment) => (
              <MentorCard key={assignment.id} assignment={assignment} />
            ))}
          </div>

          {totalPages > 1 && (
            <div className="pt-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <p className="text-xs sm:text-sm text-gray-500 text-center sm:text-left">
                Showing {startIndex + 1}-{Math.min(startIndex + MENTORS_PER_PAGE, assignments.length)} of{' '}
                {assignments.length} mentors
              </p>
              <Pagination className="mx-0 w-auto">
                <PaginationContent className="flex flex-wrap items-center justify-center gap-1">
                  <PaginationItem>
                    <PaginationPrevious
                      href="#"
                      onClick={(e) => {
                        e.preventDefault();
                        if (safePage > 1) setCurrentPage(safePage - 1);
                      }}
                      aria-disabled={safePage === 1}
                      className={safePage === 1 ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                    />
                  </PaginationItem>
                  {getPageNumbers(safePage, totalPages).map((pageNum, index) => (
                    <PaginationItem key={`${pageNum}-${index}`}>
                      {pageNum === '...' ? (
                        <PaginationEllipsis />
                      ) : (
                        <PaginationLink
                          href="#"
                          onClick={(e) => {
                            e.preventDefault();
                            setCurrentPage(pageNum);
                          }}
                          isActive={safePage === pageNum}
                          className="cursor-pointer min-w-[40px] text-center"
                        >
                          {pageNum}
                        </PaginationLink>
                      )}
                    </PaginationItem>
                  ))}
                  <PaginationItem>
                    <PaginationNext
                      href="#"
                      onClick={(e) => {
                        e.preventDefault();
                        if (safePage < totalPages) setCurrentPage(safePage + 1);
                      }}
                      aria-disabled={safePage === totalPages}
                      className={safePage === totalPages ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                    />
                  </PaginationItem>
                </PaginationContent>
              </Pagination>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default MentorTab;
