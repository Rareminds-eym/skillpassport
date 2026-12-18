import { apiError } from '../../../lib/response';

// Saved by the admin dashboard (sp-dash-2) when an admin uploads a certificate design: certificate-designs/<uuid>.webp
const IMAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Public: serves one certificate design image, e.g. a border or logo, to the certificate the learner's browser draws.
 * The images are not secret, and this only ever reads <uuid>.webp from the certificate-designs folder.
 */
export async function handleCertificateDesignImage({ request, env }: { request: Request; env: any }): Promise<Response> {
  if (request.method !== 'GET') return apiError(405, 'ERROR', 'Method not allowed', request);
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!IMAGE_ID.test(id)) return apiError(400, 'VALIDATION_ERROR', 'Invalid image', request);

  // A missing bucket or a storage failure is our problem, not a missing image: say so (503) and keep the
  // details in the logs, because anyone can call this endpoint.
  if (!env.R2_BUCKET) {
    console.error('[storage] certificate-design-image: R2_BUCKET binding is missing');
    return apiError(503, 'UNAVAILABLE', 'Image storage is unavailable', request);
  }
  let object;
  try {
    object = await env.R2_BUCKET.get(`certificate-designs/${id}.webp`);
  } catch (error) {
    console.error('[storage] certificate-design-image: R2 read failed', error instanceof Error ? error.message : String(error));
    return apiError(503, 'UNAVAILABLE', 'Image storage is unavailable', request);
  }
  if (!object || object.httpMetadata?.contentType !== 'image/webp') {
    return apiError(404, 'NOT_FOUND', 'Image not found', request);
  }
  return new Response(object.body, { headers: {
    'Content-Type': 'image/webp',
    // A saved image never changes (each upload gets a new id), so browsers can keep it.
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  } });
}
