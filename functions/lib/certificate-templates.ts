import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { getCorsHeaders } from './cors';

/** Must match the learner_group CHECK in 20270412030000_create_certificate_templates.sql. */
export type LearnerGroup =
  | '100k_learner' | '100k_educator' | 'school_learner' | 'college_learner' | 'educator' | 'teacher';

const GROUP_BY_LEARNER_TYPE = new Map<string, LearnerGroup>([
  ['school', 'school_learner'],
  ['school_student', 'school_learner'],
  ['college', 'college_learner'],
  ['college_student', 'college_learner'],
  ['educator', 'educator'],
  ['teacher', 'teacher'],
]);

const GROUP_BY_EVENT_ID: Record<string, LearnerGroup> = {
  'EVT-RM-LRN100-2026-001': '100k_learner',
  'EVT-RM-EDU100-2026-002': '100k_educator',
};

export interface TemplateRule {
  template_id: string;
  course_id: string | null;
  learner_group: string | null;
}

/** The groups a learner belongs to, most specific first: a 100k event wins over the learner type. */
export function learnerGroups(learnerType: string | null | undefined, eventIds: readonly string[]): LearnerGroup[] {
  const groups = Object.entries(GROUP_BY_EVENT_ID)
    .filter(([eventId]) => eventIds.includes(eventId))
    .map(([, group]) => group);
  const base = GROUP_BY_LEARNER_TYPE.get(learnerType?.trim().toLowerCase() ?? '');
  return base ? [...groups, base] : groups;
}

/**
 * Pick the design for a learner. Order: this course + group, this course + everyone,
 * every course + group, then the default. `rules` holds this course's rules and the every-course rules.
 */
export function pickTemplateId(rules: readonly TemplateRule[], groups: readonly LearnerGroup[]): string | null {
  const courseRules = rules.filter(rule => rule.course_id !== null);
  const everyCourseRules = rules.filter(rule => rule.course_id === null);
  for (const scope of [courseRules, everyCourseRules]) {
    for (const group of [...groups, null]) {
      const match = scope.find(rule => rule.learner_group === group);
      if (match) return match.template_id;
    }
  }
  return null;
}

/** Paid 100k registrations, matched by account id or by the login's verified email. */
async function paidEventIds(db: SupabaseClient, actorId: string, email: string | undefined): Promise<string[]> {
  const registrations = () => db.from('event_registrations').select('event_id')
    .in('event_id', Object.keys(GROUP_BY_EVENT_ID)).eq('payment_status', 'completed');
  const queries = [registrations().eq('user_id', actorId)];
  // ilike matches any letter case. Skip emails holding wildcards so they can never match someone else's row.
  if (email && !/[*%\\]/.test(email)) queries.push(registrations().ilike('email', email.trim().replace(/_/g, '\\_')));
  const results = await Promise.all(queries);
  return results.flatMap(({ data, error }) => {
    if (error) throw error;
    return (data ?? []).map(row => String(row.event_id));
  });
}

interface CertificateLearner { actorId: string; email?: string; learnerType: string | null }

/** Resolve the published design for the logged-in learner. Returns null when no rule matches. */
export async function resolveCertificateTemplate(
  db: SupabaseClient,
  { actorId, email, learnerType, courseId }: CertificateLearner & { courseId: string },
) {
  const [eventIds, rules] = await Promise.all([
    paidEventIds(db, actorId, email),
    db.from('certificate_template_assignments')
      .select('template_id, course_id, learner_group, certificate_templates!inner(status)')
      .eq('certificate_templates.status', 'published')
      .or(`course_id.eq.${z.string().uuid().parse(courseId)},course_id.is.null`),
  ]);
  if (rules.error) throw rules.error;

  const templateId = pickTemplateId(rules.data ?? [], learnerGroups(learnerType, eventIds));
  if (!templateId) return null;

  const template = await db.from('certificate_templates')
    .select('id, code, version, html_template, labels, width, height').eq('id', templateId).maybeSingle();
  if (template.error) throw template.error;
  return template.data;
}

/** The courses the logged-in learner can get a certificate for, so the app only shows buttons that work. */
export async function certificateAvailability(
  db: SupabaseClient, { actorId, email, learnerType }: CertificateLearner,
): Promise<{ everyCourse: boolean; courseIds: string[] }> {
  const groups = learnerGroups(learnerType, await paidEventIds(db, actorId, email));
  // ponytail: reads up to 1000 rules (PostgREST max_rows). Every-course rules sort first, so the limit only
  // matters with no default design and hundreds of course rules; then page the query.
  const { data, error } = await db.from('certificate_template_assignments')
    .select('course_id, certificate_templates!inner(status)')
    .eq('certificate_templates.status', 'published')
    .or(groups.length ? `learner_group.is.null,learner_group.in.(${groups.join(',')})` : 'learner_group.is.null')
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
 * the owner and the approval fields are set by the server.
 */
export const certificateInput = z.object({
  title: z.string().min(1),
  issuer: z.string().nullish(),
  level: z.string().nullish(),
  credential_id: z.string().min(1),
  link: z.string().min(1),
  issued_on: z.string().nullish(),
  description: z.string().nullish(),
  template_id: z.string().uuid().nullish(),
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
