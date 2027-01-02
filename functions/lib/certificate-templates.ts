import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { getCorsHeaders } from './cors';

/** Must match the learner_group CHECK in 20270412030000_create_certificate_templates.sql. */
export type LearnerGroup = 'school_learner' | 'college_learner' | 'teacher';

// The three learner types SkillPassport offers. Event members (such as 100k) have one of these types too:
// an event gets its own design through the rules of the courses it assigns.
const GROUP_BY_LEARNER_TYPE = new Map<string, LearnerGroup>([
  ['school', 'school_learner'],
  ['school_student', 'school_learner'],
  ['college', 'college_learner'],
  ['college_student', 'college_learner'],
  ['teacher', 'teacher'],
]);

export interface TemplateRule {
  template_id: string;
  course_id: string | null;
  learner_group: string;
}

/**
 * The learner's group, or null when the learner type is empty or unknown. Learners pick their type after their
 * first login (bulk-imported learners start without one); until then no design matches, so they get no certificate.
 */
export function learnerGroup(learnerType: string | null | undefined): LearnerGroup | null {
  return GROUP_BY_LEARNER_TYPE.get(learnerType?.trim().toLowerCase() ?? '') ?? null;
}

/**
 * Pick the design for a learner: this course's design for their group, else the default for their group.
 * `rules` holds this course's rules and the every-course (default) rules.
 */
export function pickTemplateId(rules: readonly TemplateRule[], group: LearnerGroup | null): string | null {
  if (!group) return null;
  const groupRules = rules.filter(rule => rule.learner_group === group);
  return (groupRules.find(rule => rule.course_id !== null) ?? groupRules.find(rule => rule.course_id === null))?.template_id ?? null;
}

interface CertificateLearner { learnerType: string | null }

/** Resolve the published design for the logged-in learner. Returns null when no rule matches. */
export async function resolveCertificateTemplate(
  db: SupabaseClient,
  { learnerType, courseId }: CertificateLearner & { courseId: string },
) {
  const group = learnerGroup(learnerType);
  if (!group) return null;
  const rules = await db.from('certificate_template_assignments')
    .select('template_id, course_id, learner_group, certificate_templates!inner(status)')
    .eq('certificate_templates.status', 'published')
    .eq('learner_group', group)
    .or(`course_id.eq.${z.string().uuid().parse(courseId)},course_id.is.null`);
  if (rules.error) throw rules.error;

  const templateId = pickTemplateId(rules.data ?? [], group);
  if (!templateId) return null;

  const template = await db.from('certificate_templates')
    .select('id, code, version, html_template, labels, width, height').eq('id', templateId).maybeSingle();
  if (template.error) throw template.error;
  return template.data;
}

/** The courses the logged-in learner can get a certificate for, so the app only shows buttons that work. */
export async function certificateAvailability(
  db: SupabaseClient, { learnerType }: CertificateLearner,
): Promise<{ everyCourse: boolean; courseIds: string[] }> {
  const group = learnerGroup(learnerType);
  if (!group) return { everyCourse: false, courseIds: [] };
  // ponytail: reads up to 1000 rules (PostgREST max_rows). Every-course rules sort first, so the limit only
  // matters with no default design and hundreds of course rules; then page the query.
  const { data, error } = await db.from('certificate_template_assignments')
    .select('course_id, certificate_templates!inner(status)')
    .eq('certificate_templates.status', 'published')
    .eq('learner_group', group)
    .order('course_id', { ascending: true, nullsFirst: true });
  if (error) throw error;
  const courseIds = (data ?? []).map(rule => rule.course_id as string | null);
  return {
    everyCourse: courseIds.includes(null),
    courseIds: [...new Set(courseIds.filter((id): id is string => id !== null))],
  };
}

/**
 * Fields the browser may set on a certificate. Anything else it sends is dropped;
 * the owner and the approval fields are set by the server. The design id is checked against the design
 * the server picks for this learner and course.
 */
export const certificateInput = z.object({
  title: z.string().min(1).max(1000),
  issuer: z.string().max(500).nullish(),
  level: z.string().max(200).nullish(),
  credential_id: z.string().min(1).max(200),
  link: z.string().min(1).max(2048),
  issued_on: z.string().max(40).nullish(),
  description: z.string().max(2000).nullish(),
  template_id: z.string().uuid(),
});

/** True only for a PNG that this login uploaded, served by this app's public certificate endpoint. */
export function isOwnCertificateLink(link: string, actorId: string, request: Request): boolean {
  let url: URL;
  try { url = new URL(link); } catch { return false; }
  const sameApp = url.origin === new URL(request.url).origin
    || getCorsHeaders(url.origin)['Access-Control-Allow-Origin'] === url.origin;
  const [folder, owner, file, ...rest] = (url.searchParams.get('key') ?? '').split('/');
  return sameApp && url.pathname === '/api/storage/course-certificate' && rest.length === 0
    && folder === 'uploads' && owner === actorId && /^[\w-]+\.png$/.test(file ?? '');
}
