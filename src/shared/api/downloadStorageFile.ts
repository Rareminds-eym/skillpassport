import { ssoClient } from './ssoClient';
import { getApiUrl } from './apiUtils';

/** Download private storage with the session token; browser navigation cannot add it. */
export async function downloadStorageFile(source: string, filename: string): Promise<void> {
  const parsed = new URL(source, window.location.origin);
  const params = new URLSearchParams({ mode: 'download' });
  if (parsed.pathname.endsWith('/document-access') && parsed.searchParams.get('key')) {
    params.set('key', parsed.searchParams.get('key')!);
  } else {
    params.set('url', parsed.pathname.endsWith('/document-access') ? parsed.searchParams.get('url') || source : source);
  }
  const response = await ssoClient.fetch(`${getApiUrl('storage')}/document-access?${params}`);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error?.message || (typeof body?.error === 'string' ? body.error : null)
      || `Download failed (${response.status}).`);
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl; link.download = filename; document.body.appendChild(link);
  link.click(); link.remove();
  // Allow the browser to start the download before releasing its blob URL.
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
}
