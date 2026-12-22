/**
 * Course Certificate Handler
 * 
 * Public endpoint for shareable course certificates.
 * Supports key and URL parameters with inline/download modes, and a view mode that
 * shows the image in a small page titled with the certificate name.
 */

import type { PagesFunction } from '../../../lib/types';
import { apiError } from '../../../lib/response';;
import { corsHeaders } from '../../../lib/cors';
import { escapeHtml } from '../utils/error-pages';
import { R2Client } from '../utils/r2-client';

const VIEWABLE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_TITLE_LENGTH = 200;

/**
 * Browsers build the tab title of a bare image from its URL and size, so the
 * certificate name can only be shown by an HTML page around the image.
 */
function certificateViewPage(url: URL, fileKey: string): Response {
  const name = (url.searchParams.get('name') || '').trim();
  const title = escapeHtml(Array.from(name).slice(0, MAX_TITLE_LENGTH).join('') || 'Certificate');
  const src = escapeHtml(`${url.pathname}?key=${encodeURIComponent(fileKey)}&mode=inline`);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; }
    img { max-width: 100%; height: auto; }
  </style>
</head>
<body>
  <img src="${src}" alt="${title}">
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy':
        "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

/**
 * Get course certificate file
 */
export const handleCourseCertificate: PagesFunction = async ({ request, env }) => {
  if (request.method !== 'GET') {
    return apiError(405, 'ERROR', 'Method not allowed', request);
  }

  try {
    const url = new URL(request.url);
    let fileKey = url.searchParams.get('key');
    const mode = url.searchParams.get('mode') || 'inline';

    // Extract key from full URL if provided
    const fileUrl = url.searchParams.get('url');
    if (!fileKey && fileUrl) {
      fileKey = R2Client.extractKeyFromUrl(fileUrl);

      if (!fileKey) {
        const pathMatch = fileUrl.match(/\/certificates\/(.+)$/);
        if (pathMatch) {
          fileKey = `certificates/${pathMatch[1]}`;
        }
      }
    }

    if (!fileKey) {
      return apiError(400, 'VALIDATION_ERROR', 'File key or URL is required', request);
    }

    // Initialize R2 client
    const r2Client = new R2Client(env);

    // Get object from R2
    const response = await r2Client.getObject(fileKey);

    if (!response.ok) {
      return apiError(response.status, response.status === 404 ? 'NOT_FOUND' : 'ERROR', 'File not found or access denied', request);
    }

    const contentType = response.headers.get('Content-Type') || 'image/png';

    if (mode === 'view' && VIEWABLE_IMAGE_TYPES.includes(contentType)) {
      await response.body?.cancel();
      return certificateViewPage(url, fileKey);
    }

    const fileContent = await response.arrayBuffer();

    // Extract filename from key
    const filename = fileKey.split('/').pop() || 'certificate.png';

    // Set Content-Disposition based on mode
    const contentDisposition =
      mode === 'download'
        ? `attachment; filename="${filename}"`
        : `inline; filename="${filename}"`;

    return new Response(fileContent, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': contentType,
        'Content-Disposition': contentDisposition,
        'Content-Length': fileContent.byteLength.toString(),
      },
    });
  } catch (error) {
    console.error('[CourseCertificate] Error:', error);
    return apiError(500, 'INTERNAL_ERROR', 'Failed to get certificate', request);
  }
};
