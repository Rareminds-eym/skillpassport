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
 *
 * Security: Hostname checks use exact matching or proper suffix validation to
 * prevent subdomain spoofing (e.g., rareminds.in.evil.com). Auth tokens are
 * never sent to untrusted hosts. Already-proxied URLs are reused only if
 * their origin matches the configured storage API endpoint and path is correct.
 */

import { getDocumentUrl, getApiUrl } from '@/shared/api';
import { ssoClient } from '@/shared/api/ssoClient';

/**
 * Check if a hostname is an internal/trusted domain.
 * Uses exact matching and proper suffix validation to prevent subdomain spoofing.
 */
function isTrustedHost(hostname: string): boolean {
  // Exact match: app origin (localhost:*, *.rareminds.in, etc.)
  if (hostname === window.location.hostname) return true;

  // Exact match for primary domains
  if (hostname === 'rareminds.in') return true;
  if (hostname === 'storage-sp.rareminds.in') return true;

  // Proper suffix matching for subdomains: only *.rareminds.in, not rareminds.in.evil.com
  if (hostname.endsWith('.rareminds.in')) {
    const prefix = hostname.slice(0, -(('.rareminds.in').length));
    // Ensure prefix is not empty and doesn't contain dots (single-level subdomain)
    return prefix.length > 0 && !prefix.includes('.');
  }

  // R2 storage: allow only *.r2.dev (e.g., pub-123.r2.dev) but not r2.dev alone or r2.dev.evil.com
  if (hostname.endsWith('.r2.dev')) {
    const prefix = hostname.slice(0, -(('.r2.dev').length));
    // Ensure prefix is not empty (pub-123) and doesn't contain dots (not nested subdomains)
    return prefix.length > 0 && !prefix.includes('.');
  }

  return false;
}

/**
 * Check if a URL is external and should be opened directly without authentication.
 * Returns true if URL should be opened in a new tab without ssoClient.fetch.
 */
function isExternalUrl(url: string): boolean {
  try {
    // Relative URLs (start with /) are always internal — same-origin by definition
    if (url.startsWith('/')) return false;

    const parsed = new URL(url);

    // Reject non-HTTP protocols explicitly (javascript:, data:, file:, etc.)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return true; // Treat as "external" to skip proxy — will fail safely
    }

    // If it's a same-origin URL (relative or absolute), it's internal
    if (parsed.hostname === window.location.hostname) return false;

    // If it's a trusted internal host, it's internal
    if (isTrustedHost(parsed.hostname)) return false;

    // Everything else is external
    return true;
  } catch {
    // Invalid URL — treat as external for safety
    return true;
  }
}

/**
 * Check if a URL is a valid already-proxied document-access endpoint.
 * Only reuses the URL if its origin matches the configured storage API origin
 * and the path is exactly /api/storage/document-access or /api/storage/signed-url.
 * 
 * Uses exact path matching (not startsWith) to prevent prefix attacks like
 * /api/storage/document-access-evil or /api/storage/document-access-admin.
 */
function isValidProxiedUrl(url: string): boolean {
  try {
    // For relative URLs starting with /, verify the path is exactly correct
    if (url.startsWith('/')) {
      // Extract path (before query string)
      const path = url.split('?')[0];
      // Must be exactly /api/storage/document-access or /api/storage/signed-url
      return path === '/api/storage/document-access' || path === '/api/storage/signed-url';
    }

    // For absolute URLs, parse and validate
    const parsed = new URL(url);
    const storageApiUrl = getApiUrl('storage');
    
    // Build the expected storage API origin
    let storageOrigin: string;
    try {
      storageOrigin = new URL(storageApiUrl, window.location.origin).origin;
    } catch {
      return false; // Invalid storage API URL — reject
    }

    // Origin must match exactly
    if (parsed.origin !== storageOrigin) return false;

    // Path must be exactly one of the allowed endpoints (no prefix attacks)
    return parsed.pathname === '/api/storage/document-access' || 
           parsed.pathname === '/api/storage/signed-url';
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
    // External URLs — open directly without authentication; they run in their own origin.
    if (isExternalUrl(fileUrl)) {
      window.open(fileUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    // Already-proxied URLs — reuse only if origin is the configured storage API.
    // This prevents reusing attacker-controlled URLs that happen to contain /document-access.
    let proxyUrl: string;
    if (isValidProxiedUrl(fileUrl)) {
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

    // Revoke after 5 seconds — allows time for the browser to complete download/process the blob.
    // 100ms was too aggressive and could revoke before browser finished reading the blob.
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
  } catch (err) {
    const message = 'Failed to open file. Please try again.';
    onError?.(message);
    console.error('[openFile]', err);
  }
}
