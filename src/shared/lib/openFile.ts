/**
 * Secure file opener utility.
 *
 * Fetches an authenticated R2 file through the document-access proxy and
 * forces a browser download instead of opening the blob URL inline.
 *
 * Opening a same-origin blob: URL inline is a stored-XSS vector — if the
 * blob is learner-supplied HTML or SVG, the browser would execute its scripts
 * at the application's origin.  Forcing a download avoids that entirely.
 *
 * External URLs (Google Drive, etc.) are opened directly in a new tab because
 * we don't control their content anyway and they run in their own origin.
 */

import { getDocumentUrl } from '@/shared/api';
import { ssoClient } from '@/shared/api/ssoClient';

function isExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol.startsWith('http') &&
      !parsed.hostname.includes('localhost') &&
      !parsed.hostname.includes('r2.dev') &&
      !parsed.hostname.includes('storage-sp.rareminds.in') &&
      !parsed.hostname.includes('rareminds.in') &&
      parsed.hostname !== window.location.hostname
    );
  } catch {
    return false;
  }
}

/**
 * Open or download a file securely.
 *
 * @param fileUrl  - The stored R2 URL or key.
 * @param fileName - Suggested filename for the download prompt.
 * @param onError  - Optional callback called with a user-friendly message on failure.
 */
export async function openFile(
  fileUrl: string,
  fileName = 'file',
  onError?: (message: string) => void,
): Promise<void> {
  if (!fileUrl) return;

  try {
    // External URLs — open directly; they run in their own origin.
    if (isExternalUrl(fileUrl)) {
      window.open(fileUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    // Already-proxied URLs — use directly to avoid double-encoding
    let proxyUrl: string;
    if (fileUrl.includes('/document-access')) {
      proxyUrl = fileUrl;
    } else {
      proxyUrl = getDocumentUrl(fileUrl, 'inline');
    }

    // Internal R2 — fetch through authenticated proxy.
    const response = await ssoClient.fetch(proxyUrl);

    if (!response.ok) {
      const message = `Failed to load file (${response.status})`;
      onError?.(message);
      return;
    }

    const blob = await response.blob();

    // Force download — avoids opening learner-supplied HTML/SVG at the app origin.
    const blobUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = fileName;
    anchor.rel = 'noopener noreferrer';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);

    // Revoke after a tick — the browser has already queued the download.
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  } catch (err) {
    const message = 'Failed to open file. Please try again.';
    onError?.(message);
    console.error('[openFile]', err);
  }
}
