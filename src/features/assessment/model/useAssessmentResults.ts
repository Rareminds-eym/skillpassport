import { useEffect, useState, useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { NavigateFunction } from 'react-router-dom';
import * as assessmentService from '../api/assessmentService';
import { analyzeAssessment, retryClusterGeneration } from '../api/assessmentApiService';
import { transformAssessmentResults } from '../api/assessmentResultTransformer';

/**
 * useAssessmentResults
 *
 * Backend-first result loader: store → hook → service → Pages Function.
 * The hook holds UI state only. All data access goes through
 * assessmentService.getResult() (GET /api/assessment/result), which verifies
 * ownership and returns the stored result row, attempt metadata, and learner info.
 * No direct Supabase calls. Incomplete middle-school analysis retries only on an explicit user action.
 */

// ===== TYPE DEFINITIONS =====

interface LearnerInfo {
  name: string;
  regNo: string;
  rollNumberType: string;
  college: string;
  school: string;
  stream: string;
  grade: string;
  branchField: string;
  courseName: string;
}

interface RiasecScores {
  [key: string]: number;
}

interface Riasec {
  scores: RiasecScores;
  topThree?: string[];
  code?: string;
  maxScore?: number;
}

interface BigFive {
  [trait: string]: number;
}

interface WorkValues {
  [value: string]: number;
}

interface EmployabilityScores {
  [skill: string]: number;
}

interface Employability {
  scores?: EmployabilityScores;
  readiness?: string;
  level?: string;
}

interface Knowledge {
  score: number;
  percentage: number;
  details?: any;
  totalQuestions?: number;
}

interface CareerCluster {
  title: string;
  matchScore: number;
  description: string;
  roles?: string[];
  skills?: string[];
  salary?: string | null;
  growthPotential?: string;
  education?: string | null;
  index?: number;
}

interface CareerFit {
  clusters: CareerCluster[];
  degreePrograms?: any[];
}

interface SkillGap {
  priorityA?: any[];
  gaps?: any[];
  strengths?: any[];
  currentStrengths?: any[];
}

interface Roadmap {
  steps?: any[];
  projects?: any[];
}

interface AttemptData {
  gradeLevel?: string;
  [key: string]: any;
}

interface AptitudeResults {
  scores?: any;
  topStrengths?: string[];
  overallScore?: number | null;
  adaptiveTest?: any;
  adaptiveLevel?: any;
}

interface TransformedResults {
  riasec?: Riasec;
  bigFive?: BigFive;
  workValues?: WorkValues;
  employability?: Employability;
  knowledge?: Knowledge;
  careerFit?: CareerFit;
  skillGap?: SkillGap;
  roadmap?: Roadmap;
  aptitude?: AptitudeResults;
  gemini_results?: any;
  attempt_data?: AttemptData | null;
  adaptiveAptitudeResults?: any;
}

interface ServicePayload {
  analysisRequired?: boolean;
  hasResult?: boolean;
  result?: any;
  attempt?: AttemptData;
  learnerInfo?: LearnerInfo;
}

interface LearnerAcademicData {
  subjectMarks: any[];
  projects: any[];
  experiences: any[];
  education: any[];
}

interface UseAssessmentResultsReturn {
  results: TransformedResults | null;
  loading: boolean;
  error: string | null;
  retrying: boolean;
  regenerating: boolean;
  retryAttemptCount: number;
  gradeLevel: string;
  monthsInGrade: null;
  learnerInfo: LearnerInfo;
  learnerAcademicData: LearnerAcademicData;
  validationWarnings: string[];
  handleRetry: () => void;
  handleRegenerate: () => Promise<void>;
  handleClusterRetry: () => Promise<void>;
  validateResults: () => string[];
  navigate: NavigateFunction;
  attemptData: AttemptData | null;
  resultData: TransformedResults | null;
  isClusterRetry: boolean;
  isClusterGenerationFailed: boolean;
}

// ===== CONSTANTS =====

const DEFAULT_LEARNER_INFO: LearnerInfo = {
  name: '—',
  regNo: '—',
  rollNumberType: 'school',
  college: '—',
  school: '—',
  stream: '—',
  grade: '—',
  branchField: '—',
  courseName: '—',
};

// ===== MAIN HOOK =====

export const useAssessmentResults = (): UseAssessmentResultsReturn => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const [results, setResults] = useState<TransformedResults | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [analysisRequired, setAnalysisRequired] = useState(false);
  const [retrying, setRetrying] = useState<boolean>(false);
  const [regenerating, setRegenerating] = useState<boolean>(false);
  const [isClusterRetry, setIsClusterRetry] = useState<boolean>(false);
  const [isClusterGenerationFailed, setIsClusterGenerationFailed] = useState<boolean>(false);
  const [gradeLevel, setGradeLevel] = useState<string>('after12');
  const [learnerInfo, setLearnerInfo] = useState<LearnerInfo>(DEFAULT_LEARNER_INFO);

  const attemptId = searchParams.get('attemptId');

  const loadResults = useCallback(async (isRetry: boolean = false): Promise<void> => {
    if (!attemptId) {
      setError('No attempt specified.');
      setLoading(false);
      return;
    }

    if (isRetry) setRetrying(true);
    setLoading(true);
    setError(null);
    setIsClusterGenerationFailed(false);

    try {
      const payload = await assessmentService.getResult(attemptId) as ServicePayload;

      setAnalysisRequired(payload.analysisRequired === true);
      if (payload?.attempt?.gradeLevel) setGradeLevel(payload.attempt.gradeLevel);
      if (payload?.learnerInfo) setLearnerInfo(payload.learnerInfo);

      if (!payload?.hasResult || !payload.result) {
        setResults(null);
        // Detect if this is a cluster generation failure (college level with no result)
        if (payload.analysisRequired) {
          setError('Your answers and scores are saved. The report could not finish. Choose Try Again to complete it.');
        } else if (payload?.attempt?.gradeLevel === 'college') {
          setIsClusterGenerationFailed(true);
          setError('We\'re still analyzing your career recommendations. Please try again in a moment.');
        } else {
          setError('Your assessment analysis is not ready yet. Please try again shortly.');
        }
        return;
      }

      const transformed = transformAssessmentResults(payload.result) as TransformedResults;
      transformed.gemini_results = payload.result.gemini_results || null;
      transformed.attempt_data = payload.attempt || null;
      setResults(transformed);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load assessment results.');
      setResults(null);
    } finally {
      setLoading(false);
      setRetrying(false);
    }
  }, [attemptId]);

  useEffect(() => {
    loadResults(false);
  }, [loadResults]);

  const handleRetry = useCallback((): void => {
    if (!analysisRequired || !attemptId) { void loadResults(true); return; }
    // Explicit user retry only: loading a stored report never starts paid work.
    void (async () => {
      setRetrying(true); setLoading(true); setError(null);
      try {
        const outcome = await analyzeAssessment(attemptId, gradeLevel);
        if (!outcome.success) throw new Error(outcome.error || 'Report generation could not finish. Please try again.');
        await loadResults(true);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Report generation could not finish. Please try again.');
      } finally {
        setRetrying(false); setLoading(false);
      }
    })();
  }, [analysisRequired, attemptId, gradeLevel, loadResults]);

  const handleRegenerate = useCallback(async (): Promise<void> => {
    if (!attemptId) return;

    try {
      setRegenerating(true);
      setLoading(true);
      setError(null);

      await assessmentService.regenerateResult(attemptId, gradeLevel);
      await loadResults(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Regeneration failed. Please try again.');
    } finally {
      setRegenerating(false);
      setLoading(false);
    }
  }, [attemptId, gradeLevel, loadResults]);

  const handleClusterRetry = useCallback(async (): Promise<void> => {
    if (!attemptId) return;

    try {
      setIsClusterRetry(true);
      setError(null);

      // Call the cluster generation retry API
      const result = await retryClusterGeneration(attemptId, gradeLevel);

      if (result.success) {
        // Cluster generation succeeded, wait a moment then reload results
        await new Promise(resolve => setTimeout(resolve, 1000));
        await loadResults(true);
      } else {
        setError(`Retry failed: ${result.error || 'Unknown error'}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cluster retry failed. Please try again.');
    } finally {
      setIsClusterRetry(false);
    }
  }, [attemptId, gradeLevel, loadResults]);

  const monthsInGrade = null;

  // Only check fields that affect display; varies by grade level.
  const validateResults = useCallback((): string[] => {
    if (!results) return [];
    const missing: string[] = [];
    const { riasec, bigFive, workValues, employability, knowledge, careerFit, skillGap, roadmap } = results;

    const hasScores = (obj: any): boolean => obj && typeof obj === 'object' && Object.keys(obj).length > 0;
    const hasRiasec = hasScores(riasec?.scores);

    if (gradeLevel === 'middle' || gradeLevel === 'highschool' || gradeLevel === 'higher_secondary') {
      if (!hasRiasec) missing.push('Interest Explorer');
      if (gradeLevel === 'highschool' || gradeLevel === 'after10' || gradeLevel === 'higher_secondary') {
        const hasAdaptive = results.adaptiveAptitudeResults ||
          (results.gemini_results && results.gemini_results.adaptiveAptitudeResults) ||
          (results.aptitude && (results.aptitude.adaptiveTest || results.aptitude.adaptiveLevel));
        if (!hasAdaptive) missing.push('Adaptive Aptitude Test');
      }
      return missing;
    }

    if (!hasRiasec) missing.push('RIASEC Interests');
    if (!hasScores(bigFive)) missing.push('Big Five Personality');
    if (!hasScores(workValues)) missing.push('Work Values');
    if (!employability || !hasScores(employability.scores)) missing.push('Employability Skills');
    if (!knowledge) missing.push('Knowledge Assessment');
    if (!careerFit || !careerFit.clusters || careerFit.clusters.length === 0) missing.push('Career Fit');
    if (!skillGap) missing.push('Skill Gap Analysis');
    if (!roadmap) missing.push('Action Roadmap');
    return missing;
  }, [results, gradeLevel]);

  return useMemo((): UseAssessmentResultsReturn => ({
    results,
    loading,
    error,
    retrying: retrying || regenerating,
    regenerating,
    retryAttemptCount: 0,
    gradeLevel,
    monthsInGrade,
    learnerInfo,
    learnerAcademicData: { subjectMarks: [], projects: [], experiences: [], education: [] },
    validationWarnings: [],
    handleRetry,
    handleRegenerate,
    handleClusterRetry,
    validateResults,
    navigate,
    attemptData: results?.attempt_data || null,
    resultData: results,
    isClusterRetry,
    isClusterGenerationFailed,
  }), [results, loading, error, retrying, regenerating, gradeLevel, monthsInGrade, learnerInfo, handleRetry, handleRegenerate, handleClusterRetry, validateResults, navigate, isClusterRetry, isClusterGenerationFailed]);
};
