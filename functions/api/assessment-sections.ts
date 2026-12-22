import { withAuth } from '../lib/auth';
import { getServiceClient } from '../lib/supabase';
import type { AuthenticatedPagesContext } from '../lib/types';

const gradeLevel = /^[a-z0-9_]{1,40}$/;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** Active personal-assessment sections, optionally for one database grade level. */
export const onRequestGet = withAuth(async (context: AuthenticatedPagesContext) => {
  const params = new URL(context.request.url).searchParams;
  const grade = params.get('gradeLevel');
  if ([...params.keys()].some(key => key !== 'gradeLevel' || params.getAll(key).length !== 1)
    || (grade !== null && !gradeLevel.test(grade))) {
    return json({ error: 'Invalid assessment sections query' }, 400);
  }
  let query = getServiceClient(context.env).from('personal_assessment_sections').select('*').eq('is_active', true);
  if (grade) query = query.eq('grade_level', grade);
  const { data, error } = await query.order('order_number');
  if (error || !Array.isArray(data)) return json({ error: 'Assessment sections unavailable' }, 503);
  return json({ sections: data });
});
