import { getContextUser, withAuth } from '../../lib/auth';
import { apiError } from '../../lib/response';
import { ROLE_CATEGORIES } from '../../lib/roleCategories';
import type { PagesFunction } from '../../lib/types';

const PUBLIC_POST_ROUTES = new Set(['/verification', '/password-reset', '/sales-enquiry']);

export const onRequest: PagesFunction = async (context) => {
  const url = new URL(context.request.url);
  const path = url.pathname.replace('/api/email', '');

  if (context.request.method === 'GET') {
    // Receipt PDFs contain personal/payment data: authentication is
    // required even though the handler re-checks ownership by email.
    if (path.startsWith('/download-receipt')) {
      return withAuth(async () => context.next())(context);
    }
    return context.next();
  }

  if (PUBLIC_POST_ROUTES.has(path)) {
    return context.next();
  }

  // Relays with caller-chosen recipients and no product caller stay platform-admin only.
  if (['/send', '', '/invitation', '/countdown', '/send-bulk-countdown'].includes(path)) {
    // The generic relay sends caller-supplied HTML to arbitrary
    // recipients from the platform sender. No product flow uses it;
    // restrict it to platform administrators.
    return withAuth(async (authContext) => {
      const user = getContextUser(authContext);
      const roles: readonly string[] = user.roles ?? [];
      const isPlatformAdmin = roles.some((role) => (ROLE_CATEGORIES.system as readonly string[]).includes(role));
      if (!isPlatformAdmin) {
        return apiError(403, 'FORBIDDEN', 'Platform administrator access required', context.request);
      }
      return context.next();
    })(context);
  }

  return withAuth(async () => context.next())(context);
};
