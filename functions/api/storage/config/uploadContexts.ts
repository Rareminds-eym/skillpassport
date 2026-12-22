/**
 * Upload Context Configuration
 * 
 * Central configuration for valid upload contexts.
 * All uploads now require authentication.
 */

/**
 * All valid upload contexts
 * 
 * SECURITY NOTE: All uploads require JWT authentication.
 * All uploads are subject to:
 * - File size validation
 * - MIME type validation
 * - Extension validation
 * - Malware scanning
 * - Magic number validation
 */
export const VALID_UPLOAD_CONTEXTS: ReadonlyArray<string> = [
  'assignment',
  'course_video',
  'course_resource',
  'document',
  'certificate',
  'resume',
  'message_attachment',
  'profile_photo',
  'default',

  // Gallery Publication contexts (TSD-1)
  // Files stored under uploads/{userId}/gallery/projects/ or uploads/{userId}/gallery/certificates/
  'gallery_cover',   // Cover image for gallery card (max 5MB, JPG/PNG/WebP)
  'gallery_image',   // Additional gallery screenshots (max 5MB each, JPG/PNG/WebP)
  'gallery_video',   // Demo video for project gallery (max 100MB, MP4/WebM/MOV)
] as const;

