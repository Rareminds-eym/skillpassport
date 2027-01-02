// @public-endpoint: Streams only files linked to approved, consented gallery publications.
/**
 * Public Gallery Asset Proxy
 *
 * GET /api/public-gallery/asset?key={fileKey}
 * GET /api/public-gallery/asset?url={encodedR2Url}
 *
 * Streams cover images, screenshots, and demo videos from R2_BUCKET ONLY after
 * verifying in Supabase that the file belongs to an approved, consented
 * gallery_publications row (gallery_status = 'approved' AND enable_gallery = true).
 * Returns Cache-Control: no-store so withdrawn learner consent takes effect immediately.
 */

import { apiError } from '../../lib/response';
import { createSupabaseAdminClient } from '../../lib/supabase';
import type { PagesFunction } from '../../lib/types';
import { R2Client } from '../storage/utils/r2-client';

const GALLERY_KEY_RE =
  /^uploads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/gallery\/(?:projects|certificates)\/[A-Za-z0-9._-]+$/i;
const PROFILE_AVATAR_KEY_RE =
  /^uploads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/i;

function extractValidatedGalleryKey(rawValue: string): string | null {
  if (!rawValue || typeof rawValue !== 'string') return null;
  const extracted = R2Client.extractKeyFromUrl(rawValue);
  if (!extracted) return null;
  const normalized = extracted.replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\\')) return null;
  return GALLERY_KEY_RE.test(normalized) || PROFILE_AVATAR_KEY_RE.test(normalized)
    ? normalized
    : null;
}

function parseRangeHeader(
  header: string | null,
  size: number,
): { offset: number; length: number; start: number; end: number } | null {
  if (!header || !header.startsWith('bytes=') || size <= 0) return null;
  const spec = header.slice('bytes='.length).trim().split(',')[0].trim();
  const match = spec.match(/^(\d*)-(\d*)$/);
  if (!match) return null;

  const [, startStr, endStr] = match;
  if (startStr === '' && endStr === '') return null;

  let start: number;
  let end: number;

  if (startStr === '') {
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startStr);
    if (!Number.isSafeInteger(start) || start < 0 || start >= size) return null;
    end = endStr === '' ? size - 1 : Math.min(size - 1, Number(endStr));
    if (!Number.isSafeInteger(end) || end < start) return null;
  }

  return { offset: start, length: end - start + 1, start, end };
}

function rowContainsApprovedKey(row: any, key: string): boolean {
  if (row.content_type === 'project' && row.projects?.enabled === false) return false;
  if (row.content_type === 'certificate' && row.certificates?.enabled === false) return false;

  const candidates: Array<string | null | undefined> = [
    row.gallery_cover_image,
    row.gallery_video_url,
    ...(Array.isArray(row.gallery_images) ? row.gallery_images : []),
    row.content_type === 'certificate' ? row.certificates?.document_url : null,
  ];

  return candidates.some((candidate) => {
    if (!candidate || typeof candidate !== 'string') return false;
    return extractValidatedGalleryKey(candidate) === key;
  });
}

async function isApprovedGalleryAsset(env: any, key: string): Promise<{ approved: boolean; error?: string }> {
  const supabaseAdmin = createSupabaseAdminClient(env);
  const keyUserId = key.split('/')[1] || '';

  const { data, error } = await supabaseAdmin
    .from('gallery_publications')
    .select(
      `
      id,
      content_type,
      gallery_cover_image,
      gallery_images,
      gallery_video_url,
      projects ( enabled ),
      certificates ( enabled, document_url )
    `,
    )
    .eq('user_id', keyUserId)
    .eq('gallery_status', 'approved')
    .eq('enable_gallery', true);

  if (error) {
    console.error('[PublicGalleryAsset] Consent verification failed:', error?.message);
    return { approved: false, error: error?.message || 'Database error' };
  }

  if (!data) {
    console.error('[PublicGalleryAsset] Consent verification returned null data');
    return { approved: false, error: 'Database returned null' };
  }

  if (GALLERY_KEY_RE.test(key)) {
    return { approved: data.some((row) => rowContainsApprovedKey(row, key)) };
  }

  // Also allow streaming the learner's own profilePicture ONLY if they have at least one
  // active approved & consented gallery publication matching their user_id.
  const hasApprovedGallery = data.some((row: any) => {
    if (row.content_type === 'project' && row.projects?.enabled === false) return false;
    if (row.content_type === 'certificate' && row.certificates?.enabled === false) return false;
    return true;
  });
  if (!hasApprovedGallery) return { approved: false };

  const { data: learner, error: learnerError } = await supabaseAdmin
    .from('learners')
    .select('profilePicture')
    .eq('user_id', keyUserId)
    .maybeSingle();

  if (learnerError) {
    console.error('[PublicGalleryAsset] Learner lookup failed:', learnerError?.message);
    return { approved: false, error: learnerError?.message || 'Learner lookup error' };
  }

  if (!learner?.profilePicture) return { approved: false };
  return { approved: extractValidatedGalleryKey(learner.profilePicture) === key };
}

export const onRequestGet: PagesFunction = async ({ request, env }) => {
  try {
    const url = new URL(request.url);
    const rawParam = url.searchParams.get('key') || url.searchParams.get('url') || '';
    const key = extractValidatedGalleryKey(rawParam);

    if (!key) {
      return apiError(400, 'VALIDATION_ERROR', 'Valid gallery asset key or URL is required', request);
    }

    if (!env.R2_BUCKET) {
      return apiError(503, 'INTERNAL_ERROR', 'Storage binding is not configured', request);
    }

    const result = await isApprovedGalleryAsset(env, key);
    
    // If there was a database error, return 503 so clients retry
    if (result.error) {
      return apiError(503, 'INTERNAL_ERROR', 'Gallery consent verification failed. Please try again.', request);
    }
    
    // If asset is not approved, return 404 (genuine not found)
    if (!result.approved) {
      return apiError(404, 'NOT_FOUND', 'Gallery asset not found', request);
    }

    // Get the full file metadata and body in a single atomic call. This avoids a race condition
    // where the file could be deleted or replaced between head() and get() calls.
    const obj = await env.R2_BUCKET.get(key);
    if (!obj || !obj.body) {
      return apiError(404, 'NOT_FOUND', 'Gallery asset file not found', request);
    }

    const size = obj.size;
    const rangeHeader = request.headers.get('Range');
    const parsedRange = parseRangeHeader(rangeHeader, size);

    if (rangeHeader && !parsedRange) {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${size}`,
          'Cache-Control': 'no-store',
        },
      });
    }

    // If a range was requested, we need to re-fetch with the range parameter
    let responseObj = obj;
    if (parsedRange) {
      responseObj = await env.R2_BUCKET.get(key, {
        range: { offset: parsedRange.offset, length: parsedRange.length },
      }) as typeof obj;
      if (!responseObj || !responseObj.body) {
        return apiError(404, 'NOT_FOUND', 'Gallery asset file not found', request);
      }
    }

    const rawName = (key.split('/').pop() || 'gallery-asset').replace(/["\r\n]/g, '');
    const storedContentType = responseObj.httpMetadata?.contentType || 'application/octet-stream';
    
    // Only allow safe content types for inline display. Everything else is served as attachment.
    const ALLOWED_INLINE_TYPES = new Set([
      'image/jpeg',
      'image/png',
      'image/gif',
      'image/webp',
      'image/svg+xml',
      'video/mp4',
      'video/webm',
      'video/ogg',
      'audio/mpeg',
      'audio/wav',
      'audio/ogg',
    ]);
    
    const isInlineSafe = ALLOWED_INLINE_TYPES.has(storedContentType.toLowerCase());
    const contentType = isInlineSafe ? storedContentType : 'application/octet-stream';
    const isSvg = key.toLowerCase().endsWith('.svg') || contentType === 'image/svg+xml';

    const headers = new Headers({
      'Content-Type': isSvg ? 'image/svg+xml' : contentType,
      'Content-Disposition': `${isInlineSafe && !isSvg ? 'inline' : 'attachment'}; filename="${rawName}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      ETag: responseObj.httpEtag,
    });

    if (parsedRange) {
      headers.set('Content-Length', String(parsedRange.length));
      headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${size}`);
      return new Response(responseObj.body as unknown as BodyInit, { status: 206, headers });
    }

    headers.set('Content-Length', String(size));
    return new Response(responseObj.body as unknown as BodyInit, { status: 200, headers });
  } catch (err: any) {
    console.error('[PublicGalleryAsset] Error:', err?.message || err);
    return apiError(500, 'INTERNAL_ERROR', 'Failed to serve gallery asset', request);
  }
};
