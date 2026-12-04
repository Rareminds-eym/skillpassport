import {
  AcademicCapIcon,
  ChevronDownIcon,
  ClipboardDocumentListIcon,
  EyeIcon,
  FunnelIcon,
  SparklesIcon,
  Squares2X2Icon,
  TableCellsIcon
} from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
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

import { formatStreamId } from '@/shared/lib/utils/formatters';
import { getLogger } from '@/shared/config/logging';
import { queryKeys } from '@/shared/lib/queryKeys';
import { apiPost } from '@/shared/api/apiClient';

import { useUser } from '@/shared/model/authStore';
const logger = getLogger('EducatorAssessmentResults');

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
  college_id: string | null;
  college_name: string | null;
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
    <div
      className="bg-white border border-gray-200 rounded-lg p-5 hover:shadow-md transition-all duration-200 cursor-pointer group flex flex-col"
      onClick={onView}
    >
      <div className="flex items-start justify-between mb-4">
        <div className="flex items-center space-x-3 flex-1 min-w-0">
          <div className="w-12 h-12 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-full flex items-center justify-center flex-shrink-0">
            <span className="text-white font-semibold text-lg">
              {result.learner_name?.charAt(0)?.toUpperCase() || '?'}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold text-gray-900 truncate group-hover:text-indigo-600 transition-colors">
              {result.learner_name || 'Unknown Learner'}
            </h3>
            <p className="text-sm text-gray-600 truncate">{result.learner_email}</p>
          </div>
        </div>
        <div className="flex flex-col items-end space-y-1 ml-3">
          <span className="text-xs font-medium px-2 py-1 bg-indigo-100 text-indigo-700 rounded-full">
            {formatStreamId(result.stream_id) || 'N/A'}
          </span>
          <span
            className={`text-xs px-2 py-0.5 rounded ${result.status === 'completed'
              ? 'bg-green-100 text-green-700'
              : 'bg-yellow-100 text-yellow-700'
              }`}
          >
            {result.status}
          </span>
        </div>
      </div>

      {/* RIASEC Code (or Grade Level for Middle School) */}
      {result.riasec_code ? (
        <div className="mb-4 pb-3 border-b border-gray-100">
          <div className="flex items-center gap-2 mb-2">
            <SparklesIcon className="h-4 w-4 text-indigo-500" />
            <span className="text-xs font-medium text-gray-700">RIASEC Code</span>
          </div>
          <div className="flex gap-1">
            {result.riasec_code
              .split('')
              .slice(0, 6)
              .map((letter, idx) => (
                <span
                  key={idx}
                  className="w-7 h-7 flex items-center justify-center bg-indigo-50 text-indigo-700 font-bold text-sm rounded"
                >
                  {letter}
                </span>
              ))}
          </div>
        </div>
      ) : summary.band === 'middle' ? (
        <div className="mb-4 pb-3 border-b border-gray-100">
          <div className="flex items-center gap-2 mb-2">
            <AcademicCapIcon className="h-4 w-4 text-indigo-500" />
            <span className="text-xs font-medium text-gray-700">Grade</span>
          </div>
          <div className="flex gap-1">
            <span className="h-7 inline-flex items-center px-2.5 bg-indigo-50 text-indigo-700 font-semibold text-sm rounded">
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
          className="inline-flex items-center px-3 py-1.5 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-md hover:bg-indigo-100 transition-colors text-xs font-medium"
        >
          <EyeIcon className="h-3.5 w-3.5 mr-1.5" />
          View Details
        </button>
      </div>
      </div>
    </div>
  );
};


// Main Component
const EducatorAssessmentResults: React.FC = () => {
  // @ts-ignore - AuthContext is a .jsx file
  const user = useUser();
  const userId = user?.id;
  const userEmail = user?.email;

  // Fetch assessment results using React Query
  const { data: resultsData, isLoading: loading, error: queryError } = useQuery({
    queryKey: queryKeys.educator.results(userId),
    queryFn: async () => {
      if (!userEmail || !userId) {
        throw new Error('User not authenticated');
      }

      logger.info('Starting fetch for user', { userId, userEmail });

      try {
        const response = await apiPost<{
          success?: boolean;
          data?: { results: AssessmentResult[]; schoolName: string };
          results?: AssessmentResult[];
          schoolName?: string;
        }>('/educator/actions', {
          action: 'fetch-educator-assessment-results'
        });

        return response?.data || (response?.results ? { results: response.results, schoolName: response.schoolName || '' } : { results: [], schoolName: '' });
      } catch (error) {
        logger.error('Error fetching assessment results from API', error);
        throw error;
      }
    },
    enabled: !!userEmail && !!userId,
    staleTime: 30000, // 30 seconds - assessment results change frequently
  });

  const results = resultsData?.results || [];
  const schoolName = resultsData?.schoolName || '';
  const error = queryError ? (queryError as Error).message : null;

  // State
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage] = useState(24);
  const [showFilters, setShowFilters] = useState(false);
  const [sortBy, setSortBy] = useState('date');

  const [selectedResult, setSelectedResult] = useState<AssessmentResult | null>(null);
  const [showDetailModal, setShowDetailModal] = useState(false);

  const [filters, setFilters] = useState<AssessmentResultsFilterState>(EMPTY_ASSESSMENT_FILTERS);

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
        <div className="flex items-center justify-between mb-4">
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
        <div className="grid grid-cols-4 gap-4 mb-4">
          <div className="bg-indigo-50 rounded-lg p-4">
            <p className="text-sm text-indigo-600 font-medium">Total Assessments</p>
            <p className="text-2xl font-bold text-indigo-700">{stats.total}</p>
          </div>
          <div className="bg-green-50 rounded-lg p-4">
            <p className="text-sm text-green-600 font-medium">Completed</p>
            <p className="text-2xl font-bold text-green-700">{stats.completed}</p>
          </div>
          <div className="bg-blue-50 rounded-lg p-4">
            <p className="text-sm text-blue-600 font-medium">Avg Aptitude</p>
            <p className="text-2xl font-bold text-blue-700">{stats.avgAptitude}%</p>
          </div>
          <div className="bg-purple-50 rounded-lg p-4">
            <p className="text-sm text-purple-600 font-medium">{stats.fourthKpi.label}</p>
            <p className="text-2xl font-bold text-purple-700">{stats.fourthKpi.value}</p>
          </div>
        </div>

        {/* Search and Controls */}
        <div className="flex items-center gap-4">
          <div className="flex-1 max-w-xl">
            <SearchBar
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search by name, email, stream, RIASEC code..."
              size="md"
            />
          </div>

          <button
            onClick={() => setShowFilters(!showFilters)}
            className="inline-flex items-center px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 bg-white hover:bg-gray-50"
          >
            <FunnelIcon className="h-4 w-4 mr-2" />
            Filters
            {activeFilterCount > 0 && (
              <span className="ml-2 inline-flex items-center justify-center px-2 py-0.5 text-xs font-bold text-white bg-indigo-600 rounded-full">
                {activeFilterCount}
              </span>
            )}
          </button>

          <div className="flex rounded-lg shadow-sm">
            <button
              onClick={() => setViewMode('grid')}
              className={`px-3 py-2 text-sm font-medium rounded-l-lg border ${viewMode === 'grid'
                ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'
                }`}
            >
              <Squares2X2Icon className="h-4 w-4" />
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={`px-3 py-2 text-sm font-medium rounded-r-lg border-t border-r border-b ${viewMode === 'table'
                ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'
                }`}
            >
              <TableCellsIcon className="h-4 w-4" />
            </button>
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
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

              {filterOptions.programs.length > 0 && (
                <FilterSection title="Program" defaultOpen>
                  <CheckboxGroup
                    options={filterOptions.programs}
                    selectedValues={filters.programs}
                    onChange={(values: string[]) =>
                      setFilters({ ...filters, programs: values })
                    }
                  />
                </FilterSection>
              )}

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
            <div className="bg-red-50 border border-red-200 rounded-lg p-4">
              <p className="text-red-800">Error: {error}</p>
            </div>
          ) : paginatedResults.length === 0 ? (
            <div className="text-center py-12">
              <ClipboardDocumentListIcon className="h-16 w-16 text-gray-300 mx-auto mb-4" />
              <h3 className="text-lg font-medium text-gray-900 mb-2">
                No assessment results found
              </h3>
              <p className="text-sm text-gray-500 mb-4">
                {searchQuery || activeFilterCount > 0
                  ? 'Try adjusting your search or filters'
                  : results.length === 0 && !error
                    ? 'No learners have completed assessments yet, or you may not be assigned to any classes/courses. Please contact your administrator to assign you to classes.'
                    : 'No learner assessments available yet'}
              </p>
              {activeFilterCount > 0 && (
                <button
                  onClick={handleClearFilters}
                  className="text-sm text-indigo-600 hover:text-indigo-700 font-medium"
                >
                  Clear all filters
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="mb-4 text-sm text-gray-600">
                Showing {startIndex + 1}-
                {Math.min(endIndex, filteredResults.length)} of{' '}
                {filteredResults.length} results
              </div>

              {viewMode === 'grid' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {paginatedResults.map((result) => (
                    <AssessmentCard
                      key={result.id}
                      result={result}
                      onView={() => handleViewResult(result)}
                    />
                  ))}
                </div>
              ) : (
                <div className="bg-white shadow-sm rounded-lg border border-gray-200 overflow-hidden">
                  <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                          Learner
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                          Stream
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                          RIASEC
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                          Aptitude
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                          Knowledge
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                          Readiness
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                          Date
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-200">
                      {paginatedResults.map((result) => {
                        const summary = getAssessmentCardSummary(result);
                        return (
                        <tr key={result.id} className="hover:bg-gray-50">
                          <td className="px-6 py-4 whitespace-nowrap">
                            <div className="flex items-center">
                              <div className="w-10 h-10 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-full flex items-center justify-center">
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
                            <span className="px-2 py-1 text-xs font-medium bg-indigo-100 text-indigo-700 rounded">
                              {formatStreamId(result.stream_id) || 'N/A'}
                            </span>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm font-mono font-bold text-indigo-600">
                            {result.riasec_code || '-'}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm">
                            {result.aptitude_overall !== null
                              ? `${result.aptitude_overall}%`
                              : '-'}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm">
                            {summary.secondaryScore.score !== null ? (
                              <span>
                                {summary.secondaryScore.score}%
                                {summary.band !== 'comprehensive' && (
                                  <span className="ml-1 text-xs text-gray-500">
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
                              className="text-indigo-600 hover:text-indigo-900 text-sm font-medium"
                            >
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

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="mt-6 flex items-center justify-center gap-2">
                  <button
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="px-3 py-1 border border-gray-300 rounded-md text-sm disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <span className="text-sm text-gray-600">
                    Page {currentPage} of {totalPages}
                  </span>
                  <button
                    onClick={() =>
                      setCurrentPage((p) => Math.min(totalPages, p + 1))
                    }
                    disabled={currentPage === totalPages}
                    className="px-3 py-1 border border-gray-300 rounded-md text-sm disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Assessment Report Drawer - Uses the same design as learner assessment result page */}
      <AssessmentReportDrawer
        learner={selectedResult ? {
          id: selectedResult.learner_id,
          user_id: selectedResult.learner_id,
          name: selectedResult.learner_name || undefined,
          email: selectedResult.learner_email || undefined,
          college: selectedResult.college_name || undefined,
          college_name: selectedResult.college_name || undefined,
          grade: selectedResult.stream_id || undefined,
          school_name: selectedResult.college_name || undefined,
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
          college_name: selectedResult.college_name || undefined,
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

export default EducatorAssessmentResults;
