/** The one stream that serves many programs; its question sets are separated by program. */
export const MULTI_PROGRAM_STREAM = 'college';
const MAX_KEY_LENGTH = 255;

/** Short and full spellings of the same degree, written without spaces or dots. */
const PROGRAM_ALIASES: Readonly<Record<string, string>> = {
  bca: 'bachelor of computer applications',
  bachelorofcomputerapplication: 'bachelor of computer applications',
  bba: 'bachelor of business administration',
  bcom: 'bachelor of commerce',
  ba: 'bachelor of arts',
  bsc: 'bachelor of science',
  bs: 'bachelor of science',
  btech: 'bachelor of technology',
  be: 'bachelor of engineering',
  mcom: 'master of commerce',
  ma: 'master of arts',
  msc: 'master of science',
  mtech: 'master of technology',
};

/**
 * One readable key per program, so "M.Com" and "Master of Commerce" share a question set.
 * The key is also the program name given to the AI. Unknown names are kept as typed.
 */
export function toProgramKey(programName: string | null | undefined, degreeLevel?: string | null): string {
  const name = (programName ?? '')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, MAX_KEY_LENGTH)
    .trim();
  const compact = name.replace(/ /g, '');
  // "ME" is typed by undergraduates for Mechanical Engineering and is also a postgraduate degree.
  if (compact === 'me') return degreeLevel === 'postgraduate' ? 'master of engineering' : 'mechanical engineering';
  return Object.hasOwn(PROGRAM_ALIASES, compact) ? PROGRAM_ALIASES[compact] : name;
}

/**
 * The program key saved on the learner's own attempt, or '' when the stream is itself the program.
 *
 * It is read from the attempt, never from the request, so a caller cannot store questions under
 * another program. Without an attempt id the learner's open attempt is used (there is at most one).
 *
 * @throws when the attempt cannot be read; falling back to '' would show another program's questions.
 */
export async function getAttemptProgramKey(
  db: any,
  learnerId: string,
  streamId: string,
  attemptId?: string | null
): Promise<string> {
  if (streamId !== MULTI_PROGRAM_STREAM) return '';

  let query = db
    .from('personal_assessment_attempts')
    .select('learner_context')
    .eq('learner_id', learnerId)
    .eq('stream_id', streamId);
  query = attemptId
    ? query.eq('id', attemptId)
    : query.eq('status', 'in_progress').order('started_at', { ascending: false }).limit(1);

  const { data, error } = await query.maybeSingle();
  if (error) throw new Error('Assessment program unavailable');
  const key = data?.learner_context?.programKey;
  return typeof key === 'string' ? key : '';
}
