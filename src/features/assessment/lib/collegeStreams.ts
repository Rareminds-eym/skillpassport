import { normalizeStreamId } from './streamUtils';

/**
 * Streams in `personal_assessment_streams` with grade_level 'college'.
 *
 * The backend takes the grade from the stream, so the after-12th ids (bca, bba, bcom) are left out
 * on purpose: they would start the after-12th assessment.
 */
const COLLEGE_STREAM_IDS: ReadonlySet<string> = new Set([
  'college', 'mba', 'mca',
  'btech_cse', 'btech_ece', 'btech_it', 'btech_mech', 'btech_civil', 'btech_eee', 'btech_aiml',
  'btech_ds', 'btech_biotech', 'btech_chem',
  'bsc_physics', 'bsc_chemistry', 'bsc_maths', 'bsc_cs', 'bsc_biology', 'bsc_biotech', 'bsc_agri',
  'bba_marketing', 'bba_finance', 'bba_hr', 'bba_intl',
  'bca_ds', 'bca_cloud', 'bcom_accounts', 'bcom_banking', 'bcom_tax', 'ba_polsci',
  'bpharma', 'bdes', 'bdes_fashion', 'bdes_interior', 'bdes_graphic',
]);

/**
 * Pick the assessment stream for a college learner's program.
 *
 * A program without its own college stream uses the shared 'college' stream. The real program name
 * is saved by the server in the attempt's `learner_context`.
 */
export function resolveCollegeStreamId(programName: string | null | undefined): string {
  // 'cs' means Computer Science as an after-12th id, but Company Secretary as a program.
  if (/\bcompany secretary\b/i.test(programName ?? '')) return 'college';

  const streamId = normalizeStreamId(programName);
  if (streamId === 'cs') return 'bsc_cs';
  // There is one stream for every MBA specialisation.
  if (streamId.startsWith('mba_')) return 'mba';
  return COLLEGE_STREAM_IDS.has(streamId) ? streamId : 'college';
}
