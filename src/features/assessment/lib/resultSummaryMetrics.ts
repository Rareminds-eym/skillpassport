/**
 * Grade-band summary metric extractors for School Admin & Educator Assessment Results views.
 *
 * Middle School (Grades 6-8) and High School (Grades 9-10) do not collect Knowledge
 * or Employability scores (`knowledge_score` / `employability_readiness` are NULL).
 * These helpers surface the real metrics stored for each band without altering
 * Higher Secondary / After 10th / After 12th / College rows.
 */

export type AssessmentResultBand = 'middle' | 'highschool' | 'comprehensive';
export type BadgeTone = 'green' | 'blue' | 'yellow' | 'red' | 'gray';

export interface SummaryResultInput {
  learner_name?: string | null;
  learner_email?: string | null;
  learner_grade?: string | null;
  program_name?: string | null;
  riasec_code?: string | null;
  grade_level?: string | null;
  stream_id?: string | null;
  status?: string | null;
  created_at?: string;
  aptitude_overall?: number | null;
  knowledge_score?: number | null;
  employability_readiness?: string | null;
  career_fit?: any;
  gemini_results?: any;
  profile_snapshot?: any;
}

export type ScoreRange = [number, number];

export const DEFAULT_SCORE_RANGE: ScoreRange = [0, 100];

export function isScoreRangeActive(range: ScoreRange): boolean {
  return range[0] > 0 || range[1] < 100;
}

export interface FilterOption {
  value: string;
  label: string;
  count: number;
}

export interface AssessmentResultsFilterState {
  streams: string[];
  programs: string[];
  statuses: string[];
  grades: string[];
  aptitudeRange: ScoreRange;
  knowledgeRange: ScoreRange;
  capabilityRange: ScoreRange;
  growthStatuses: string[];
  topCapabilities: string[];
  highSchoolFocus: string[];
  readiness: string[];
}

export const EMPTY_ASSESSMENT_FILTERS: AssessmentResultsFilterState = {
  streams: [],
  programs: [],
  statuses: [],
  grades: [],
  aptitudeRange: DEFAULT_SCORE_RANGE,
  knowledgeRange: DEFAULT_SCORE_RANGE,
  capabilityRange: DEFAULT_SCORE_RANGE,
  growthStatuses: [],
  topCapabilities: [],
  highSchoolFocus: [],
  readiness: [],
};

export interface AssessmentCardSummary {
  band: AssessmentResultBand;
  secondaryScore: {
    score: number | null;
    label: string;
  };
  statusBadge: {
    value: string | null;
    label: string;
    tone: BadgeTone;
  };
}

export function getAssessmentResultBand(result: Pick<SummaryResultInput, 'grade_level' | 'stream_id'>): AssessmentResultBand {
  const grade = (result.grade_level || '').toLowerCase();
  const stream = (result.stream_id || '').toLowerCase();

  if (grade === 'middle' || grade === 'middle_school' || stream === 'middle_school') {
    return 'middle';
  }
  if (grade === 'highschool' || grade === 'high_school' || stream === 'high_school') {
    return 'highschool';
  }
  return 'comprehensive';
}

function getMiddleCapabilityStatus(scoreOutOf5: number): { value: string; tone: BadgeTone } {
  if (scoreOutOf5 === 0) return { value: 'Not Yet Evidenced', tone: 'gray' };
  if (scoreOutOf5 < 2.0) return { value: 'Starting', tone: 'red' };
  if (scoreOutOf5 < 3.0) return { value: 'Practicing', tone: 'yellow' };
  if (scoreOutOf5 < 3.8) return { value: 'Growing', tone: 'blue' };
  if (scoreOutOf5 < 4.5) return { value: 'Confident', tone: 'green' };
  return { value: 'Ready for Next Level', tone: 'green' };
}

function getReadinessTone(readiness: string | null | undefined): BadgeTone {
  switch ((readiness || '').toLowerCase()) {
    case 'high':
      return 'green';
    case 'medium':
      return 'yellow';
    case 'low':
      return 'red';
    default:
      return 'gray';
  }
}

function extractTopStrengthLabel(topStrengths: unknown): string | null {
  if (!Array.isArray(topStrengths) || topStrengths.length === 0) return null;
  const first = topStrengths[0] as any;
  if (typeof first === 'string') return first;
  return first?.dimension || first?.label || null;
}

function buildMiddleSchoolSummary(result: SummaryResultInput): AssessmentCardSummary {
  const capabilities =
    (Array.isArray(result.gemini_results?.capability_wheel) && result.gemini_results.capability_wheel.length > 0
      ? result.gemini_results.capability_wheel
      : null) ||
    (Array.isArray(result.profile_snapshot?.capability_scores) && result.profile_snapshot.capability_scores.length > 0
      ? result.profile_snapshot.capability_scores
      : null);

  if (capabilities) {
    const validPct = capabilities
      .map((c: any) => (typeof c?.percentage === 'number' ? c.percentage : null))
      .filter((n: number | null): n is number => n !== null);
    const avgPct = validPct.length > 0
      ? Math.round(validPct.reduce((sum: number, n: number) => sum + n, 0) / validPct.length)
      : null;

    const validOutOf5 = capabilities
      .map((c: any) =>
        typeof c?.score_out_of_5 === 'number'
          ? c.score_out_of_5
          : typeof c?.percentage === 'number'
            ? c.percentage / 20
            : null,
      )
      .filter((n: number | null): n is number => n !== null);

    if (validOutOf5.length > 0) {
      const avgOutOf5 = validOutOf5.reduce((sum: number, n: number) => sum + n, 0) / validOutOf5.length;
      const status = getMiddleCapabilityStatus(avgOutOf5);
      return {
        band: 'middle',
        secondaryScore: { score: avgPct, label: 'Capability' },
        statusBadge: { value: status.value, label: 'Growth Status', tone: status.tone },
      };
    }

    return {
      band: 'middle',
      secondaryScore: { score: avgPct, label: 'Capability' },
      statusBadge: { value: null, label: 'Growth Status', tone: 'gray' },
    };
  }

  const topStrength = extractTopStrengthLabel(result.profile_snapshot?.top_strengths);
  return {
    band: 'middle',
    secondaryScore: { score: null, label: 'Capability' },
    statusBadge: {
      value: topStrength,
      label: topStrength ? 'Top Strength' : 'Growth Status',
      tone: topStrength ? 'blue' : 'gray',
    },
  };
}

function buildHighSchoolSummary(result: SummaryResultInput): AssessmentCardSummary {
  const clusters = result.career_fit?.clusters || result.gemini_results?.careerFit?.clusters;
  const topCluster = Array.isArray(clusters) && clusters.length > 0 ? clusters[0] : null;
  const matchScore = typeof topCluster?.matchScore === 'number' ? Math.round(topCluster.matchScore) : null;

  const recommendedStream =
    result.gemini_results?.recommendedStream?.displayName ||
    result.gemini_results?.recommendedStream?.stream ||
    null;
  const clusterTitle = typeof topCluster?.title === 'string' && topCluster.title.trim() ? topCluster.title : null;
  const topStrength = extractTopStrengthLabel(result.profile_snapshot?.top_strengths);

  const badgeValue = recommendedStream || clusterTitle || topStrength || null;
  const badgeLabel = recommendedStream ? 'Stream' : clusterTitle ? 'Top Focus' : 'Top Strength';

  return {
    band: 'highschool',
    secondaryScore: { score: matchScore, label: 'Interest Fit' },
    statusBadge: {
      value: badgeValue,
      label: badgeLabel,
      tone: badgeValue ? 'blue' : 'gray',
    },
  };
}

export function getAssessmentCardSummary(result: SummaryResultInput): AssessmentCardSummary {
  const band = getAssessmentResultBand(result);
  if (band === 'middle') return buildMiddleSchoolSummary(result);
  if (band === 'highschool') return buildHighSchoolSummary(result);

  return {
    band: 'comprehensive',
    secondaryScore: { score: result.knowledge_score ?? null, label: 'Knowledge' },
    statusBadge: {
      value: result.employability_readiness ?? null,
      label: 'Employability',
      tone: getReadinessTone(result.employability_readiness),
    },
  };
}

function averageOf(values: number[]): number {
  return Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
}

export function computeAssessmentStats(results: SummaryResultInput[]) {
  const completed = results.filter((r) => r.status === 'completed').length;
  const aptitudeValues = results
    .map((r) => r.aptitude_overall)
    .filter((v): v is number => typeof v === 'number');
  const avgAptitude = aptitudeValues.length > 0 ? averageOf(aptitudeValues) : 0;

  const summaries = results.map(getAssessmentCardSummary);
  const knowledgeValues = summaries
    .filter((s) => s.band === 'comprehensive' && typeof s.secondaryScore.score === 'number')
    .map((s) => s.secondaryScore.score as number);
  const hasKnowledgeResults = knowledgeValues.length > 0;
  const avgKnowledge = hasKnowledgeResults ? averageOf(knowledgeValues) : 0;

  const middleValues = summaries
    .filter((s) => s.band === 'middle' && typeof s.secondaryScore.score === 'number')
    .map((s) => s.secondaryScore.score as number);
  const highSchoolValues = summaries
    .filter((s) => s.band === 'highschool' && typeof s.secondaryScore.score === 'number')
    .map((s) => s.secondaryScore.score as number);

  let fourthKpi: { label: string; value: string };
  if (hasKnowledgeResults) {
    fourthKpi = { label: 'Avg Knowledge', value: `${avgKnowledge}%` };
  } else if (middleValues.length > 0) {
    fourthKpi = { label: 'Avg Capability', value: `${averageOf(middleValues)}%` };
  } else if (highSchoolValues.length > 0) {
    fourthKpi = { label: 'Avg Interest Fit', value: `${averageOf(highSchoolValues)}%` };
  } else if (results.length === 0) {
    fourthKpi = { label: 'Avg Knowledge', value: '0%' };
  } else {
    const firstBand = summaries[0]?.band;
    const allSameBand = summaries.every((s) => s.band === firstBand);
    const label =
      allSameBand && firstBand === 'middle'
        ? 'Avg Capability'
        : allSameBand && firstBand === 'highschool'
          ? 'Avg Interest Fit'
          : 'Avg Knowledge';
    fourthKpi = { label, value: 'N/A' };
  }

  return {
    total: results.length,
    completed,
    avgAptitude,
    avgKnowledge,
    hasKnowledgeResults,
    fourthKpi,
    secondarySortLabel:
      fourthKpi.label === 'Avg Capability'
        ? 'Sort: Capability Score'
        : fourthKpi.label === 'Avg Interest Fit'
          ? 'Sort: Interest Fit'
          : 'Sort: Knowledge Score',
  };
}

function getMiddleCapabilities(result: SummaryResultInput): any[] | null {
  if (Array.isArray(result.gemini_results?.capability_wheel) && result.gemini_results.capability_wheel.length > 0) {
    return result.gemini_results.capability_wheel;
  }
  if (Array.isArray(result.profile_snapshot?.capability_scores) && result.profile_snapshot.capability_scores.length > 0) {
    return result.profile_snapshot.capability_scores;
  }
  return null;
}

function getTopMiddleCapability(result: SummaryResultInput): string | null {
  const capabilities = getMiddleCapabilities(result);
  if (!capabilities) return null;
  const sorted = [...capabilities]
    .filter((c) => typeof c?.capability_area === 'string' && c.capability_area.trim())
    .sort((a, b) => (b.percentage ?? b.score_out_of_5 ?? 0) - (a.percentage ?? a.score_out_of_5 ?? 0));
  return sorted[0]?.capability_area || null;
}

function matchesScoreRange(score: number | null | undefined, [min, max]: ScoreRange): boolean {
  return typeof score === 'number' && score >= min && score <= max;
}

function countOptions(
  values: Array<{ value: string | null | undefined; label?: string }>,
  sortByCount = true,
): FilterOption[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const item of values) {
    if (!item.value) continue;
    const prev = counts.get(item.value);
    if (prev) prev.count += 1;
    else counts.set(item.value, { label: item.label || item.value, count: 1 });
  }
  const list = Array.from(counts.entries()).map(([value, entry]) => ({
    value,
    label: entry.label,
    count: entry.count,
  }));
  return sortByCount ? list.sort((a, b) => b.count - a.count) : list;
}

export function buildAssessmentFilterOptions(results: SummaryResultInput[]) {
  const summaries = results.map((r) => ({ r, summary: getAssessmentCardSummary(r) }));

  const streams = countOptions(
    results.map((r) =>
      r.stream_id ? { value: r.stream_id.toLowerCase(), label: r.stream_id.toUpperCase() } : { value: null },
    ),
  );
  const programs = countOptions(
    results.map((r) => {
      const p = r.program_name?.trim();
      return p ? { value: p, label: p } : { value: null };
    }),
  );
  const grades = countOptions(
    results.map((r) => {
      const g = r.learner_grade?.trim();
      return g ? { value: g, label: g } : { value: null };
    }),
  );
  const statuses = countOptions(
    results.map((r) =>
      r.status ? { value: r.status, label: r.status.charAt(0).toUpperCase() + r.status.slice(1) } : { value: null },
    ),
    false,
  );

  const hasAptitudeScores = results.some((r) => typeof r.aptitude_overall === 'number');
  const hasKnowledgeScores = summaries.some(
    ({ r, summary }) => summary.band === 'comprehensive' && typeof r.knowledge_score === 'number',
  );
  const hasCapabilityScores = summaries.some(
    ({ summary }) => summary.band === 'middle' && typeof summary.secondaryScore.score === 'number',
  );

  const growthStatuses = countOptions(
    summaries.map(({ summary }) =>
      summary.band === 'middle' && summary.statusBadge.label === 'Growth Status' && summary.statusBadge.value
        ? { value: summary.statusBadge.value }
        : { value: null },
    ),
  );
  const topCapabilities = countOptions(
    summaries.map(({ r, summary }) =>
      summary.band === 'middle' ? { value: getTopMiddleCapability(r) } : { value: null },
    ),
  );
  const highSchoolFocus = countOptions(
    summaries.map(({ summary }) =>
      summary.band === 'highschool' && summary.statusBadge.value
        ? { value: summary.statusBadge.value }
        : { value: null },
    ),
  );
  const readiness = countOptions(
    summaries.map(({ r, summary }) =>
      summary.band === 'comprehensive' && r.employability_readiness
        ? { value: r.employability_readiness }
        : { value: null },
    ),
  );

  return {
    streams,
    programs,
    grades,
    statuses,
    hasAptitudeScores,
    hasKnowledgeScores,
    hasCapabilityScores,
    growthStatuses,
    topCapabilities,
    highSchoolFocus,
    readiness,
  };
}

export function countActiveAssessmentFilters(filters: AssessmentResultsFilterState): number {
  return (
    filters.streams.length +
    filters.programs.length +
    filters.statuses.length +
    filters.grades.length +
    (isScoreRangeActive(filters.aptitudeRange) ? 1 : 0) +
    (isScoreRangeActive(filters.knowledgeRange) ? 1 : 0) +
    (isScoreRangeActive(filters.capabilityRange) ? 1 : 0) +
    filters.growthStatuses.length +
    filters.topCapabilities.length +
    filters.highSchoolFocus.length +
    filters.readiness.length
  );
}

export function filterAndSortAssessmentResults<T extends SummaryResultInput>(
  results: T[],
  options: {
    searchQuery: string;
    filters: AssessmentResultsFilterState;
    sortBy: string;
  },
): T[] {
  const { searchQuery, filters, sortBy } = options;
  let filtered = results;

  if (searchQuery) {
    const query = searchQuery.toLowerCase();
    filtered = filtered.filter((r) => {
      const summary = getAssessmentCardSummary(r);
      return (
        r.learner_name?.toLowerCase().includes(query) ||
        r.learner_email?.toLowerCase().includes(query) ||
        r.stream_id?.toLowerCase().includes(query) ||
        r.program_name?.toLowerCase().includes(query) ||
        r.riasec_code?.toLowerCase().includes(query) ||
        r.learner_grade?.toLowerCase().includes(query) ||
        summary.statusBadge.value?.toLowerCase().includes(query)
      );
    });
  }

  if (filters.streams.length > 0) {
    filtered = filtered.filter((r) => r.stream_id && filters.streams.includes(r.stream_id.toLowerCase()));
  }
  if (filters.programs.length > 0) {
    filtered = filtered.filter((r) => r.program_name && filters.programs.includes(r.program_name.trim()));
  }
  if (filters.grades.length > 0) {
    filtered = filtered.filter((r) => r.learner_grade && filters.grades.includes(r.learner_grade.trim()));
  }
  if (filters.statuses.length > 0) {
    filtered = filtered.filter((r) => r.status && filters.statuses.includes(r.status));
  }
  if (isScoreRangeActive(filters.aptitudeRange)) {
    filtered = filtered.filter((r) => matchesScoreRange(r.aptitude_overall, filters.aptitudeRange));
  }
  if (isScoreRangeActive(filters.knowledgeRange)) {
    filtered = filtered.filter(
      (r) =>
        getAssessmentResultBand(r) === 'comprehensive' &&
        matchesScoreRange(r.knowledge_score, filters.knowledgeRange),
    );
  }
  if (isScoreRangeActive(filters.capabilityRange)) {
    filtered = filtered.filter((r) => {
      const summary = getAssessmentCardSummary(r);
      return (
        summary.band === 'middle' &&
        matchesScoreRange(summary.secondaryScore.score, filters.capabilityRange)
      );
    });
  }
  if (filters.growthStatuses.length > 0) {
    filtered = filtered.filter((r) => {
      const summary = getAssessmentCardSummary(r);
      return (
        summary.band === 'middle' &&
        summary.statusBadge.value !== null &&
        filters.growthStatuses.includes(summary.statusBadge.value)
      );
    });
  }
  if (filters.topCapabilities.length > 0) {
    filtered = filtered.filter((r) => {
      if (getAssessmentResultBand(r) !== 'middle') return false;
      const topCap = getTopMiddleCapability(r);
      return topCap !== null && filters.topCapabilities.includes(topCap);
    });
  }
  if (filters.highSchoolFocus.length > 0) {
    filtered = filtered.filter((r) => {
      const summary = getAssessmentCardSummary(r);
      return (
        summary.band === 'highschool' &&
        summary.statusBadge.value !== null &&
        filters.highSchoolFocus.includes(summary.statusBadge.value)
      );
    });
  }
  if (filters.readiness.length > 0) {
    filtered = filtered.filter(
      (r) => r.employability_readiness && filters.readiness.includes(r.employability_readiness),
    );
  }

  const sorted = [...filtered];
  switch (sortBy) {
    case 'date':
      sorted.sort(
        (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime(),
      );
      break;
    case 'name':
      sorted.sort((a, b) => (a.learner_name || '').localeCompare(b.learner_name || ''));
      break;
    case 'aptitude':
      sorted.sort((a, b) => (b.aptitude_overall || 0) - (a.aptitude_overall || 0));
      break;
    case 'knowledge':
      sorted.sort(
        (a, b) =>
          (getAssessmentCardSummary(b).secondaryScore.score || 0) -
          (getAssessmentCardSummary(a).secondaryScore.score || 0),
      );
      break;
    default:
      break;
  }

  return sorted;
}
