// Assessment Context Builder

import type { SupabaseClient } from '@supabase/supabase-js';
import { interpretBigFive, interpretRIASEC } from '../ai/riasec';
import type { AssessmentResults } from '../types';

export async function buildAssessmentContext(
  supabase: SupabaseClient, 
  learnerId: string,
  cacheState?: { valid: boolean }
): Promise<AssessmentResults> {
  const defaultResult: AssessmentResults = {
    gradingProvenance: { objective: 'unavailable', subjective: 'advisory_unverified' },
    hasAssessment: false,
    riasecCode: '',
    riasecScores: {},
    riasecInterpretation: '',
    aptitudeScores: {},
    aptitudeOverall: 0,
    bigFiveScores: {},
    personalityInterpretation: '',
    employabilityScores: {},
    employabilityReadiness: '',
    careerFit: [],
    skillGaps: [],
    roadmap: null,
    overallSummary: '',
    coursesByType: { technical: [], soft: [] }
  };

  try {
    const { data: assessment, error } = await supabase
      .from('personal_assessment_results')
      .select('*')
      .eq('learner_id', learnerId)
      .eq('status', 'completed')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(); // Use maybeSingle() to return null instead of error when no rows found

    if (error || !assessment) {
      if (error && cacheState) cacheState.valid = false;
      return defaultResult;
    }

    const riasecScores = assessment.riasec_scores || {};
    const bigFiveScores = assessment.bigfive_scores || {};
    const geminiResults = assessment.gemini_results || {};
    const coursesByType = geminiResults.coursesByType || { technical: [], soft: [] };
    let receipt: any = null;
    if (assessment.grading_receipt_id) {
      const graded = await supabase.from('assessment_grading_receipts').select('id,attempt_id,learner_id,status,objective_scores')
        .eq('id', assessment.grading_receipt_id).eq('attempt_id', assessment.attempt_id).eq('learner_id', learnerId).maybeSingle();
      if (!graded.error) receipt = graded.data;
      else if (cacheState) cacheState.valid = false;
    }
    const objective = receipt?.status !== 'unavailable' ? receipt?.objective_scores?.aptitude : null;

    return {
      hasAssessment: true,
      gradingProvenance: { objective: objective ? 'server_graded' : 'unavailable', subjective: 'advisory_unverified', status: receipt?.status },
      riasecCode: assessment.riasec_code || '',
      riasecScores,
      riasecInterpretation: interpretRIASEC(assessment.riasec_code, riasecScores),
      aptitudeScores: objective || {},
      aptitudeOverall: objective?.percentage || 0,
      bigFiveScores,
      personalityInterpretation: interpretBigFive(bigFiveScores),
      employabilityScores: assessment.employability_scores || {},
      employabilityReadiness: assessment.employability_readiness || 'Not assessed',
      careerFit: assessment.career_fit || null,
      skillGaps: assessment.skill_gap || null,
      roadmap: assessment.roadmap,
      overallSummary: assessment.overall_summary || '',
      coursesByType
    };
  } catch (error) {
    if (cacheState) cacheState.valid = false;
    console.error('Error in buildAssessmentContext:', error);
    return defaultResult;
  }
}
