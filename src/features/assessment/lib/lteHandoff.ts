/**
 * LTE sends a learner here with `?source=lte&target_app=lte&redirect_uri=...` (see
 * gapToCourse's buildTakeAssessmentPath / lte's buildAssessmentUrl) so AssessmentResult.jsx
 * can bounce them straight back once the assessment is scored. Every navigate() between the
 * test page and the result page must carry these params forward, or that bounce-back never
 * fires and the learner is stranded on the full report instead of returning to LTE.
 */
export function appendLteHandoffParams(path: string): string {
  if (typeof window === 'undefined') return path;
  const current = new URLSearchParams(window.location.search);
  const source = current.get('source');
  const redirectUri = current.get('redirect_uri');
  if (source !== 'lte' || !redirectUri) return path;

  const extra = new URLSearchParams({ source, redirect_uri: redirectUri });
  const targetApp = current.get('target_app');
  if (targetApp) extra.set('target_app', targetApp);

  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}${extra.toString()}`;
}
