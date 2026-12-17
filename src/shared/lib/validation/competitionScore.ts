export const COMPETITION_SCORE_ERROR = 'Enter a score between 1 and 100 for every participant.';

export function isValidCompetitionScore(score: unknown): score is number {
  return typeof score === 'number' && Number.isFinite(score) && score >= 1 && score <= 100;
}
