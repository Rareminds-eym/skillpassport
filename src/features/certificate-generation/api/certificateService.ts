/**
 * Certificate Generation Service
 * Generates course completion certificates using Cloudflare R2 storage
 */

import { apiPost } from '@/shared/api/apiClient';
import { getApiUrl } from '@/shared/api/apiUtils';
import { getLogger } from '@/shared/config/logging';
import { ssoClient } from '@/shared/api/ssoClient';
import { renderCourseCertificate } from './certificateTemplateService';
import html2canvas from 'html2canvas';

const logger = getLogger('certificate-service');

const STORAGE_API_URL = getApiUrl('storage');

// SSO initialization lock to prevent race conditions
let ssoInitializationPromise: Promise<{ authenticated: boolean }> | null = null;

// Type definitions for API responses
interface UploadErrorResponse {
  error?: string;
  [key: string]: unknown;
}

interface UploadSuccessResponse {
  key: string;
  url?: string;
  [key: string]: unknown;
}

const generateCredentialId = () => {
  // Use crypto.randomUUID() for collision-resistant credential IDs
  // Falls back to timestamp-based approach if crypto is unavailable
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `CERT-${crypto.randomUUID()}`;
  }
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `CERT-${timestamp}-${random}`;
};

/**
 * Generates certificate image using html2canvas from the design stored in the database
 * 
 * FIX 6: Course name consistency decision:
 * - This function receives the raw courseName parameter
 * - For webinars, the DB title field stores certificateTitle which appends " - Webinar Participation"
 * - The certificate image itself displays the raw course name (visual design choice)
 * - This is intentional: the image shows "Advanced JavaScript", DB stores "Advanced JavaScript - Webinar Participation"
 */
const generateCertificateImage = async (
  courseId: string,
  learnerName: string,
  courseName: string,
  completionDate: string,
  credentialId: string,
  learnerIdText: string | null,
  courseType: 'course' | 'webinar' = 'course',
  collegeName?: string // college/institution name, used by designs that print it
): Promise<{ dataUrl: string; templateId: string }> => {
  // Throws a message for the learner when no design is set up for this course and learner
  const { templateId, html: certificateHTML, width: certificateWidth, height: certificateHeight } =
    await renderCourseCertificate(courseId, {
      learnerName,
      learnerId: learnerIdText || 'N/A',
      courseName,
      completionDate, // Event date (webinar date or course completion)
      issueDate: new Date().toISOString(), // Certificate generation date (always today)
      credentialId,
      courseType,
      collegeName,
    }, window.location.origin); // Use current origin as base URL for assets

  // Create a temporary container to render the HTML
  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.left = '0';
  container.style.top = '0';
  container.style.width = `${certificateWidth}px`;
  container.style.height = `${certificateHeight}px`;
  container.style.overflow = 'visible';
  container.style.zIndex = '-9999'; // Behind everything
  container.style.pointerEvents = 'none'; // Prevent interaction
  container.style.opacity = '0'; // Make it invisible
  container.style.transform = 'scale(0.01)'; // Scale down to minimize any visual artifacts
  container.style.transformOrigin = 'top left';
  container.innerHTML = certificateHTML;
  
  let mounted = false;
  try {
    document.body.appendChild(container);
    mounted = true;
    // Find the certificate background element
    const certificateElement = container.querySelector('.background') as HTMLElement;
    
    if (!certificateElement) {
      throw new Error('Certificate background element not found in template');
    }

    // Ensure the element has proper dimensions set
    certificateElement.style.width = `${certificateWidth}px`;
    certificateElement.style.height = `${certificateHeight}px`;
    certificateElement.style.minWidth = `${certificateWidth}px`;
    certificateElement.style.minHeight = `${certificateHeight}px`;
    certificateElement.style.position = 'relative';

    // Wait for all images to load
    const images = Array.from(certificateElement.querySelectorAll('img'));
    logger.info(`Found ${images.length} images to load for certificate`);
    
    // Convert relative URLs to absolute URLs to help with CORS
    images.forEach((img, index) => {
      if (img.src && !img.src.startsWith('data:')) {
        const absoluteUrl = new URL(img.src, window.location.origin).href;
        logger.info(`Image ${index + 1} URL: ${absoluteUrl}`);
        img.src = absoluteUrl;
        // For external/cross-origin SVGs, add crossorigin attribute
        const isSameOrigin = new URL(absoluteUrl).origin === window.location.origin;
        if (!isSameOrigin && absoluteUrl.endsWith('.svg')) {
          img.crossOrigin = 'anonymous';
        }
      }
    });
    
    await Promise.all(
      images.map((img, index) => {
        if (img.complete && img.naturalHeight !== 0) {
          logger.info(`Image ${index + 1} already loaded: ${img.src.substring(0, 100)}`);
          return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
          img.onload = () => {
            logger.info(`Image ${index + 1} loaded successfully: ${img.src.substring(0, 100)}`);
            resolve();
          };
          img.onerror = (error) => {
            logger.error(`Failed to load image ${index + 1}: ${img.src}`, error instanceof Error ? error : new Error('Image load error'));
            resolve(); // Continue even if some images fail
          };
          // Set a timeout for image loading
          setTimeout(() => {
            logger.warn(`Image ${index + 1} timed out after 10s: ${img.src.substring(0, 100)}`);
            resolve();
          }, 10000);
        });
      })
    );

    // Wait for fonts to load
    if (document.fonts) {
      try {
        await document.fonts.ready;
      } catch (fontError) {
        logger.warn('Font loading timeout, continuing with available fonts');
      }
    }

    // Give a small delay to ensure everything is rendered
    await new Promise(resolve => setTimeout(resolve, 1000));

    // Temporarily restore scale and opacity for rendering
    container.style.transform = 'scale(1)';
    container.style.opacity = '1';

    // FIX 4: Force reflow before html2canvas to ensure browser completes layout
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    // Use html2canvas to convert the HTML to canvas with explicit dimensions
    // Wrap in Promise.race to enforce a 15-second timeout
    let timeoutId: ReturnType<typeof setTimeout>;
    const html2canvasPromise = html2canvas(certificateElement, {
      width: certificateWidth,
      height: certificateHeight,
      windowWidth: certificateWidth,
      windowHeight: certificateHeight,
      scale: 1,
      useCORS: true,
      allowTaint: true, // Allow tainted canvas for same-origin images
      backgroundColor: '#ffffff',
      logging: true, // Enable logging to debug image loading issues
      imageTimeout: 15000, // Increase timeout for slow-loading SVGs
      removeContainer: false,
      foreignObjectRendering: false, // Disable foreign object rendering for better compatibility
      x: 0,
      y: 0,
    });
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('Certificate rendering timed out after 15 seconds')), 15000);
    });
    // FIX 5: Clear timeout in finally to prevent resource leak
    const canvas = await Promise.race([html2canvasPromise, timeoutPromise])
      .finally(() => clearTimeout(timeoutId));

    // Verify canvas dimensions
    if (canvas.width !== certificateWidth || canvas.height !== certificateHeight) {
      logger.warn(`Canvas dimensions mismatch. Expected: ${certificateWidth}x${certificateHeight}, Got: ${canvas.width}x${canvas.height}`);
    }

    // When the browser runs out of memory it returns an empty canvas without an error. A drawn certificate
    // always has a solid background, so a see-through corner means nothing was drawn: never save that.
    // Checked before the PNG is made, so a failed drawing does not also pay for the large encode.
    if (canvas.getContext('2d')?.getImageData(0, 0, 1, 1).data[3] !== 255) {
      throw new Error('Your certificate could not be created. Please close other tabs or apps and try again.');
    }

    // Convert canvas to data URL with high quality
    const dataUrl = canvas.toDataURL('image/png', 1.0);

    return { dataUrl, templateId };
  } catch (error) {
    logger.error('Failed to generate certificate image', error instanceof Error ? error : new Error(String(error)));
    throw error;
  } finally {
    // Clean up the temporary container only if it was successfully mounted
    if (mounted) {
      try {
        document.body.removeChild(container);
      } catch (removeError) {
        // Container may have already been removed or DOM state changed
        logger.warn('Failed to remove certificate container');
      }
    }
  }
};

const dataURLtoBlob = (dataURL: string): Blob => {
  const parts = dataURL.split(',');
  if (parts.length !== 2) {
    throw new Error('Invalid data URL format: missing comma separator');
  }
  const [header, data] = parts;
  const mimeMatch = header.match(/:(.*?);/);
  if (!mimeMatch) {
    throw new Error('Invalid data URL format: missing MIME type');
  }
  const mime = mimeMatch[1];
  
  try {
    const binary = atob(data);
    const array = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      array[i] = binary.charCodeAt(i);
    }
    return new Blob([array], { type: mime });
  } catch (decodeError) {
    throw new Error('Invalid data URL format: base64 decode failed');
  }
};

/**
 * Upload certificate blob to R2 storage
 * Handles authentication by leveraging ssoClient.fetch() which automatically:
 * - Includes JWT token in Authorization header
 * - Refreshes token on 401 and retries once
 */
const uploadToR2 = async (
  blob: Blob,
  learnerId: string,
  courseId: string,
  credentialId: string
): Promise<string> => {
  const filename = `certificates/${learnerId}/${courseId}/${credentialId}.png`;
  
  logger.info('Starting R2 upload', { filename, blobSize: blob.size });
  
  // Ensure ssoClient has been initialized (initSession was called)
  // This prevents issues when user tries to upload immediately after page load
  // Use a lock to prevent race conditions from concurrent uploads
  if (!ssoClient.isInitialized()) {
    logger.warn('SSO client not initialized, initializing now');
    
    // If another upload is already initializing, wait for it
    if (ssoInitializationPromise) {
      logger.info('SSO initialization already in progress, waiting for completion');
      try {
        const result = await ssoInitializationPromise;
        if (!result.authenticated) {
          throw new Error('Authentication required. Please log in and try again.');
        }
      } catch (initError) {
        const errorMessage = `SSO initialization failed: ${initError instanceof Error ? initError.message : 'Unknown error'}`;
        logger.error('Waiting for SSO initialization failed', new Error(errorMessage));
        throw new Error(errorMessage);
      }
      // FIX 1: Waiting branch should NOT clear the promise - only the creating branch should
    } else {
      // This is the first concurrent call, create the initialization promise
      ssoInitializationPromise = ssoClient.initSession();
      
      try {
        const { authenticated } = await ssoInitializationPromise;
        if (!authenticated) {
          throw new Error('Authentication required. Please log in and try again.');
        }
      } catch (initError) {
        const errorMessage = `SSO initialization failed: ${initError instanceof Error ? initError.message : 'Unknown error'}`;
        logger.error('SSO initialization failed', new Error(errorMessage));
        throw new Error(errorMessage);
      } finally {
        // FIX 1: Only the branch that creates the promise should clear it
        ssoInitializationPromise = null;
      }
    }
  }
  
  const formData = new FormData();
  formData.append('file', blob, `${credentialId}.png`);
  formData.append('filename', filename);
  formData.append('context', 'certificate');

  // ssoClient.fetch() handles:
  // 1. Adding Authorization header with JWT token
  // 2. Auto-retry on 401 with token refresh
  // 3. Session expiry handling
  const response = await ssoClient.fetch(`${STORAGE_API_URL}/upload`, {
    method: 'POST',
    body: formData,
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({})) as UploadErrorResponse;
    const errorMessage = `Upload failed (${response.status}): ${errorData.error || response.statusText}`;
    logger.error('Upload failed', new Error(errorMessage), { status: response.status, errorData });
    throw new Error(errorMessage);
  }

  const responseData: UploadSuccessResponse = await response.json();
  
  // Runtime guard for type safety
  if (!responseData.key) {
    throw new Error('Upload response missing key');
  }
  
  logger.info('Upload successful', { key: responseData.key });

  const proxyUrl = `${STORAGE_API_URL}/course-certificate?key=${encodeURIComponent(responseData.key)}`;
  
  return proxyUrl;
};

export interface CertificateResult {
  success: boolean;
  certificateUrl?: string;
  credentialId?: string;
  warning?: string;
  error?: string;
}

export const generateCourseCertificate = async (
  learnerId: string,
  learnerName: string,
  courseId: string,
  courseName: string,
  educatorName: string,
  learnerIdText: string | null = null,
  courseType: 'course' | 'webinar' = 'course',
  issuedOnDate: string | null = null,
  collegeName?: string // college/institution name, used by designs that print it
): Promise<CertificateResult> => {
  try {
    if (!learnerId?.trim() || !courseId?.trim()) {
      logger.error('Missing certificate generation identifiers', new Error('Missing learnerId or courseId'), {
        hasLearnerId: Boolean(learnerId),
        hasCourseId: Boolean(courseId),
      });
      return {
        success: false,
        error: 'Learner or course information is missing. Please refresh and try again.',
      };
    }

    const credentialId = generateCredentialId();
    
    // Determine certificate text based on course type
    const isWebinar = courseType === 'webinar';
    
    // Normalize completion date to ISO string format for consistent template handling
    // For webinars, use the issued_on date from course table; for courses, use current date
    let completionDate: string;
    if (isWebinar && issuedOnDate) {
      // Ensure issuedOnDate is in ISO format (may be date-only or full ISO string)
      if (issuedOnDate.includes('T')) {
        completionDate = issuedOnDate;
      } else {
        const parsedDate = new Date(issuedOnDate);
        if (isNaN(parsedDate.getTime())) {
          logger.warn(`Invalid issuedOnDate: ${issuedOnDate}, falling back to current date`);
          completionDate = new Date().toISOString();
        } else {
          completionDate = parsedDate.toISOString();
        }
      }
    } else {
      completionDate = new Date().toISOString();
    }
    
    const certificateTitle = isWebinar 
      ? `${courseName} - Webinar Participation` 
      : `${courseName} - Course Completion`;
    const certificateLevel = isWebinar ? 'Webinar Participation' : 'Course Completion';
    const certificateDescription = isWebinar 
      ? `Certificate of Participation for "${courseName}"` 
      : `Certificate of Completion for "${courseName}"`;

    const { dataUrl: certificateDataUrl, templateId } = await generateCertificateImage(
      courseId,
      learnerName, 
      courseName, 
      completionDate, 
      credentialId, 
      learnerIdText, 
      courseType,
      collegeName
    );
    // FIX 3: Declare certificateUrl without misleading fallback assignment
    // The only path that continues past R2 upload is success (failures return early)
    let certificateUrl: string;

    // Upload to R2 - this is critical, we need the R2 URL for database storage
    let blob: Blob;
    try {
      blob = dataURLtoBlob(certificateDataUrl);
    } catch (blobError) {
      logger.error('Failed to convert data URL to blob', blobError instanceof Error ? blobError : new Error('Unknown error'));
      return {
        success: false,
        error: 'Invalid certificate image format. Please try again.',
        credentialId
      };
    }

    try {
      certificateUrl = await uploadToR2(blob, learnerId, courseId, credentialId);
      logger.info('Certificate uploaded to R2 successfully', { certificateUrl });
    } catch (err) {
      logger.error('Failed to upload certificate to R2 storage', err instanceof Error ? err : new Error('Unknown error'));
      // If R2 upload fails, return error - data URL is too large for database
      return { 
        success: false, 
        error: 'Failed to upload certificate to storage. Please try again.',
        credentialId
      };
    }

    // Save to database and update enrollment
    const response = await apiPost<{ success: boolean; error?: string; data?: { certificate_url?: string } }>('/course/actions', {
      action: 'save-certificate',
      learnerId,
      courseId,
      certificateData: {
        learner_id: learnerId,
        title: certificateTitle,
        issuer: educatorName || 'Skill Ecosystem Platform',
        level: certificateLevel,
        credential_id: credentialId,
        link: certificateUrl,
        document_url: certificateUrl,
        issued_on: completionDate.split('T')[0],
        description: certificateDescription,
        status: 'active',
        approval_status: 'approved',
        enabled: true,
        template_id: templateId
      }
    });

    if (!response.success) {
      logger.error('Failed to save certificate to database via API', new Error(response.error || 'API error'));
      throw new Error(`Database save failed: ${response.error || 'API error'}`);
    }

    let warning: string | undefined;
    // Since API handles both, if it succeeded, it succeeded.
    logger.info('Certificate saved to database and enrollment updated successfully', { credentialId, courseType, isWebinar });

    // Embedding regeneration handled by database trigger on certificates table

    // A course gets one certificate: if one was already saved, the server returns that one.
    return { success: true, certificateUrl: response.data?.certificate_url || certificateUrl, credentialId, warning };
  } catch (error) {
    logger.error('Failed to generate course certificate', error instanceof Error ? error : new Error('Unknown error'));
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error occurred' };
  }
};

// Re-export utility functions from shared layer for feature-level API consistency
// These are pure utility functions without business logic specific to certificate generation
export { downloadCertificate, getCertificateProxyUrl } from '@/shared/lib/certificateUtils';
