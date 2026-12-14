/**
 * Storage API - Pages Function
 * Handles R2 storage operations with JWT authentication
 */

import type { PagesFunction } from '../../lib/types';
import { jsonResponse } from '../../lib/response';
import { corsHeaders } from '../../lib/cors';
import { withAuth, getContextUser } from '../../lib/auth';
import type { AuthUser } from '../../lib/auth';
import { createSupabaseClient, createSupabaseAdminClient } from '../../lib/supabase';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAuthenticationError } from './utils/error-handling';
import { createLogger } from '../../lib/logger';

const logger = createLogger('storage-api');

// Import all handlers
import { handleUpload } from './handlers/upload';
import { handleDelete } from './handlers/delete';
import { handlePresigned, handleConfirm, handleGetFileUrl, handleProfileMediaUrl } from './handlers/presigned';
import { handleDocumentAccess } from './handlers/document-access';
import { handleSignedUrl, handleSignedUrls } from './handlers/signed-url';
import { handleUploadPaymentReceipt, handleGetPaymentReceipt, handleGetPaymentReceiptPresigned } from './handlers/payment-receipt';
import { handleCourseCertificate } from './handlers/certificate';
import { handleCertificateDesignImage } from './handlers/certificate-design-image';
import { handleExtractContent } from './handlers/extract-content';
import { handleListFiles } from './handlers/list-files';
import { handleGetAuthenticatedUrl } from './handlers/get-authenticated-url';
import { handleMediaProxy } from './handlers/media-proxy';
import { handleCourseResource } from './handlers/course-resource';
import { handleCourseSlideQuizzes } from './handlers/course-slide-quizzes';
import { handleVideoPortfolioUpload, handleVideoPortfolioDownload, handleVideoPortfolioDelete, handleVideoPortfolioPublicUrl } from './handlers/video-portfolio';

// Extended context type with authentication
export interface AuthenticatedContext {
  request: Request;
  env: any;
  params?: Record<string, string>;
  waitUntil?: (promise: Promise<any>) => void;
  next?: () => Promise<Response>;
  data?: Record<string, any>;
  user?: AuthUser;
  supabase?: SupabaseClient;
  supabaseAdmin?: SupabaseClient;
}

export const onRequest: PagesFunction = async (context) => {
  const { request, env } = context;

  // Handle CORS preflight - allow all origins, JWT auth via Authorization header
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...corsHeaders,
        'Access-Control-Max-Age': '86400',
        // Storage API specific headers
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, x-client-info, apikey, x-upload-context',
      }
    });
  }

  const url = new URL(request.url);
  const path = url.pathname.replace('/api/storage', '');

  try {
    // Health check endpoint
    if (!path || path === '/') {
      if (request.method === 'GET') {
        return jsonResponse({
          status: 'ok',
          service: 'storage-api',
          version: '2.0',
          timestamp: new Date().toISOString(),
        });
      }
    }

    // Public endpoint: course certificates are shareable credentials
    if (path === '/course-certificate') {
      return handleCourseCertificate(context);
    }

    // Public endpoint: certificate design images (borders, logos) drawn into a learner's certificate
    if (path === '/certificate-design-image') {
      return handleCertificateDesignImage(context);
    }

    // Token-based auth endpoint: media proxy uses signed tokens
    if (path === '/media-proxy') {
      return handleMediaProxy(context);
    }

    // All other endpoints require JWT authentication
    return withAuth(async (authContext: any) => {
      const user = getContextUser(authContext);

      // Create authenticated context with proper typing
      const authenticatedContext: AuthenticatedContext = {
        ...context,
        user: user,
        supabase: createSupabaseClient(env as any),
        supabaseAdmin: createSupabaseAdminClient(env as any),
      };

      // Check for /files/:courseId/:lessonId pattern
      const filesMatch = path.match(/^\/files\/([^\/]+)\/([^\/]+)$/);
      if (filesMatch) {
        const [, courseId, lessonId] = filesMatch;
        return handleListFiles({
          ...authenticatedContext,
          params: { courseId, lessonId },
        } as Parameters<typeof handleListFiles>[0]);
      }

      // Route to authenticated handlers
      switch (path) {
        case '/course-resource':
          return handleCourseResource(authenticatedContext);
        case '/course-slide-quizzes':
          return handleCourseSlideQuizzes(authenticatedContext);
        case '/upload':
          return handleUpload(authenticatedContext as Parameters<typeof handleUpload>[0]);

        case '/delete':
          return handleDelete(authenticatedContext as Parameters<typeof handleDelete>[0]);

        case '/presigned':
          return handlePresigned(authenticatedContext as Parameters<typeof handlePresigned>[0]);

        case '/confirm':
          return handleConfirm(authenticatedContext as Parameters<typeof handleConfirm>[0]);

        case '/get-url':
        case '/get-file-url':
          return handleGetFileUrl(authenticatedContext as Parameters<typeof handleGetFileUrl>[0]);

        case '/document-access':
          return handleDocumentAccess(authenticatedContext as Parameters<typeof handleDocumentAccess>[0]);

        case '/signed-url':
          return handleSignedUrl(authenticatedContext as Parameters<typeof handleSignedUrl>[0]);

        case '/signed-urls':
          return handleSignedUrls(authenticatedContext as Parameters<typeof handleSignedUrls>[0]);

        case '/upload-payment-receipt':
          return handleUploadPaymentReceipt(authenticatedContext as Parameters<typeof handleUploadPaymentReceipt>[0]);

        case '/payment-receipt/presigned':
          return handleGetPaymentReceiptPresigned(authenticatedContext as Parameters<typeof handleGetPaymentReceiptPresigned>[0]);

        case '/payment-receipt':
          return handleGetPaymentReceipt(authenticatedContext as Parameters<typeof handleGetPaymentReceipt>[0]);

        case '/extract-content':
          return handleExtractContent(authenticatedContext as Parameters<typeof handleExtractContent>[0]);

        case '/get-authenticated-url':
          return handleGetAuthenticatedUrl(authenticatedContext as Parameters<typeof handleGetAuthenticatedUrl>[0]);

        case '/profile-media-url':
          return handleProfileMediaUrl(authenticatedContext as Parameters<typeof handleProfileMediaUrl>[0]);

        // Video Portfolio endpoints
        case '/upload-video-portfolio':
          if (request.method === 'POST') {
            return handleVideoPortfolioUpload(request, env, authenticatedContext);
          }
          return jsonResponse({ error: 'Method not allowed' }, 405);

        case '/video-portfolio':
          if (request.method === 'GET') {
            return handleVideoPortfolioDownload(request, env, authenticatedContext);
          }
          if (request.method === 'DELETE') {
            return handleVideoPortfolioDelete(request, env, authenticatedContext);
          }
          return jsonResponse({ error: 'Method not allowed' }, 405);

        case '/video-portfolio-public-url':
          if (request.method === 'GET') {
            return handleVideoPortfolioPublicUrl(request, env, authenticatedContext);
          }
          return jsonResponse({ error: 'Method not allowed' }, 405);

        default:
          return jsonResponse(
            {
              error: 'Endpoint not found',
              path,
            },
            404
          );
      }
    })(context as any);
  } catch (error) {
    logger.error('Storage API Error', error instanceof Error ? error : new Error(String(error)));
    return jsonResponse(
      {
        error: (error as Error).message || 'Internal server error',
      },
      500
    );
  }
};
