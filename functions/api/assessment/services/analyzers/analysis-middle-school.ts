/**
 * Middle School Assessment Analysis (Grades 6-8)
 *
 * Calculates the 8-area capability wheel (per BRD section 10.1: Self/EQ, Social/SQ,
 * Thinking & Problem Solving, Communication, Digital & AI Literacy, Execution &
 * Independence, Exposure & Career Awareness, Portfolio & Evidence), strength
 * aggregation, learning preferences, and links adaptive aptitude session data.
 *
 * RIASEC (Realistic/Investigative/Artistic/Social/Enterprising/Conventional) is
 * intentionally not computed here: it does not appear anywhere in the BRD's
 * middle-school capability model, and its only data source (the now-deactivated
 * middle_interest_explorer section's category_mapping) no longer exists in the
 * active middle-school flow.
 */

import type { StrengthScore, AdaptiveAptitudeData } from '../../types';
import { getTopStrengths } from '../../lib/analysis-helpers';
import { requireResponseScale } from '../../utils/response-scale';
import { generateMiddleSchoolReports } from '../core/report-generator';

/**
 * Status label conversion (evalution.txt section 6/9) — same scale used across all grade bands.
 */
function getCapabilityStatusLabel(score: number): string {
  if (score === 0) return 'Not Yet Evidenced';
  if (score < 2.0) return 'Starting';
  if (score < 3.0) return 'Practicing';
  if (score < 3.8) return 'Growing';
  if (score < 4.5) return 'Confident';
  return 'Ready for Next Level';
}

/**
 * Attaches the real Adaptive Aptitude accuracy to each Gemini-selected
 * thinking_styles entry. Gemini's title/description/icon are never touched —
 * this only adds a "value" field, purely in application code, after Gemini has
 * already selected its 4 categories from the 6 legitimate ones. Each of the 6
 * legitimate titles maps 1:1 to its real accuracy_by_subtag key — this table
 * never selects or influences WHICH 4 categories are shown, it only looks up
 * the real number for whatever Gemini already chose. Older stored results may
 * still contain the previous fixed titles ("Problem Solving", "Decision
 * Making", "Visual Thinking") from before this contract changed; those simply
 * find no entry here (or "Visual Thinking" no longer matches) and are left
 * without a value, exactly as they were originally generated — this function
 * is only ever invoked at generation time, never against already-stored data,
 * so existing records are unaffected either way.
 */
function attachThinkingStyleValues(
  thinkingStyles: Array<{ title: string; description: string; icon: string; value?: number }>,
  accuracyBySubtag: Record<string, unknown> | null | undefined
): Array<{ title: string; description: string; icon: string; value?: number }> {
  if (!accuracyBySubtag) return thinkingStyles;

  const TITLE_TO_SUBTAG: Record<string, string> = {
    'Pattern Recognition': 'pattern_recognition',
    'Spatial Reasoning': 'spatial_reasoning',
    'Verbal Reasoning': 'verbal_reasoning',
    'Logical Reasoning': 'logical_reasoning',
    'Numerical Reasoning': 'numerical_reasoning',
    'Data Interpretation': 'data_interpretation',
  };

  return thinkingStyles.map((style) => {
    const subtagKey = TITLE_TO_SUBTAG[style.title];
    if (!subtagKey) return style;

    const subtag = accuracyBySubtag[subtagKey] as { accuracy?: number } | undefined;
    if (!subtag || typeof subtag.accuracy !== 'number') return style;

    return { ...style, value: Math.round(subtag.accuracy) };
  });
}

const LEARNER_PLACEHOLDER = 'Learner';

/**
 * Puts the learner's name in place of the placeholder in every text of an AI report section.
 * Only the capitalised word is replaced, so "the learner" and object keys stay as they are.
 */
export function addLearnerName<T>(content: T, name: string | null | undefined): T {
  const learnerName = name?.trim();
  if (!learnerName) return content;
  const personalise = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replace(/\b(?:The )?Learner\b/g, () => learnerName);
    if (Array.isArray(value)) return value.map(personalise);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, personalise(entry)]));
    }
    return value;
  };
  return personalise(content) as T;
}

/** The scores are saved but the written report is missing; the result page offers a retry. */
function reportFailedResponse(attemptId: string): Response {
  return Response.json(
    {
      error: 'Your answers and scores are saved, but we could not finish writing your report. Please try again in a moment.',
      code: 'REPORT_GENERATION_FAILED',
      attemptId,
    },
    { status: 503 }
  );
}

async function tryFetchAdaptiveResults(supabase: any, sessionId: string) {
  const { data: session } = await supabase
    .from('adaptive_aptitude_sessions')
    .select('id, questions_answered, current_difficulty')
    .eq('id', sessionId)
    .maybeSingle();

  if (!session) return null;

  const { data: results } = await supabase
    .from('adaptive_aptitude_results')
    .select('aptitude_level, confidence_tag, tier, total_questions, total_correct, overall_accuracy, accuracy_by_difficulty, accuracy_by_subtag, path_classification, average_response_time_ms')
    .eq('session_id', session.id)
    .maybeSingle();

  return { session, results };
}

export async function analyzeMiddleSchool(
  context: AuthenticatedContext,
  supabase: any,
  attemptId: string,
  learnerId: string
) {
  try {
    // Step 1: Fetch attempt with all_responses
    const { data: attempt, error: attemptError } = await supabase
      .from('personal_assessment_attempts')
      .select('id, all_responses, grade_level, stream_id, started_at, adaptive_aptitude_session_id')
      .eq('id', attemptId)
      .eq('learner_id', learnerId)
      .single();

    if (attemptError || !attempt) {
      return Response.json({ error: 'Attempt not found' }, { status: 404 });
    }

    const allResponses = attempt.all_responses || {};
    const questionUUIDs = Object.keys(allResponses);

    if (questionUUIDs.length === 0) {
      return Response.json({ error: 'No responses found in attempt' }, { status: 400 });
    }

    // Step 2: Fetch all question metadata (BATCH QUERY - optimized)
    const { data: questions, error: questionsError } = await supabase
      .from('personal_assessment_questions')
      .select('id, section_id, category_mapping, metadata, question_type, question_text')
      .in('id', questionUUIDs);

    if (questionsError) {
      return Response.json(
        { error: 'Failed to fetch question metadata', message: questionsError.message },
        { status: 500 }
      );
    }

    if (!questions || questions.length === 0) {
      return Response.json(
        { error: 'Questions not found', details: 'Could not match responses to question metadata' },
        { status: 400 }
      );
    }

    // Index questions by UUID for O(1) lookup
    const questionMap = new Map<string, any>(questions.map((q: any) => [q.id, q]));

    // Step 2b: Look up section names/scales to identify learning preference questions
    // and to know each section's max rating value (scales differ: 1-5 for most sections, 0-4 for exposure_index).
    const sectionIds = [...new Set(questions.map((q: any) => q.section_id).filter(Boolean))];
    let learningPrefSectionId: string | null = null;
    const sectionScaleMax = new Map<string, number>();
    // Section name lookup (e.g. 'middle_interest_discovery') so the growth map can
    // group the same rating responses by the section they came from.
    const sectionNameById = new Map<string, string>();
    if (sectionIds.length > 0) {
      const { data: sections } = await supabase
        .from('personal_assessment_sections')
        .select('id, name, response_scale')
        .in('id', sectionIds);
      if (sections) {
        const lpSection = sections.find((s: any) => s.name === 'middle_learning_preferences');
        learningPrefSectionId = lpSection?.id ?? null;

        for (const section of sections) {
          sectionNameById.set(section.id, section.name);
          if (!questions.some((q: any) => q.section_id === section.id && q.question_type === 'rating')) continue;
          const scale = requireResponseScale(section.response_scale, section.name);
          const maxValue = Math.max(...scale.map(option => option.value));
          sectionScaleMax.set(section.id, maxValue);
        }
      }
    }

    const requireSectionMaximum = (sectionId: string): number => {
      const maximum = sectionScaleMax.get(sectionId);
      if (maximum === undefined) throw new Error(`Missing rating scale for section ${sectionId}`);
      return maximum;
    };

    // Step 3: Aggregate ratings into strength dimensions and capability areas
    const strengthsByDimension = new Map<string, number[]>();

    // Doc-aligned capability-area aggregation (evalution.txt section 4/12): groups the same
    // rating responses by the coarse metadata.capability_area (e.g. "Self / EQ", "Social / SQ")
    // instead of the fine-grained strength_type, so EQ and SQ each produce one combined
    // percentage score rather than a flat list of single-item dimensions.
    const capabilityRawByArea = new Map<string, { total: number; max: number; count: number }>();

    for (const [uuid, answer] of Object.entries(allResponses)) {
      const question = questionMap.get(uuid);
      if (!question) continue;

      // Process strength dimensions from metadata
      if (question.metadata && typeof answer === 'number') {
        const strengthType = (question.metadata as any).strength_type;
        if (strengthType) {
          if (!strengthsByDimension.has(strengthType)) {
            strengthsByDimension.set(strengthType, []);
          }
          strengthsByDimension.get(strengthType)!.push(answer);
        }

        // Process capability-area grouping (Self/EQ, Social/SQ, etc.) for combined scores
        const capabilityArea = (question.metadata as any).capability_area;
        if (capabilityArea) {
          const maxValue = requireSectionMaximum(question.section_id);
          const entry = capabilityRawByArea.get(capabilityArea) ?? { total: 0, max: 0, count: 0 };
          entry.total += answer;
          entry.max += maxValue;
          entry.count += 1;
          capabilityRawByArea.set(capabilityArea, entry);
        }
      }
    }

    // Step 3b: Convert raw capability totals into percentage + 5-point score + status label,
    // following evalution.txt section 4 (percentage = raw/max*100, score_out_of_5 = percentage/20)
    // and section 6 (status label conversion table).
    const capabilityScores = Array.from(capabilityRawByArea.entries()).map(([capabilityArea, { total, max, count }]) => {
      const percentage = max > 0 ? (total / max) * 100 : 0;
      const scoreOutOf5 = Math.round((percentage / 20) * 100) / 100;
      return {
        capability_area: capabilityArea,
        raw_score: total,
        max_score: max,
        question_count: count,
        percentage: Math.round(percentage * 100) / 100,
        score_out_of_5: scoreOutOf5,
        status: getCapabilityStatusLabel(scoreOutOf5),
      };
    });

    // Step 3c: Build the learner-facing "Growth Map" — per-section groupings that a flat
    // strength_scores list cannot represent unambiguously (e.g. "Leadership"/"Reflection"
    // appear in both middle_strengths_character and middle_eq_sq). Everything here is derived
    // from the same rating responses; this is purely presentation grouping for the frontend
    // "My Beyond Marks Growth Map" and adds no new scoring logic.
    type GrowthItem = {
      label: string;
      capability_area: string | null;
      mission_trigger: string | null;
      score: number;
      max: number;
      percentage: number;
      score_out_of_5: number;
      status: string;
    };

    const interestWorlds: GrowthItem[] = [];
    const characterStrengths: GrowthItem[] = [];
    const selfEq: GrowthItem[] = [];
    const socialSq: GrowthItem[] = [];
    const exposureExplored: GrowthItem[] = [];
    const exposureToExplore: GrowthItem[] = [];

    for (const [uuid, answer] of Object.entries(allResponses)) {
      const question = questionMap.get(uuid);
      if (!question || typeof answer !== 'number' || !question.metadata) continue;

      const meta = question.metadata as any;
      const strengthType: string | undefined = meta.strength_type;
      if (!strengthType) continue;

      const sectionName = sectionNameById.get(question.section_id) ?? '';
      const maxValue = requireSectionMaximum(question.section_id);
      const percentage = maxValue > 0 ? Math.round((answer / maxValue) * 10000) / 100 : 0;
      const scoreOutOf5 = Math.round((percentage / 20) * 100) / 100;

      const item: GrowthItem = {
        label: strengthType,
        capability_area: meta.capability_area ?? null,
        mission_trigger: meta.mission_trigger ?? null,
        score: answer,
        max: maxValue,
        percentage,
        score_out_of_5: scoreOutOf5,
        status: getCapabilityStatusLabel(scoreOutOf5),
      };

      switch (sectionName) {
        case 'middle_interest_discovery':
          interestWorlds.push(item);
          break;
        case 'middle_strengths_character':
          characterStrengths.push(item);
          break;
        case 'middle_eq_sq':
          if (meta.capability_area === 'Social / SQ') socialSq.push(item);
          else selfEq.push(item);
          break;
        case 'exposure_index':
          // Exposure scale (0-4): 3-4 visited/tried => already explored; 0-2 => next to explore.
          if (answer >= 3) exposureExplored.push(item);
          else if (answer <= 2) exposureToExplore.push(item);
          break;
        default:
          break;
      }
    }

    const byScoreDesc = (a: GrowthItem, b: GrowthItem) => b.score - a.score || b.percentage - a.percentage;
    interestWorlds.sort(byScoreDesc);
    characterStrengths.sort(byScoreDesc);
    selfEq.sort(byScoreDesc);
    socialSq.sort(byScoreDesc);
    exposureExplored.sort(byScoreDesc);
    exposureToExplore.sort((a, b) => a.score - b.score);

    // "What I Have" = capability areas the learner is already strong in (Growing and above).
    // "What I Need Next" = the learner's next growth areas — always the 4 lowest-scoring
    // capabilities, regardless of absolute score. This is intentionally NOT a "< 3.0 gap"
    // filter: a learner who scores 3.0+ (or even 5/5) on every capability still has relatively
    // lower and higher areas, and "What I Need Next" should always point to their next growth
    // frontier rather than going empty once there are no genuine below-threshold gaps.
    const capabilitySorted = [...capabilityScores].sort((a, b) => b.score_out_of_5 - a.score_out_of_5);
    const whatIHave = capabilitySorted.filter((c) => c.score_out_of_5 >= 3.0).slice(0, 4);
    const whatINeedNext = [...capabilityScores]
      .sort((a, b) => a.score_out_of_5 - b.score_out_of_5)
      .slice(0, 4);

    // Recommended missions: the learner's strongest interest worlds carry a mission_trigger
    // (e.g. "Maker mission"); surface the top few as suggested next actions.
    const recommendedMissions = interestWorlds
      .filter((i) => i.mission_trigger)
      .slice(0, 3)
      .map((i) => ({
        title: i.mission_trigger as string,
        interest: i.label,
        capability_area: i.capability_area,
      }));

    const growthMap = {
      interest_worlds: interestWorlds,
      character_strengths: characterStrengths,
      self_social: { self_eq: selfEq, social_sq: socialSq },
      explorer_map: { explored: exposureExplored, to_explore: exposureToExplore },
      capability_wheel: capabilityScores,
      what_i_have: whatIHave,
      what_i_need_next: whatINeedNext,
      recommended_missions: recommendedMissions,
    };

    // Step 4: Aggregate strength scores
    const strengthScores: StrengthScore[] = Array.from(strengthsByDimension.entries()).map(
      ([dimension, ratings]) => ({
        dimension,
        ratings,
        average: Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 100) / 100,
      })
    );

    // Step 5: Extract learning preferences — questions in the middle_learning_preferences section
    const learningPreferences = Object.entries(allResponses)
      .filter(([uuid]) => {
        const q = questionMap.get(uuid);
        return q && learningPrefSectionId && q.section_id === learningPrefSectionId;
      })
      .reduce(
        (acc, [uuid, answer]) => {
          acc[uuid] = answer;
          return acc;
        },
        {} as Record<string, any>
      );

    // Step 6: Link adaptive aptitude session if exists
    let adaptiveData: AdaptiveAptitudeData | null = null;
    let aptitudeOverall: number | null = null;
    let resolvedSessionId: string | null = attempt.adaptive_aptitude_session_id ?? null;

    if (resolvedSessionId) {
      const fetched = await tryFetchAdaptiveResults(supabase, resolvedSessionId);

      if (fetched && !fetched.results) {
        // FIX: Do NOT swap to another learner session (data corruption — cross-attempt FK hijack). Treat as no adaptive data.
        const { createLogger: _logAssess } = await import('../../../../lib/logger');
        _logAssess('assessment').warn('Adaptive session has no results, skipping swap', { attemptId, learnerId, resolvedSessionId });
      }
      if (fetched?.results) {
        adaptiveData = {
          questionsAnswered: fetched.session.questions_answered,
          difficulty: fetched.session.current_difficulty,
          aptitudeLevel: fetched.results.aptitude_level ?? null,
          confidenceTag: fetched.results.confidence_tag ?? null,
          tier: fetched.results.tier ?? null,
          totalQuestions: fetched.results.total_questions ?? null,
          totalCorrect: fetched.results.total_correct ?? null,
          overallAccuracy: fetched.results.overall_accuracy ?? null,
          accuracyByDifficulty: fetched.results.accuracy_by_difficulty ?? null,
          accuracyBySubtag: fetched.results.accuracy_by_subtag ?? null,
          pathClassification: fetched.results.path_classification ?? null,
          averageResponseTimeMs: fetched.results.average_response_time_ms ?? null,
        };
        if (fetched.results.overall_accuracy != null) {
          aptitudeOverall = parseFloat(fetched.results.overall_accuracy);
        }
      }
    }

    // Step 7: Build profile snapshot
    // Collect free-text reflections (type='text' questions)
    const reflections: Array<{ question: string; answer: string }> = [];
    for (const [uuid, answer] of Object.entries(allResponses)) {
      const q = questionMap.get(uuid) as any;
      if (q?.question_type === 'text' && typeof answer === 'string' && answer.trim()) {
        reflections.push({ question: q.question_text, answer: answer.trim() });
      }
    }

    const profileSnapshot = {
      grade_level: attempt.grade_level,
      stream_id: attempt.stream_id,
      started_at: attempt.started_at,
      completed_at: new Date().toISOString(),
      top_strengths: getTopStrengths(strengthScores, 3),
      capability_scores: capabilityScores,
      growth_map: growthMap,
      reflections,
    };

    // Step 8: Validate results before storing - prevent empty data insertion
    const hasValidStrengths = strengthScores.length > 0;
    const hasValidCapabilities = capabilityScores.length > 0;

    if (!hasValidStrengths && !hasValidCapabilities) {
      return Response.json(
        { error: 'Failed to calculate assessment scores', details: 'No valid data could be extracted' },
        { status: 400 }
      );
    }

    // Step 9: Store results — upsert so re-running analyze on the same attempt updates rather than errors
    const { error: insertError } = await supabase
      .from('personal_assessment_results')
      .upsert(
        {
          attempt_id: attemptId,
          learner_id: learnerId,
          grade_level: attempt.grade_level,
          stream_id: attempt.stream_id || 'general',
          strength_scores: strengthScores,
          learning_preferences: learningPreferences,
          aptitude_scores: adaptiveData,
          aptitude_overall: aptitudeOverall,
          adaptive_aptitude_session_id: resolvedSessionId,
          profile_snapshot: profileSnapshot,
          growth_map: growthMap, // Dedicated column for faster querying
          created_at: new Date().toISOString(),
        },
        { onConflict: 'attempt_id' }
      );

    if (insertError) {
      return Response.json(
        { error: 'Failed to store results', message: insertError.message },
        { status: 500 }
      );
    }

    // Step 10: Follow-up UPDATE to guarantee adaptive aptitude data is correct.
    // The calculate_assessment_scores BEFORE INSERT trigger zeros aptitude_scores on fresh INSERTs;
    // a plain UPDATE bypasses BEFORE INSERT triggers and always wins.
    if (adaptiveData !== null || aptitudeOverall !== null) {
      const { error: aptitudeUpdateError } = await supabase
        .from('personal_assessment_results')
        .update({
          aptitude_scores: adaptiveData,
          aptitude_overall: aptitudeOverall,
          adaptive_aptitude_session_id: resolvedSessionId,
          growth_map: growthMap, // Keep growth_map in sync
        })
        .eq('attempt_id', attemptId);

      if (aptitudeUpdateError) {
        // Non-fatal — main upsert succeeded; continue
      }
    }

    // Step 11: Find the learner's name for the report. Without it the report keeps the placeholder.
    const { data: learner } = await supabase
      .from('learners')
      .select('name')
      .eq('id', learnerId)
      .maybeSingle();

    // Step 12: Generate reports using LLM (the scores above are already saved if this fails)
    // The AI service gets placeholders, never a child's real name or school; the name is added in Step 13.
    // Generates all 8 outputs: character strengths, capability insights, assessment report, missions, interest worlds, explorer insights, thinking styles, what I have/need
    // Pass aptitude scores so thinking_styles is based on actual problem-solving performance
    const reports = await generateMiddleSchoolReports(
      growthMap,
      LEARNER_PLACEHOLDER,
      attempt.grade_level,
      'School',
      context.env as Record<string, string>,
      adaptiveData  // ← Pass adaptive aptitude data for thinking_styles
    );

    if (!reports) {
      return reportFailedResponse(attemptId);
    }

    // Step 13: Store reports in gemini_results
    // Stores complete growthMap (evaluated data) + all LLM-generated insights.
    // what_i_have/what_i_need (BRD FR-33) are deterministic, not LLM-generated —
    // see growthMap.what_i_have/what_i_need_next above (Step 3c).
    // Attach real Adaptive Aptitude accuracy to each of the 4 Gemini-selected
    // thinking_styles entries (Gemini chooses which 4 of the 6 legitimate
    // categories to use; every legitimate title has a real matching subtag,
    // so all 4 should receive a value here). Gemini's own title/description/
    // icon output is untouched — this is a pure application-code merge after
    // generation, not something Gemini is asked to generate or echo.
    const thinkingStylesWithValues = attachThinkingStyleValues(
      addLearnerName(reports.thinking_styles, learner?.name),
      adaptiveData?.accuracyBySubtag ?? null
    );

    const { error: reportUpdateError } = await supabase
      .from('personal_assessment_results')
      .update({
        gemini_results: {
          ...growthMap,
          // No name here: its tags are labels such as "Determined Learner".
          character_strengths_descriptions: reports.character_strengths_descriptions,
          capability_insights: addLearnerName(reports.capability_insights, learner?.name),
          assessmentReport: addLearnerName(reports.assessmentReport, learner?.name),
          mission_recommendations: addLearnerName(reports.mission_recommendations, learner?.name),
          my_interest_worlds: addLearnerName(reports.my_interest_worlds, learner?.name),
          explorer_insights: addLearnerName(reports.explorer_insights, learner?.name),
          thinking_styles: thinkingStylesWithValues,
          // Deterministic, evidence-derived values — NOT Gemini output. Gemini was
          // previously asked to compute these itself and frequently echoed the
          // prompt's own illustrative example values instead of this learner's
          // real scores (e.g. always "Social / SQ": 4.5, "Communication": 4.2).
          // growthMap.what_i_have / what_i_need_next are already computed above
          // (Step 3c) directly from this learner's real capability_wheel scores.
          what_i_have: growthMap.what_i_have,
          what_i_need: growthMap.what_i_need_next,
          stage_guidance: addLearnerName(reports.stage_guidance, learner?.name),
        },
      })
      .eq('attempt_id', attemptId);

    if (reportUpdateError) {
      console.error('[MIDDLE-SCHOOL-ANALYSIS] Failed to store reports:', reportUpdateError.message);
      return reportFailedResponse(attemptId);
    }

    return Response.json(
      {
        success: true,
        strengthScores,
        capabilityScores,
        growthMap,
        learningPreferences,
        adaptiveData,
        aptitudeOverall,
        adaptiveSessionId: resolvedSessionId,
        profileSnapshot,
        reportsGenerated: true,
      },
      { status: 200 }
    );
  } catch (error) {
    return Response.json(
      {
        error: 'Middle school analysis failed',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}
