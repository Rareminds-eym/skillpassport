import { useNavigate } from 'react-router-dom';

export function messageNotificationTarget(notification: { type: string; action_url?: string | null }): string | null {
  if (!['new_message', 'message_reply'].includes(notification.type)) return null;
  const target = notification.action_url;
  return target && /^\/(?:school-admin\/communication\/messages-learner|educator\/communication|learner\/messages)\?/.test(target)
    ? target : null;
}

export function MessageNotificationLink({ notification, markRead, onClose }: {
  notification: { id: string; type: string; action_url?: string | null };
  markRead: (id: string) => unknown;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const target = messageNotificationTarget(notification);
  if (!target) return null;
  return <button className="mt-2 text-xs font-medium text-blue-600 hover:text-blue-800" onClick={() => {
    void Promise.resolve().then(() => markRead(notification.id)).catch(error => {
      console.error('Failed to mark message notification as read', error);
    });
    navigate(target);
    onClose();
  }}>Open message</button>;
}
