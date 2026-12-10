// Notifications Feature - Public API

// Model
export { useNotifications } from './model/useNotifications';

export type { AdminNotificationType } from './model/useAdminNotifications';

export { useAdminNotifications } from './model/useAdminNotifications';
export { useNewNotificationToast } from './model/useNewNotificationToast';

export type { NotificationType } from './model/useNotifications';

// API
export { createlearnerNotification, createNotification } from './api/notificationService';
export { assignmentNotificationTarget, assignmentNotificationTypes } from './model/assignmentNotificationTarget';
