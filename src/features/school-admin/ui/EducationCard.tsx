import React from 'react';
import { Award, Building2, Calendar, Clock, Eye, GraduationCap, Mail } from 'lucide-react';
import type { PendingEducation } from '../model/types';

interface EducationCardProps {
  education: PendingEducation;
  onView: (education: PendingEducation) => void;
  formatSubmissionDate: (createdAt?: string, fallbackDate?: string) => string;
}

const getInitials = (name?: string) =>
  (name || 'U')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || 'U';

const STATUS_STYLES: Record<string, string> = {
  pending: 'border-amber-200 bg-amber-50 text-amber-700',
  approved: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  rejected: 'border-rose-200 bg-rose-50 text-rose-700',
};

const EducationCard: React.FC<EducationCardProps> = ({
  education,
  onView,
  formatSubmissionDate,
}) => {
  const normalizedStatus = (education.approval_status || 'pending').toLowerCase();

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-gray-100 bg-white shadow-sm transition-all hover:border-blue-100 hover:shadow-md">
      <div className="flex items-center justify-between gap-4 bg-blue-50/60 px-5 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-100 text-sm font-semibold text-blue-600">
            {getInitials(education.learner_name)}
          </div>
          <h3 className="text-sm font-semibold text-gray-900 truncate">
            {education.learner_name || 'Unknown Learner'}
          </h3>
        </div>
        <div className="flex flex-shrink-0 items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium capitalize ${
              STATUS_STYLES[normalizedStatus] || STATUS_STYLES.pending
            }`}
          >
            <Clock className="w-3 h-3" />
            {normalizedStatus}
          </span>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-4 px-5 py-4">
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm text-gray-600">
            <Mail className="w-4 h-4 text-gray-400 flex-shrink-0" />
            <span className="truncate">{education.learner_email || 'No email'}</span>
          </div>
          <div className="flex items-center gap-2 text-sm text-gray-900 font-medium">
            <GraduationCap className="w-4 h-4 text-gray-400 flex-shrink-0" />
            <span className="truncate">{education.degree || education.level || 'Education'}</span>
          </div>
          {(education.university || education.school_name) && (
            <div className="flex items-center gap-2 text-sm text-gray-600">
              <Building2 className="w-4 h-4 text-gray-400 flex-shrink-0" />
              <span className="truncate">{education.university || education.school_name}</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            {education.year_of_passing && (
              <div className="flex items-center gap-2 text-sm text-gray-600">
                <Calendar className="w-4 h-4 text-gray-400 flex-shrink-0" />
                <span className="truncate">Year: {education.year_of_passing}</span>
              </div>
            )}
            {(education.cgpa || education.grade) && (
              <div className="flex items-center gap-2 text-sm text-gray-600">
                <Award className="w-4 h-4 text-gray-400 flex-shrink-0" />
                <span className="truncate">Score: {education.cgpa || education.grade}</span>
              </div>
            )}
          </div>
        </div>

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
          <div className="flex items-center gap-1.5 text-xs text-gray-400">
            <Calendar className="h-3.5 w-3.5" />
            {formatSubmissionDate(education.created_at)}
          </div>
          <button
            type="button"
            onClick={() => onView(education)}
            className="flex flex-shrink-0 items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-blue-700"
          >
            <Eye className="w-4 h-4" />
            View Details
          </button>
        </div>
      </div>
    </div>
  );
};

export default EducationCard;
