/**
 * Upload Handler
 * 
 * Handles secure file uploads to R2 storage with multi-layer validation.
 * 
 * ## Endpoint
 * POST /api/storage/upload
 * 
 * ## Authentication
 * Requires valid JWT token in Authorization header: `Bearer {token}`
 * 
 * ## Request Format
 * Content-Type: multipart/form-data
 * - file: File (required) - The file to upload
 * - filename: string (required) - Original filename with extension
 * - context: string (optional) - Upload context (assignment, course_video, document, resume, etc.)
 *   Defaults to 'default' if not provided
 * 
 * ## Validation Layers
 * 
 * The handler performs six layers of validation in order:
 * 
 * 1. **File Size Validation**: Checks file size against context-specific limits (5MB-100MB)
 * 2. **MIME Type Whitelist**: Verifies declared type is in ALLOWED_FILE_TYPES
 * 3. **Extension Validation**: Ensures file extension matches declared MIME type
 * 4. **Dangerous File Detection**: Blocks executables (EXE, ELF, Mach-O, Java Class)
 * 5. **Magic Number Validation**: Verifies file signature matches declared type
 * 6. **SVG Content Scanning**: Scans SVG files for XSS threats (script tags, event handlers, etc.)
 * 
 * If any validation fails, the upload is rejected immediately without proceeding to subsequent layers.
 * 
 * ## Supported File Types
 * 
 * ### Documents
 * - PDF: application/pdf (.pdf)
 * - Word: application/msword (.doc), application/vnd.openxmlformats-officedocument.wordprocessingml.document (.docx)
 * - Excel: application/vnd.ms-excel (.xls), application/vnd.openxmlformats-officedocument.spreadsheetml.sheet (.xlsx)
 * - PowerPoint: application/vnd.ms-powerpoint (.ppt), application/vnd.openxmlformats-officedocument.presentationml.presentation (.pptx)
 * - Text: text/plain (.txt), text/csv (.csv)
 * 
 * ### Images
 * - JPEG: image/jpeg, image/jpg (.jpg, .jpeg)
 * - PNG: image/png (.png)
 * - GIF: image/gif (.gif)
 * - WebP: image/webp (.webp)
 * - SVG: image/svg+xml (.svg) - with XSS protection
 * 
 * ### Videos
 * - MP4: video/mp4 (.mp4)
 * - WebM: video/webm (.webm)
 * - OGG: video/ogg (.ogv, .ogg)
 * 
 * ### Audio
 * - MP3: audio/mpeg (.mp3)
 * - WAV: audio/wav (.wav)
 * - OGG: audio/ogg (.oga, .ogg)
 * 
 * ### Archives
 * - ZIP: application/zip (.zip)
 * - RAR: application/x-rar-compressed (.rar)
 * 
 * ### Other
 * - JSON: application/json (.json)
 * - XML: application/xml (.xml)
 * 
 * ## Success Response (200 OK)
 * ```json
 * {
 *   "success": true,
 *   "url": "https://storage.example.com/uploads/user-id/timestamp-uuid.ext",
 *   "filename": "original-filename.ext",
 *   "key": "uploads/user-id/timestamp-uuid.ext",
 *   "size": 12345,
 *   "type": "image/png"
 * }
 * ```
 * 
 * ## Error Responses
 * 
 * ### 400 Bad Request - Validation Errors
 * ```json
 * {
 *   "error": "File size exceeds maximum allowed size of 10 MB for Assignment files",
 *   "maxSize": "10 MB",
 *   "context": "assignment"
 * }
 * ```
 * 
 * ```json
 * {
 *   "error": "File extension '.exe' does not match declared type 'image/png'. Expected one of: .png"
 * }
 * ```
 * 
 * ```json
 * {
 *   "error": "File claims to be image/png but signature does not match. Possible MIME type spoofing."
 * }
 * ```
 * 
 * ```json
 * {
 *   "error": "SVG contains 2 security threat(s)",
 *   "threats": ["Contains <script> tag", "Contains event handler attributes"]
 * }
 * ```
 * 
 * ### 401 Unauthorized - Authentication Required
 * ```json
 * {
 *   "error": "Authentication required",
 *   "message": "Please provide a valid JWT token in the Authorization header"
 * }
 * ```
 * 
 * ### 403 Forbidden - Dangerous File Detected
 * ```json
 * {
 *   "error": "File upload rejected",
 *   "reason": "File is a Windows Executable (EXE). Executable files are not allowed."
 * }
 * ```
 * 
 * ### 413 Payload Too Large - File Size Exceeded
 * ```json
 * {
 *   "error": "File size exceeds maximum allowed size of 100 MB for Course videos",
 *   "maxSize": "100 MB",
 *   "context": "course_video"
 * }
 * ```
 * 
 * ### 500 Internal Server Error
 * ```json
 * {
 *   "error": "Upload failed"
 * }
 * ```
 * 
 * ## Security Features
 * 
 * - **MIME Type Spoofing Prevention**: Validates file signatures match declared types
 * - **Malware Protection**: Blocks all executable files (Windows, Linux, macOS, Java)
 * - **XSS Prevention**: Scans SVG files for malicious content
 * - **Extension Validation**: Prevents misleading file extensions
 * - **Security Logging**: All security incidents are logged with user ID and timestamp
 * 
 * ## Performance
 * 
 * - Extension validation: < 1ms
 * - Dangerous file detection: < 5ms
 * - Magic number validation: < 10ms
 * - SVG content scanning: < 50ms
 * - Total validation overhead: < 100ms
 * 
 * @see {@link validateFileExtension} for extension validation logic
 * @see {@link detectDangerousFile} for executable detection logic
 * @see {@link validateFileSignature} for magic number validation logic
 * @see {@link validateSVGContent} for SVG XSS protection logic
 */

import type { PagesFunction } from '../../../lib/types';
import { jsonResponse } from '../../../lib/response';
import { R2Client } from '../utils/r2-client';
import type { AuthenticatedContext } from '../[[path]]';
import {
  createAuthenticationError,
  logErrorSafely,
} from '../utils/error-handling';
import {
  validateFileExtension,
  detectDangerousFile,
  validateFileSignature,
  validateSVGContent,
} from '../utils/file-validator';
import { validateFileSizeBackend } from '../utils/file-size-validator';
import { getFileSizeLimit } from '../config/fileSizeLimits';
import { VALID_UPLOAD_CONTEXTS } from '../config/uploadContexts';
import { createLogger } from '../../../lib/logger';

const logger = createLogger('storage-upload');

function createDocumentProxyUrl(request: Request, fileKey: string, mode: 'inline' | 'download' = 'inline'): string {
  const url = new URL(request.url);
  return new URL(
    `/api/storage/document-access?key=${encodeURIComponent(fileKey)}&mode=${mode}`,
    url.origin
  ).toString();
}

/**
 * Allowed file types (MIME types)
 * Add more as needed
 */
const ALLOWED_FILE_TYPES = [
  // Documents
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
  
  // Images
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  
  // Videos
  'video/mp4',
  'video/webm',
  'video/ogg',
  
  // Audio
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  
  // Archives
  'application/zip',
  'application/x-zip-compressed',
  'application/x-rar-compressed',
  
  // Other
  'application/json',
  'application/xml',
];

/**
 * Validate file type
 */
function validateFileType(type: string): { valid: boolean; error?: string } {
  if (!type) {
    return { valid: false, error: 'File type is required' };
  }
  
  if (!ALLOWED_FILE_TYPES.includes(type)) {
    return { 
      valid: false, 
      error: `File type '${type}' is not allowed. Allowed types: ${ALLOWED_FILE_TYPES.join(', ')}` 
    };
  }
  
  return { valid: true };
}

/**
 * Generate unique file key.
 *
 * Gallery contexts (TSD-1) use a differentiated path:
 *   gallery_cover / gallery_image → uploads/{userId}/gallery/projects/{timestamp}-{random}{.ext}
 *                                    or uploads/{userId}/gallery/certificates/{timestamp}-{random}{.ext}
 *   gallery_video                 → same path, MP4/WebM/MOV extension
 *
 * The caller passes contentType ('project' | 'certificate') via options.galleryContentType
 * to differentiate the folder.
 */
function generateUniqueKey(
  filename: string,
  userId: string,
  options?: {
    courseId?: string;
    lessonId?: string;
    uploadContext?: string;
    galleryContentType?: 'project' | 'certificate';
  }
): string {
  const timestamp = Date.now();
  const randomString = crypto.randomUUID().replace(/-/g, '').substring(0, 16);
  const extension = filename.substring(filename.lastIndexOf('.'));

  if (options?.courseId && options?.lessonId) {
    return `courses/${options.courseId}/lessons/${options.lessonId}/${userId}/${timestamp}-${randomString}${extension}`;
  }

  // Gallery contexts — differentiate project vs certificate folder
  const galleryContexts = ['gallery_cover', 'gallery_image', 'gallery_video'];
  if (options?.uploadContext && galleryContexts.includes(options.uploadContext)) {
    const folder = options.galleryContentType === 'certificate' ? 'certificates' : 'projects';
    return `uploads/${userId}/gallery/${folder}/${timestamp}-${randomString}${extension}`;
  }

  return `uploads/${userId}/${timestamp}-${randomString}${extension}`;
}

/**
 * Handle file upload
 */
export const handleUpload: PagesFunction = async (context) => {
  const { request, env } = context;
  const authenticatedContext = context as AuthenticatedContext;

  try {
    // Parse multipart form data first to check context
    const formData = await request.formData();
    const file = formData.get('file') as File;
    const filename = formData.get('filename') as string;
    const uploadContext = (formData.get('context') as string) || 'default';
    const courseId = (formData.get('courseId') as string | null)?.trim();
    const lessonId = (formData.get('lessonId') as string | null)?.trim();
    // For gallery uploads: 'project' or 'certificate' — determines folder path
    const galleryContentType = (formData.get('galleryContentType') as 'project' | 'certificate' | null) ?? undefined;

    // Validate upload context using centralized configuration
    if (!VALID_UPLOAD_CONTEXTS.includes(uploadContext)) {
      logger.warn('Invalid upload context provided', { 
        context: uploadContext, 
        validContexts: VALID_UPLOAD_CONTEXTS 
      });
      return jsonResponse({ 
        error: 'Invalid upload context',
        validContexts: VALID_UPLOAD_CONTEXTS 
      }, 400);
    }

    // SECURITY: Require authentication for all uploads
    // All uploads go through JWT authentication middleware in [[path]].ts
    // The /upload endpoint is NOT in PUBLIC_ENDPOINTS list
    if (!authenticatedContext.user) {
      logger.warn('Authentication required for upload', { context: uploadContext });
      return createAuthenticationError('/upload', 'missing_token');
    }

    // SECURITY: Defense-in-depth against header spoofing
    // Verify header and body context match if header is present
    // This prevents malicious clients from sending mismatched contexts
    // Example attack: header says 'profile_photo' (5MB limit) but body says 'course_video' (100MB limit)
    const headerContext = request.headers.get('x-upload-context');
    if (headerContext && headerContext !== uploadContext) {
      logger.error('Context mismatch between header and body', new Error('Spoofing attempt'), {
        headerContext,
        bodyContext: uploadContext,
        authenticated: true,
        userId: authenticatedContext.user.id,
        timestamp: new Date().toISOString()
      });
      return jsonResponse({ 
        error: 'Upload context mismatch',
        message: 'Header and body context must match'
      }, 400);
    }

    logger.info('Authenticated upload validated', { 
      context: uploadContext,
      userId: authenticatedContext.user.id,
      headerMatch: !headerContext || headerContext === uploadContext 
    });

    // Use authenticated user ID
    const userId = authenticatedContext.user.id;

    // Validate required fields
    if (!file) {
      return jsonResponse({ error: 'File is required' }, 400);
    }

    if (!filename) {
      return jsonResponse({ error: 'Filename is required' }, 400);
    }

    // Validate file size using centralized configuration
    const sizeValidation = validateFileSizeBackend(file.size, {
      context: uploadContext,
      userId: userId,
      filename
    });
    if (!sizeValidation.valid) {
      const config = getFileSizeLimit(uploadContext);
      return jsonResponse({ 
        error: sizeValidation.error,
        maxSize: config.displaySize,
        context: uploadContext
      }, sizeValidation.statusCode || 400);
    }

    // Validate file type
    const typeValidation = validateFileType(file.type);
    if (!typeValidation.valid) {
      return jsonResponse({ error: typeValidation.error }, 400);
    }

    // Validate context-specific MIME types for gallery uploads
    const galleryMimeMap: Record<string, string[]> = {
      'gallery_cover': ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'],
      'gallery_image': ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'],
      'gallery_video': ['video/mp4', 'video/webm', 'video/ogg']
    };

    if (uploadContext in galleryMimeMap) {
      const allowedMimes = galleryMimeMap[uploadContext];
      if (!allowedMimes.includes(file.type)) {
        return jsonResponse({ 
          error: `File type ${file.type} not allowed for ${uploadContext} context`,
          allowed: allowedMimes
        }, 400);
      }
      
      // Validate galleryContentType is either 'project' or 'certificate'
      if (!galleryContentType || !['project', 'certificate'].includes(galleryContentType)) {
        return jsonResponse({ 
          error: 'Invalid or missing galleryContentType. Must be "project" or "certificate"',
          received: galleryContentType
        }, 400);
      }
    }

    // Layer 3: File extension validation
    // Prevents extension spoofing (e.g., malware.exe renamed to malware.png)
    // Validates that the file extension matches the declared MIME type
    const extensionValidation = validateFileExtension(filename, file.type);
    if (!extensionValidation.valid) {
      logger.error('Extension validation failed', new Error(extensionValidation.error || 'Unknown error'), {
        userId: userId,
        filename,
        declaredType: file.type,
        timestamp: new Date().toISOString()
      });
      return jsonResponse({ error: extensionValidation.error }, 400);
    }

    // Convert file to ArrayBuffer for content validation
    // This allows us to read the raw bytes for signature checking
    const arrayBuffer = await file.arrayBuffer();

    // Layer 4: Dangerous file detection
    // Scans for executable file signatures regardless of declared MIME type
    // Blocks: Windows EXE (MZ), Linux ELF, macOS Mach-O, Java Class files
    const dangerousFileCheck = detectDangerousFile(arrayBuffer);
    if (dangerousFileCheck.dangerous) {
      logger.error('Malware upload attempt', new Error(dangerousFileCheck.reason || 'Unknown threat'), {
        userId: userId,
        filename,
        declaredType: file.type,
        actualType: dangerousFileCheck.fileType,
        timestamp: new Date().toISOString()
      });
      return jsonResponse({ 
        error: 'File upload rejected',
        reason: dangerousFileCheck.reason 
      }, 403);
    }

    // Layer 5: Magic number validation
    // Verifies the file's magic number (first few bytes) matches the declared MIME type
    // Prevents MIME type spoofing attacks where file.type is manipulated
    // Example: An EXE file with file.type set to "image/png" will be caught here
    const signatureValidation = validateFileSignature(arrayBuffer, file.type);
    if (!signatureValidation.valid) {
      logger.error('MIME type spoofing attempt', new Error(signatureValidation.error || 'Unknown error'), {
        userId: userId,
        filename,
        declaredType: file.type,
        timestamp: new Date().toISOString()
      });
      return jsonResponse({ error: signatureValidation.error }, 400);
    }

    // Layer 6: SVG content validation (only for SVG files)
    // SVG files can contain JavaScript and other dangerous content
    // Scans for: <script> tags, javascript: protocol, event handlers (onclick, etc.),
    // dangerous elements (<iframe>, <embed>, <object>, <foreignObject>),
    // external references, and XXE (XML External Entity) declarations
    if (file.type === 'image/svg+xml') {
      const svgValidation = await validateSVGContent(arrayBuffer);
      if (!svgValidation.safe) {
        logger.error('Malicious SVG upload attempt', new Error(svgValidation.error || 'Unknown threat'), {
          userId: userId,
          filename,
          threats: svgValidation.threats,
          timestamp: new Date().toISOString()
        });
        return jsonResponse({ 
          error: svgValidation.error,
          threats: svgValidation.threats 
        }, 400);
      }
    }

    // Create R2 client
    const r2 = new R2Client(env);

    const fileKey = generateUniqueKey(filename, userId, {
      courseId: courseId || undefined,
      lessonId: lessonId || undefined,
      uploadContext,
      galleryContentType,
    });

    // Use validated actualType from signature validation for R2 upload
    // This ensures the Content-Type header in R2 matches the actual file type
    // If signature validation returned an actualType, use it; otherwise use declared type
    const contentType = signatureValidation.actualType || file.type;

    // Upload to R2
    await r2.upload(
      fileKey,
      arrayBuffer,
      contentType,
      {
        'Content-Disposition': `attachment; filename="${filename}"`,
      }
    );
    const fileUrl = r2.hasPublicUrl()
      ? r2.getPublicUrl(fileKey)
      : createDocumentProxyUrl(request, fileKey, 'inline');

    logger.info('File uploaded successfully', { fileKey, filename, size: file.size, type: contentType });

    return jsonResponse({
      success: true,
      url: fileUrl,
      filename,
      key: fileKey,
      size: file.size,
      type: contentType,
    });
  } catch (error) {
    logErrorSafely('Upload', error);
    return jsonResponse({
      error: (error as Error).message || 'Upload failed',
    }, 500);
  }
};
