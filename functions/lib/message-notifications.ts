import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyRealtime } from './realtime';

/** Publish the trigger-created notification, never create a second notification. */
export async function publishMessageNotification(
  db: SupabaseClient,
  env: Parameters<typeof notifyRealtime>[0],
  messageId: string | number,
): Promise<void> {
  try {
    const { data, error } = await db.from('notifications').select('*')
      .eq('type', 'new_message').eq('metadata->>message_id', String(messageId)).maybeSingle();
    if (error) throw error;
    // A recipient's preference may intentionally suppress this notification.
    if (data) await notifyRealtime(env, 'notifications', 'INSERT', data);
  } catch (error) {
    console.error(JSON.stringify({ message: 'message_notification_publish_failed', messageId: String(messageId),
      error: error instanceof Error ? error.message : String(error) }));
  }
}
