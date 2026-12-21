import {
    AcademicCapIcon,
    ChartBarIcon,
    ChevronDownIcon,
    ClipboardDocumentListIcon,
    EyeIcon,
    FunnelIcon,
    SparklesIcon,
    Squares2X2Icon,
    TableCellsIcon,
    XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useState } from 'react';
import { SearchBar } from '@/shared/ui';
import {
  AssessmentReportDrawer,
  buildAssessmentFilterOptions,
  computeAssessmentStats,
  countActiveAssessmentFilters,
  EMPTY_ASSESSMENT_FILTERS,
  filterAndSortAssessmentResults,
  getAssessmentCardSummary,
  type AssessmentResultsFilterState,
  type ScoreRange,
  type BadgeTone,
} from '@/features/assessment';

import { apiPost } from '@/shared/api/apiClient';
import { formatStreamId } from '@/shared/lib/utils/formatters';
import { getLogger } from '@/shared/config/logging';

import { useUser } from '@/shared/model/authStore';
const logger = getLogger('school-admin-assessment-results');

// Types
interface AssessmentResult {
  id: string;
  learner_id: string;
  grade_level?: string | null;
  stream_id: string | null;
  riasec_code: string | null;
  aptitude_overall: number | null;
  employability_readiness: string | null;
  knowledge_score: number | null;
  status: string;
  created_at: string;
  learner_name: string | null;
  learner_email: string | null;
  school_id: string | null;
  school_name: string | null;
  career_fit: any;
  skill_gap: any;
  gemini_results: any;
  overall_summary: any;
  platform_courses: any;
  roadmap: any;
  enrollmentNumber: string | null;
  learner_grade: string | null;
  program_id: string | null;
  program_name: string | null;
  stream_name: string | null;
  riasec_scores: any;
  aptitude_scores: any;
  profile_snapshot: any;
}

// Filter Section Component
const FilterSection = ({ title, children, defaultOpen = false }: any) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  return (
    <div className="border-b border-gray-200 py-4">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center justify-between w-full text-left"
      >
        <span className="text-sm font-medium text-gray-900">{title}</span>
        <ChevronDownIcon
          className={`h-4 w-4 transition-transform ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>
      {isOpen && <div className="mt-3">{children}</div>}
    </div>
  );
};

// Checkbox Group Component
const CheckboxGroup = ({ options, selectedValues, onChange }: any) => {
  return (
    <div className="space-y-2 max-h-48 overflow-y-auto">
      {options.map((option: any) => (
        <label key={option.value} className="flex items-center">
          <input
            type="checkbox"
            checked={selectedValues.includes(option.value)}
            onChange={(e) => {
              if (e.target.checked) {
                onChange([...selectedValues, option.value]);
              } else {
                onChange(selectedValues.filter((v: string) => v !== option.value));
              }
            }}
            className="h-4 w-4 text-indigo-600 focus:ring-indigo-500 border-gray-300 rounded"
          />
          <span className="ml-2 text-sm text-gray-700">{option.label}</span>
          {option.count !== undefined && (
            <span className="ml-auto text-xs text-gray-500">({option.count})</span>
          )}
        </label>
      ))}
    </div>
  );
};

// Score Range Group Component (matches LearnerAdmissions / LearnerDataAdmission)
const ScoreRangeGroup = ({
  value,
  onChange,
}: {
  value: ScoreRange;
  onChange: (next: ScoreRange) => void;
}) => {
  const [minScore, maxScore] = value;
  return (
    <div className="space-y-3">
      <div>
        <label className="block text-sm text-gray-700 mb-1">
          Min Score: {minScore}%
        </label>
        <input
          type="range"
          min="0"
          max="100"
          value={minScore}
          onChange={(e) => {
            const nextMin = parseInt(e.target.value, 10);
            onChange([nextMin, Math.max(nextMin, maxScore)]);
          }}
          className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer"
        />
      </div>
      <div>
        <label className="block text-sm text-gray-700 mb-1">
          Max Score: {maxScore}%
        </label>
        <input
          type="range"
          min="0"
          max="100"
          value={maxScore}
          onChange={(e) => {
            const nextMax = parseInt(e.target.value, 10);
            onChange([Math.min(minScore, nextMax), nextMax]);
          }}
          className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer"
        />
      </div>
    </div>
  );
};

// Score Badge Component
const ScoreBadge = ({ score, label }: { score: number | null; label: string }) => {
  const getScoreColor = (s: number | null) => {
    if (s === null) return 'bg-gray-100 text-gray-600';
    if (s >= 80) return 'bg-green-100 text-green-700';
    if (s >= 60) return 'bg-blue-100 text-blue-700';
    if (s >= 40) return 'bg-yellow-100 text-yellow-700';
    return 'bg-red-100 text-red-700';
  };

  return (
    <div className="flex flex-col items-center">
      <span
        className={`px-2 py-1 rounded-full text-xs font-semibold ${getScoreColor(score)}`}
      >
        {score !== null ? `${score}%` : 'N/A'}
      </span>
      <span className="text-xs text-gray-500 mt-1">{label}</span>
    </div>
  );
};

// Readiness Badge Component
const BADGE_TONE_CLASSES: Record<BadgeTone, string> = {
  green: 'bg-green-100 text-green-700 border-green-200',
  blue: 'bg-blue-100 text-blue-700 border-blue-200',
  yellow: 'bg-yellow-100 text-yellow-700 border-yellow-200',
  red: 'bg-red-100 text-red-700 border-red-200',
  gray: 'bg-gray-100 text-gray-600 border-gray-200',
};

const ReadinessBadge = ({ readiness, tone }: { readiness: string | null; tone?: BadgeTone }) => {
  const getReadinessStyle = (r: string | null) => {
    if (tone) return BADGE_TONE_CLASSES[tone];
    switch (r?.toLowerCase()) {
      case 'high':
        return BADGE_TONE_CLASSES.green;
      case 'medium':
        return BADGE_TONE_CLASSES.yellow;
      case 'low':
        return BADGE_TONE_CLASSES.red;
      default:
        return BADGE_TONE_CLASSES.gray;
    }
  };

  return (
    <span
      title={readiness || 'N/A'}
      className={`px-2 py-1 rounded-full text-xs font-medium border max-w-[140px] truncate inline-block ${getReadinessStyle(readiness)}`}
    >
      {readiness || 'N/A'}
    </span>
  );
};

// Assessment Card Component
const AssessmentCard = ({
  result,
  onView,
}: {
  result: AssessmentResult;
  onView: () => void;
}) => {
  const summary = getAssessmentCardSummary(result);
  return (
    <div className="group bg-white rounded-xl border border-gray-200 hover:border-gray-300 hover:shadow-lg transition-all duration-300 overflow-hidden flex flex-col">
      {/* Header with gradient */}
      <div className="bg-gray-50 p-4 border-b border-gray-100">
        <div className="flex items-start justify-between">
          <div className="flex items-center space-x-3 flex-1 min-w-0">
            <div className="w-12 h-12 bg-gradient-to-br from-blue-500 to-blue-600 rounded-full flex items-center justify-center flex-shrink-0">
              <span className="text-white font-semibold text-lg">
                {result.learner_name?.charAt(0)?.toUpperCase() || '?'}
              </span>
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="font-semibold text-gray-900 truncate group-hover:text-blue-600 transition-colors">
                {result.learner_name || 'Unknown Learner'}
              </h3>
              <p className="text-sm text-gray-600 truncate">{result.learner_email}</p>
            </div>
          </div>
          <div className="flex flex-col items-end space-y-1 ml-3">
            <span className="text-xs font-medium px-2 py-1 bg-blue-100 text-blue-700 rounded-full">
              {formatStreamId(result.stream_id) || 'N/A'}
            </span>
            <span
              className={`text-xs px-2 py-0.5 rounded-full ${
                result.status === 'completed'
                  ? 'bg-green-100 text-green-700'
                  : 'bg-yellow-100 text-yellow-700'
              }`}
            >
              {result.status}
            </span>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="p-4 flex-1 flex flex-col">
        {/* RIASEC Code (or Grade Level for Middle School) */}
        {result.riasec_code ? (
          <div className="mb-4 pb-3 border-b border-gray-100">
            <div className="flex items-center gap-2 mb-2">
              <div className="bg-blue-50 rounded-lg p-1">
                <SparklesIcon className="h-4 w-4 text-blue-500" />
              </div>
              <span className="text-xs font-medium text-gray-700">RIASEC Code</span>
            </div>
            <div className="flex gap-1">
              {result.riasec_code
                .split('')
                .slice(0, 6)
                .map((letter, idx) => (
                  <span
                    key={idx}
                    className="w-7 h-7 flex items-center justify-center bg-blue-50 text-blue-700 font-bold text-sm rounded"
                  >
                    {letter}
                  </span>
                ))}
            </div>
          </div>
        ) : summary.band === 'middle' ? (
          <div className="mb-4 pb-3 border-b border-gray-100">
            <div className="flex items-center gap-2 mb-2">
              <div className="bg-blue-50 rounded-lg p-1">
                <AcademicCapIcon className="h-4 w-4 text-blue-500" />
              </div>
              <span className="text-xs font-medium text-gray-700">Grade</span>
            </div>
            <div className="flex gap-1">
              <span className="h-7 inline-flex items-center px-2.5 bg-blue-50 text-blue-700 font-semibold text-sm rounded">
                {result.learner_grade || 'Middle School'}
              </span>
            </div>
          </div>
        ) : null}

        {/* Scores */}
        <div className="mt-auto">
        <div className="flex justify-between items-center mb-4">
          <ScoreBadge score={result.aptitude_overall} label="Aptitude" />
          <ScoreBadge score={summary.secondaryScore.score} label={summary.secondaryScore.label} />
          <div className="flex flex-col items-center">
            <ReadinessBadge readiness={summary.statusBadge.value} tone={summary.statusBadge.tone} />
            <span className="text-xs text-gray-500 mt-1">{summary.statusBadge.label}</span>
          </div>
        </div>

        <div className="flex items-center justify-between pt-3 border-t border-gray-100">
          <span className="text-xs text-gray-500">
            {new Date(result.created_at).toLocaleDateString('en-US', {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
            })}
          </span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onView();
            }}
            className="inline-flex items-center px-3 py-1.5 bg-blue-50 text-blue-700 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors text-xs font-medium"
          >
            <div className="bg-blue-100 rounded p-0.5 mr-1.5">
              <EyeIcon className="h-3.5 w-3.5 text-blue-600" />
            </div>
            View Details
          </button>
        </div>
        </div>
      </div>
    </div>
  );
};

/* OLD Detail Modal Component - Commented out, replaced with AssessmentReportDrawer
const AssessmentDetailModal = ({
  result,
  isOpen,
  onClose,
  navigate,
}: {
  result: AssessmentResult | null;
  isOpen: boolean;
  onClose: () => void;
  navigate: any;
}) => {
  if (!isOpen || !result) return null;

  const gemini = result.gemini_results || {};
  const careerFit = result.career_fit || gemini.careerFit || null;
  const skillGap = result.skill_gap || gemini.skillGap || null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex items-center justify-center min-h-screen px-4 pt-4 pb-20 text-center sm:p-0">
        <div
          className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity"
          onClick={onClose}
        />

        <div className="relative bg-white rounded-2xl text-left overflow-hidden shadow-xl transform transition-all sm:my-8 sm:max-w-4xl sm:w-full">
          <div className="bg-gradient-to-r from-indigo-600 to-purple-600 px-6 py-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-4">
                <div className="w-14 h-14 bg-white/20 rounded-full flex items-center justify-center">
                  <UserIcon className="h-7 w-7 text-white" />
                </div>
                <div>
                  <h3 className="text-xl font-bold text-white">
                    {result.learner_name || 'Unknown Learner'}
                  </h3>
                  <p className="text-indigo-100 text-sm">{result.learner_email}</p>
                </div>
              </div>
              <button
                onClick={onClose}
                className="text-white/80 hover:text-white p-2 rounded-full hover:bg-white/10"
              >
                <XMarkIcon className="h-6 w-6" />
              </button>
            </div>
          </div>
          ... rest of modal content ...
        </div>
      </div>
    </div>
  );
};
END OF OLD Detail Modal Component */

// Main Component
const SchoolAdminAssessmentResults: React.FC = () => {
  // @ts-ignore - AuthContext is a .jsx file
  const user = useUser();

  // State
  const [results, setResults] = useState<AssessmentResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [schoolName, setSchoolName] = useState<string>('');

  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage] = useState(9);
  const [showFilters, setShowFilters] = useState(false);
  const [sortBy, setSortBy] = useState('date');

  const [selectedResult, setSelectedResult] = useState<AssessmentResult | null>(null);
  const [showDetailModal, setShowDetailModal] = useState(false);

  const [filters, setFilters] = useState<AssessmentResultsFilterState>(EMPTY_ASSESSMENT_FILTERS);

  // Test connection via API
  const testConnection = async () => {
    try {
      logger.info('Testing connection');
      const resp: any = await apiPost('/school-admin/actions', { action: 'testConnection' });
      logger.info('Connection test result', { ok: !!resp.data?.connected });
      return resp.data?.connected === true;
    } catch (err) {
      logger.error('Connection test failed', err as Error);
      return false;
    }
  };

  // Fetch assessment results for this school only
  const fetchResults = async () => {
    try {
      setLoading(true);
      setError(null);

      // Get current user's email
      const userEmail = user?.email;
      if (!userEmail) {
        logger.error('User not authenticated');
        setError('User not authenticated. Please log in again.');
        setLoading(false);
        return;
      }

      logger.info('Fetching results for user', { userEmail });

      // Fetch assessment results via API
      const resp: any = await apiPost('/school-admin/actions', { action: 'fetchAssessmentResults' });

      if (!resp.data?.results && !resp.data?.schoolName) {
        setError('No school associated with your account. Please contact support.');
        setLoading(false);
        return;
      }

      const { schoolName, results } = resp.data;
      setSchoolName(schoolName);
      setResults(results || []);
    } catch (err: any) {
      logger.error('Error fetching assessment results', err);
      setError(err?.message || 'Failed to load assessment results');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    logger.info('Auth Debug - School Admin Assessment Results', { 
      hasUser: !!user, 
      userEmail: user?.email, 
      authenticated: !!user 
    });
    
    if (user?.email) {
      logger.info('User authenticated, fetching results');
      fetchResults();
    } else {
      logger.warn('User not authenticated');
      setError('Please log in to view assessment results');
      setLoading(false);
    }
  }, [user?.email]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, filters, sortBy]);

  const filterOptions = useMemo(() => buildAssessmentFilterOptions(results), [results]);

  const filteredResults = useMemo(
    () => filterAndSortAssessmentResults(results, { searchQuery, filters, sortBy }),
    [results, searchQuery, filters, sortBy],
  );

  // Pagination
  const totalPages = Math.ceil(filteredResults.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const paginatedResults = filteredResults.slice(startIndex, endIndex);

  const handleViewResult = (result: AssessmentResult) => {
    setSelectedResult(result);
    setShowDetailModal(true);
  };

  const handleClearFilters = () => {
    setFilters(EMPTY_ASSESSMENT_FILTERS);
  };

  const activeFilterCount = countActiveAssessmentFilters(filters);

  // Stats
  const stats = useMemo(() => computeAssessmentStats(filteredResults), [filteredResults]);

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto mb-4"></div>
          <p className="text-gray-600">Loading assessment results...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-gray-50">
      {/* Header */}
      <div className="p-6 bg-white border-b border-gray-200">
        <div className="flex items-center justify-between mb-9">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              Learner Assessment Results
            </h1>
            <p className="text-sm text-gray-600 mt-1">
              View personal assessment results for {schoolName || 'your school'}
            </p>
          </div>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-4 gap-5 mb-10">
          <div className="bg-indigo-50 rounded-xl p-5 hover:shadow-md transition-all duration-200 h-24 flex items-center justify-between">
            <div>
              <p className="text-sm text-indigo-600 font-medium mb-1">Total Assessments</p>
              <p className="text-2xl font-bold text-indigo-700">{stats.total}</p>
            </div>
            <div className="bg-indigo-100 rounded-lg p-3">
              <ClipboardDocumentListIcon className="h-6 w-6 text-indigo-600" />
            </div>
          </div>
          <div className="bg-green-50 rounded-xl p-5 hover:shadow-md transition-all duration-200 h-24 flex items-center justify-between">
            <div>
              <p className="text-sm text-green-600 font-medium mb-1">Completed</p>
              <p className="text-2xl font-bold text-green-700">{stats.completed}</p>
            </div>
            <div className="bg-green-100 rounded-lg p-3">
              <ChartBarIcon className="h-6 w-6 text-green-600" />
            </div>
          </div>
          <div className="bg-blue-50 rounded-xl p-5 hover:shadow-md transition-all duration-200 h-24 flex items-center justify-between">
            <div>
              <p className="text-sm text-blue-600 font-medium mb-1">Avg Aptitude</p>
              <p className="text-2xl font-bold text-blue-700">{stats.avgAptitude}%</p>
            </div>
            <div className="bg-blue-100 rounded-lg p-3">
              <AcademicCapIcon className="h-6 w-6 text-blue-600" />
            </div>
          </div>
          <div className="bg-purple-50 rounded-xl p-5 hover:shadow-md transition-all duration-200 h-24 flex items-center justify-between">
            <div>
              <p className="text-sm text-purple-600 font-medium mb-1">{stats.fourthKpi.label}</p>
              <p className="text-2xl font-bold text-purple-700">{stats.fourthKpi.value}</p>
            </div>
            <div className="bg-purple-100 rounded-lg p-3">
              <SparklesIcon className="h-6 w-6 text-purple-600" />
            </div>
          </div>
        </div>

        {/* Search and Controls */}
        <div className="flex items-center gap-4">
          <div className="flex-1 max-w-3xl">
            <SearchBar
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search by name, email, stream, RIASEC code..."
              size="md"
            />
          </div>

          <button
            onClick={() => setShowFilters(!showFilters)}
            className="inline-flex items-center px-4 py-2.5 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 transition-colors"
          >
            <FunnelIcon className="h-4 w-4 mr-2" />
            Filters
            {activeFilterCount > 0 && (
              <span className="ml-2 inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-indigo-600 rounded-full">
                {activeFilterCount}
              </span>
            )}
          </button>

          <div className="flex rounded-lg shadow-sm border border-gray-300">
            <button
              onClick={() => setViewMode('grid')}
              className={`px-3 py-2.5 text-sm font-medium rounded-l-lg transition-colors ${
                viewMode === 'grid'
                  ? 'bg-indigo-50 border-indigo-300 text-indigo-700 border'
                  : 'bg-white text-gray-700 hover:bg-gray-50'
              }`}
            >
              <Squares2X2Icon className="h-4 w-4" />
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={`px-3 py-2.5 text-sm font-medium rounded-r-lg border-l transition-colors ${
                viewMode === 'table'
                  ? 'bg-indigo-50 border-indigo-300 text-indigo-700 border-t border-r border-b'
                  : 'bg-white text-gray-700 hover:bg-gray-50 border-gray-300'
              }`}
            >
              <TableCellsIcon className="h-4 w-4" />
            </button>
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="text-sm border border-gray-300 rounded-lg px-3 py-2.5 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-colors"
          >
            <option value="date">Sort: Latest</option>
            <option value="name">Sort: Name</option>
            <option value="aptitude">Sort: Aptitude Score</option>
            <option value="knowledge">{stats.secondarySortLabel}</option>
          </select>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Filters Sidebar */}
        {showFilters && (
          <div className="w-72 bg-white border-r border-gray-200 overflow-y-auto">
            <div className="p-4">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-medium text-gray-900">Filters</h2>
                <button
                  onClick={handleClearFilters}
                  className="text-sm text-indigo-600 hover:text-indigo-700"
                >
                  Clear all
                </button>
              </div>

              <FilterSection title="Stream" defaultOpen>
                <CheckboxGroup
                  options={filterOptions.streams}
                  selectedValues={filters.streams}
                  onChange={(values: string[]) =>
                    setFilters({ ...filters, streams: values })
                  }
                />
              </FilterSection>

              {filterOptions.grades.length > 0 && (
                <FilterSection title="Grade" defaultOpen>
                  <CheckboxGroup
                    options={filterOptions.grades}
                    selectedValues={filters.grades}
                    onChange={(values: string[]) =>
                      setFilters({ ...filters, grades: values })
                    }
                  />
                </FilterSection>
              )}

              <FilterSection title="Status">
                <CheckboxGroup
                  options={filterOptions.statuses}
                  selectedValues={filters.statuses}
                  onChange={(values: string[]) =>
                    setFilters({ ...filters, statuses: values })
                  }
                />
              </FilterSection>

              {(
                [
                  { title: 'Aptitude Score', key: 'aptitudeRange', enabled: filterOptions.hasAptitudeScores },
                  { title: 'Knowledge Score', key: 'knowledgeRange', enabled: filterOptions.hasKnowledgeScores },
                  { title: 'Capability Score', key: 'capabilityRange', enabled: filterOptions.hasCapabilityScores },
                ] as const
              )
                .filter((item) => item.enabled)
                .map((item) => (
                  <FilterSection key={item.key} title={item.title}>
                    <ScoreRangeGroup
                      value={filters[item.key]}
                      onChange={(next) => setFilters({ ...filters, [item.key]: next })}
                    />
                  </FilterSection>
                ))}

              {filterOptions.growthStatuses.length > 0 && (
                <FilterSection title="Growth Status" defaultOpen>
                  <CheckboxGroup
                    options={filterOptions.growthStatuses}
                    selectedValues={filters.growthStatuses}
                    onChange={(values: string[]) =>
                      setFilters({ ...filters, growthStatuses: values })
                    }
                  />
                </FilterSection>
              )}

              {filterOptions.topCapabilities.length > 0 && (
                <FilterSection title="Top Capability">
                  <CheckboxGroup
                    options={filterOptions.topCapabilities}
                    selectedValues={filters.topCapabilities}
                    onChange={(values: string[]) =>
                      setFilters({ ...filters, topCapabilities: values })
                    }
                  />
                </FilterSection>
              )}

              {filterOptions.highSchoolFocus.length > 0 && (
                <FilterSection title="Stream / Career Focus" defaultOpen>
                  <CheckboxGroup
                    options={filterOptions.highSchoolFocus}
                    selectedValues={filters.highSchoolFocus}
                    onChange={(values: string[]) =>
                      setFilters({ ...filters, highSchoolFocus: values })
                    }
                  />
                </FilterSection>
              )}

              {filterOptions.readiness.length > 0 && (
                <FilterSection title="Employability Readiness">
                  <CheckboxGroup
                    options={filterOptions.readiness}
                    selectedValues={filters.readiness}
                    onChange={(values: string[]) =>
                      setFilters({ ...filters, readiness: values })
                    }
                  />
                </FilterSection>
              )}
            </div>
          </div>
        )}

        {/* Main Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {error ? (
            <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-center">
              <div className="bg-red-100 rounded-full w-12 h-12 flex items-center justify-center mx-auto mb-4">
                <XMarkIcon className="h-6 w-6 text-red-600" />
              </div>
              <h3 className="text-lg font-semibold text-red-900 mb-2">Error Loading Results</h3>
              <p className="text-red-800 mb-4">{error}</p>
              <div className="flex gap-3 justify-center">
                <button
                  onClick={fetchResults}
                  className="inline-flex items-center px-4 py-2 bg-red-600 text-white text-sm font-medium rounded-lg hover:bg-red-700 transition-colors"
                >
                  Try Again
                </button>
                <button
                  onClick={testConnection}
                  className="inline-flex items-center px-4 py-2 bg-gray-600 text-white text-sm font-medium rounded-lg hover:bg-gray-700 transition-colors"
                >
                  Test Connection
                </button>
                {error.includes('Authentication') && (
                  <button
                    onClick={() => window.location.href = '/login'}
                    className="inline-flex items-center px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 transition-colors"
                  >
                    Re-login
                  </button>
                )}
              </div>
            </div>
          ) : paginatedResults.length === 0 ? (
            <div className="text-center py-16">
              <div className="bg-gray-50 rounded-full w-20 h-20 flex items-center justify-center mx-auto mb-6">
                <ClipboardDocumentListIcon className="h-10 w-10 text-gray-300" />
              </div>
              <h3 className="text-lg font-semibold text-gray-900 mb-2">
                No assessment results found
              </h3>
              <p className="text-sm text-gray-500 mb-6 max-w-md mx-auto">
                {searchQuery || activeFilterCount > 0
                  ? 'Try adjusting your search terms or clearing filters to see more results.'
                  : 'No learner assessments have been completed yet. Results will appear here once learners complete their assessments.'}
              </p>
              {activeFilterCount > 0 && (
                <button
                  onClick={handleClearFilters}
                  className="inline-flex items-center px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700 transition-colors"
                >
                  Clear all filters
                </button>
              )}
            </div>
          ) : (
            <>
              {/* <div className="mb-6 text-sm text-gray-600 flex items-center justify-between">
                <span>
                  Showing {startIndex + 1}-
                  {Math.min(endIndex, filteredResults.length)} of{' '}
                  {filteredResults.length} results
                </span>
                {totalPages > 1 && (
                  <span className="text-xs text-gray-500">
                    Page {currentPage} of {totalPages}
                  </span>
                )}
              </div> */}

              {viewMode === 'grid' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {paginatedResults.map((result) => (
                    <AssessmentCard
                      key={result.id}
                      result={result}
                      onView={() => handleViewResult(result)}
                    />
                  ))}
                </div>
              ) : (
                <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
                  <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gradient-to-r from-gray-50 to-gray-100">
                      <tr>
                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                          Learner
                        </th>
                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                          Stream
                        </th>
                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                          RIASEC
                        </th>
                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                          Aptitude
                        </th>
                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                          Knowledge
                        </th>
                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                          Readiness
                        </th>
                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                          Date
                        </th>
                        <th className="px-6 py-4 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-200">
                      {paginatedResults.map((result, index) => {
                        const summary = getAssessmentCardSummary(result);
                        return (
                        <tr key={result.id} className={`hover:bg-gray-50 transition-colors ${index % 2 === 0 ? 'bg-white' : 'bg-gray-25'}`}>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <div className="flex items-center">
                              <div className="w-10 h-10 bg-gradient-to-br from-blue-500 to-blue-600 rounded-full flex items-center justify-center">
                                <span className="text-white font-semibold text-sm">
                                  {result.learner_name?.charAt(0)?.toUpperCase() ||
                                    '?'}
                                </span>
                              </div>
                              <div className="ml-4">
                                <div className="text-sm font-medium text-gray-900">
                                  {result.learner_name || 'Unknown'}
                                </div>
                                <div className="text-sm text-gray-500">
                                  {result.learner_email}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <span className="px-2 py-1 text-xs font-medium bg-blue-100 text-blue-700 rounded-full">
                              {formatStreamId(result.stream_id) || 'N/A'}
                            </span>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm font-mono font-bold text-blue-600">
                            {result.riasec_code || '-'}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                            {result.aptitude_overall !== null
                              ? `${result.aptitude_overall}%`
                              : '-'}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                            {summary.secondaryScore.score !== null ? (
                              <span>
                                {summary.secondaryScore.score}%
                                {summary.band !== 'comprehensive' && (
                                  <span className="ml-1 text-xs font-normal text-gray-500">
                                    ({summary.secondaryScore.label})
                                  </span>
                                )}
                              </span>
                            ) : '-'}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <ReadinessBadge
                              readiness={summary.statusBadge.value}
                              tone={summary.statusBadge.tone}
                            />
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                            {new Date(result.created_at).toLocaleDateString()}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <button
                              onClick={() => handleViewResult(result)}
                              className="inline-flex items-center px-3 py-1.5 bg-blue-50 text-blue-700 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors text-xs font-medium"
                            >
                              <div className="bg-blue-100 rounded p-0.5 mr-1.5">
                                <EyeIcon className="h-3.5 w-3.5 text-blue-600" />
                              </div>
                              View
                            </button>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
                 {/* <div className="mb-6 text-sm text-gray-600 flex items-center justify-between">
                <span>
                  Showing {startIndex + 1}-
                  {Math.min(endIndex, filteredResults.length)} of{' '}
                  {filteredResults.length} results
                </span>
                {totalPages > 1 && (
                  <span className="text-xs text-gray-500">
                    Page {currentPage} of {totalPages}
                  </span>
                )}
              </div> */}
              {/* Pagination */}
              {totalPages > 1 && (
                <div className="mt-8 flex items-center justify-center">
                  <nav className="flex items-center gap-2">
                    <button
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={currentPage === 1}
                      className="px-3 py-2 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      Previous
                    </button>
                    
                    {/* Page Numbers */}
                    <div className="flex items-center gap-1">
                      {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                        let pageNum;
                        if (totalPages <= 5) {
                          pageNum = i + 1;
                        } else if (currentPage <= 3) {
                          pageNum = i + 1;
                        } else if (currentPage >= totalPages - 2) {
                          pageNum = totalPages - 4 + i;
                        } else {
                          pageNum = currentPage - 2 + i;
                        }
                        
                        return (
                          <button
                            key={pageNum}
                            onClick={() => setCurrentPage(pageNum)}
                            className={`px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                              currentPage === pageNum
                                ? 'bg-indigo-600 text-white'
                                : 'text-gray-700 bg-white border border-gray-300 hover:bg-gray-50'
                            }`}
                          >
                            {pageNum}
                          </button>
                        );
                      })}
                    </div>
                    
                    <button
                      onClick={() =>
                        setCurrentPage((p) => Math.min(totalPages, p + 1))
                      }
                      disabled={currentPage === totalPages}
                      className="px-3 py-2 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                      Next
                    </button>
                  </nav>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* OLD Detail Modal - Commented out, replaced with AssessmentReportDrawer
      <AssessmentDetailModal
        result={selectedResult}
        isOpen={showDetailModal}
        navigate={navigate}
        onClose={() => {
          setShowDetailModal(false);
          setSelectedResult(null);
        }}
      />
      */}

      {/* NEW: Assessment Report Drawer - Uses the same design as learner assessment result page */}
      <AssessmentReportDrawer
        learner={selectedResult ? {
          id: selectedResult.learner_id,
          user_id: selectedResult.learner_id,
          name: selectedResult.learner_name || undefined,
          email: selectedResult.learner_email || undefined,
          college: selectedResult.school_name || undefined,
          college_name: selectedResult.school_name || undefined,
          grade: selectedResult.stream_id || undefined,
          school_name: selectedResult.school_name || undefined,
          roll_number: selectedResult.enrollmentNumber || 'N/A',
          learner_grade: selectedResult.learner_grade || undefined,
          program_id: selectedResult.program_id || undefined,
          program_name: selectedResult.program_name || undefined,
          stream_name: selectedResult.stream_name || undefined
        } : undefined}
        assessmentResult={selectedResult ? {
          id: selectedResult.id,
          learner_id: selectedResult.learner_id,
          stream_id: selectedResult.stream_id,
          riasec_code: selectedResult.riasec_code || undefined,
          aptitude_overall: selectedResult.aptitude_overall ?? undefined,
          employability_readiness: selectedResult.employability_readiness ?? undefined,
          status: selectedResult.status,
          created_at: selectedResult.created_at,
          learner_name: selectedResult.learner_name || undefined,
          learner_email: selectedResult.learner_email || undefined,
          college_name: selectedResult.school_name || undefined,
          grade_level: selectedResult.stream_id || undefined,
          career_fit: selectedResult.career_fit,
          skill_gap: selectedResult.skill_gap,
          gemini_results: selectedResult.gemini_results,
          overall_summary: selectedResult.overall_summary,
          platform_courses: selectedResult.platform_courses,
          riasec_scores: selectedResult.riasec_scores,
          aptitude_scores: selectedResult.aptitude_scores,
          roadmap: selectedResult.roadmap,
          profile_snapshot: selectedResult.profile_snapshot,
          stream_name: selectedResult.stream_name || undefined
        } : undefined}
        isOpen={showDetailModal}
        onClose={() => {
          setShowDetailModal(false);
          setSelectedResult(null);
        }}
      />
    </div>
  );
};

export default SchoolAdminAssessmentResults;
