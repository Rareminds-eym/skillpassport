import type { PagesFunction } from '../../../lib/types';
import { getContextUser } from '../../../lib/auth';
import { handlePDFReceipt } from '../handlers/pdf-receipt';
import { createSupabaseClient } from '../../../lib/supabase';

export const onRequestGet: PagesFunction = async (context) => {
  const { orderId } = context.params as { orderId: string };
  const supabase = createSupabaseClient(context.env);
  const user = getContextUser(context);
  return await handlePDFReceipt(orderId, context.env, supabase, user);
};
