import type { PagesFunction } from '../../lib/types';
import { apiError } from '../../lib/response';
import { handleGenericEmail } from './handlers/generic';
import { getServiceClient } from '../../lib/supabase';

export const onRequestPost: PagesFunction = async (context) => {
  const body: any = await context.request.json().catch(() => null);
  if (!body) return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON in request body', context.request);
  const supabase = getServiceClient(context.env);
  return await handleGenericEmail(body, context.env, supabase);
};
