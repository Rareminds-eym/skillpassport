import { withAuth } from '../lib/auth';
import { getServiceClient } from '../lib/supabase';
import type { AuthenticatedPagesContext } from '../lib/types';

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** Active personal-assessment streams. */
export const onRequestGet = withAuth(async (context: AuthenticatedPagesContext) => {
  if (new URL(context.request.url).search) return json({ error: 'Invalid assessment streams query' }, 400);
  const { data, error } = await getServiceClient(context.env).from('personal_assessment_streams').select('*').eq('is_active', true);
  if (error || !Array.isArray(data)) return json({ error: 'Assessment streams unavailable' }, 503);
  return json({ streams: data });
});
