interface PresentedJob {
  job_title?: string;
  title?: string;
  salary_range_min?: number | null;
  salary_range_max?: number | null;
  stipend_or_salary?: string;
  application_link?: string;
  status?: string;
  is_active?: boolean;
  deadline?: string | null;
  closing_date?: string;
  learning_eligibility?: { canApply?: boolean; outcome?: string; firstGapRequirement?: unknown; readinessGap?: { current: number | null; required: number } | null; hasActiveTrack?: boolean };
}
interface LearnerApplicationProfile {
  currentBacklogs?: number | string;
}
/** Narrow repair of punctuation corrupted by the legacy UTF-8/CP437 seed export. */
export function opportunityText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replaceAll('ΓÇö', '—')
    .replaceAll('ΓÇô', '–')
    .replaceAll('ΓÇÖ', '’')
    .replaceAll('ΓÇ£', '“')
    .replaceAll('ΓÇ¥', '”')
    .replaceAll('ΓÇª', '…');
}

export function jobTitle(job: PresentedJob | null | undefined) {
  return opportunityText(job?.job_title || job?.title) || 'Job opportunity';
}
export function jobSalary(job: PresentedJob | null | undefined) {
  const min = job?.salary_range_min,
    max = job?.salary_range_max;
  if (min == null && max == null)
    return opportunityText(job?.stipend_or_salary) || 'Salary not specified';
  const currency = (value: number) =>
    new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0,
    }).format(value);
  return min != null && max != null
    ? `${currency(min)} – ${currency(max)}`
    : min != null
      ? `${currency(min)}+`
      : `Up to ${currency(max)}`;
}
export function applicationState(
  job: PresentedJob | null | undefined,
  {
    isApplied = false,
    isApplying = false,
    learnerData = null as LearnerApplicationProfile | null,
  } = {},
) {
  if (isApplied)
    return {
      disabled: true,
      action: 'applied' as const,
      label: job?.application_link
        ? 'Application Recorded'
        : 'Application Submitted',
    };
  if (isApplying) return { disabled: true, action: 'applying' as const, label: 'Submitting…' };
  // The API closes jobs using deadline; closing_date is legacy display metadata.
  const deadline = job?.deadline;
  if (job?.is_active === false || (job?.status && job.status !== 'open') ||
      (deadline != null && !(Date.parse(deadline) > Date.now())))
    return { disabled: true, action: 'disabled' as const, label: 'Applications closed' };
  if (Number(learnerData?.currentBacklogs || 0) > 0)
    return { disabled: true, action: 'disabled' as const, label: 'Clear backlogs to apply' };
  // TSD-learner-opportunities-lte-eligibility.yml impact_analysis: the card's primary CTA
  // swaps to Start Course when the policy-gated outcome is blocked, instead of a dead
  // "Requirements not met" disable — the learner can always act on a blocked outcome by
  // starting the specific gap-closing course.
  const outcome = job?.learning_eligibility?.outcome;
  if (outcome === 'temporarily_unavailable')
    return { disabled: true, action: 'disabled' as const, label: 'Learning evaluation unavailable' };
  // A learner with zero active LTE tracks has no course/path to send them into yet at all -
  // for either a capability gap or a pure readiness gap, the only real next step is the LTE
  // assessment itself (PRD AC-20 / §8.3.1 "never leave the learner at a dead end"). This gets
  // its own action/CTA, pointed straight at the assessment screen, instead of either of the
  // two branches below (which assume a track already exists to start/continue a course on).
  if (outcome === 'blocked' && job?.learning_eligibility?.hasActiveTrack === false)
    return { disabled: false, action: 'take_assessment' as const, label: 'Take Assessment to Start' };
  // A pure readiness gap (no specific capability/course tied to it) has nowhere concrete to
  // send the learner to start a course, so it gets its own CTA pointed at their LTE path
  // instead of reusing Start Course's course-specific deep link (PRD §11.3 "Readiness gap").
  if (outcome === 'blocked' && job?.learning_eligibility?.readinessGap && !job?.learning_eligibility?.firstGapRequirement)
    return { disabled: false, action: 'improve_readiness' as const, label: 'Continue LTE Path' };
  if (outcome === 'blocked')
    return { disabled: false, action: 'start_course' as const, label: 'Start Course' };
  if (job?.learning_eligibility?.canApply === false)
    return { disabled: true, action: 'disabled' as const, label: 'Requirements not met' };
  // FR-031/AC-22: Open/Advisory policy letting an application through despite an unmet
  // mandatory requirement must never read as the plain "Apply Now" (and never the banned
  // generic "Apply Anyway") - it gets its own explicit "Continue to Apply" CTA instead.
  // Only reachable here when policy !== 'strict', since Strict's own mandatory-gap cases
  // are already returned above as blocked/start_course/improve_readiness.
  // 'not_eligible' covers a real unmet gap (capability, readiness, or qualification);
  // 'pending_evaluation' covers evidence submitted but not yet reviewer-approved - both are
  // mandatory requirements not yet actually met. 'partially_eligible' is excluded: mandatory
  // requirements are already satisfied there, only a non-mandatory preferred one is open.
  if (outcome === 'not_eligible' || outcome === 'pending_evaluation')
    return { disabled: false, action: 'continue_to_apply' as const, label: 'Continue to Apply' };
  return { disabled: false, action: 'apply' as const, label: 'Apply Now' };
}
export function textItems(value: unknown): string[] {
  if (Array.isArray(value))
    return value
      .filter((item): item is string => typeof item === 'string')
      .map(opportunityText);
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return textItems(parsed);
  } catch {
    /* Plain text is also supported. */
  }
  return value.split(/\n/).filter(Boolean).map(opportunityText);
}
