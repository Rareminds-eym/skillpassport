import { withAuth } from '../../lib/auth';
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


  return withAuth(async () => context.next())(context);
};
