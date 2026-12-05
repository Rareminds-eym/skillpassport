/**
 * Certificate Learner Service
 * 
 * Business logic for certificate generation from learner perspective.
 * Handles user data updates and certificate generation orchestration.
 * 
 * FSD Note: This service belongs in features layer as it orchestrates
 * business logic specific to the certificate generation feature.
 */

import { apiPost } from '@/shared/api/apiClient';
import { getLogger } from '@/shared/config/logging';
import { generateCourseCertificate } from './certificateService';

const logger = getLogger('certificate-learner-service');

/**
 * Check if a learner type is educator or teacher
 */
const isEducatorLearnerType = (learnerType: string): boolean => {
  const normalizedType = learnerType.trim().toLowerCase();
  return normalizedType === 'educator' || normalizedType === 'teacher';
};

export interface User {
  id?: string;
  email?: string;
}

export type CourseType = 'course' | 'webinar';

export interface CertificateGenerationParams {
  learnerId: string;
  learnerName: string;
  learnerIdText: string;
  courseId: string;
  courseName: string;
  educatorName: string;
  courseType: CourseType;
  issuedOnDate?: string;
  collegeName?: string; // College/school name for educator certificates
}

/**
 * Fetch learner name from database
 * @param user User object with id or email
 * @param signal Optional AbortSignal for cancellation
 * @returns Learner name or email username as fallback
 */
export async function fetchLearnerName(user: User | undefined, signal?: AbortSignal): Promise<string> {
  if (!user?.id && !user?.email) return '';

  try {
    // Check if aborted before starting
    if (signal?.aborted) {
      return '';
    }

    // Try to fetch from backend API using user_id or email
    const response = await apiPost<{ success: boolean; data?: { name: string } }>('/user/actions', {
      action: 'get-learner-name',
      id: user.id,
      email: user.email
    });

    // Check if aborted after fetch
    if (signal?.aborted) {
      return '';
    }

    if (response.success && response.data?.name) {
      return response.data.name;
    }

    // Fallback to email username
    return user?.email?.split('@')[0] || '';
  } catch (error) {
    logger.warn('Error fetching learner name', {
      error: error instanceof Error ? error.message : String(error)
    });
    return user?.email?.split('@')[0] || '';
  }
}

/**
 * Update learner name in database tables
 * Updates both learners and users tables for consistency
 * 
 * @param user User object with id or email
 * @param fullName Full name to update
 * @param signal Optional AbortSignal for cancellation
 * @returns Success status
 */
export async function updateLearnerName(user: User, fullName: string, signal?: AbortSignal): Promise<boolean> {
  if (!user?.id && !user?.email) return false;

  try {
    // Check if aborted before starting
    if (signal?.aborted) {
      return false;
    }

    // Update through backend API
    const response = await apiPost<{ success: boolean; error?: string }>('/user/actions', {
      action: 'update-learner-name',
      id: user.id,
      email: user.email,
      fullName
    });

    // Check if aborted after API call
    if (signal?.aborted) {
      return false;
    }

    if (!response.success) {
      logger.error('Failed to update learner name', new Error(response.error || 'API Error'));
      return false;
    }

    return true;
  } catch (error) {
    logger.error('Error updating name', error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}

/**
 * Update learner college/institution name in database
 * Uses backend API for consistency with name update pattern
 * 
 * @param learnerId Learner UUID
 * @param collegeName College/institution name to update
 * @param signal Optional AbortSignal for cancellation
 * @returns Success status
 */
async function updateLearnerCollegeName(
  learnerId: string,
  collegeName: string,
  signal?: AbortSignal,
  educatorType?: string,
  learnerType?: string
): Promise<boolean> {
  if (!learnerId) {
    logger.warn('Cannot update college name: no learner id provided');
    return false;
  }

  if (!collegeName?.trim()) {
    logger.warn('Cannot update college name: empty value provided');
    return false;
  }

  try {
    // Check if aborted before starting
    if (signal?.aborted) {
      return false;
    }

    // Update through backend API (same pattern as updateLearnerName)
    const response = await apiPost<{ success: boolean; error?: string }>('/user/actions', {
      action: 'update-learner-college',
      learnerId,
      collegeName: collegeName.trim(),
      ...(educatorType ? { educatorType } : {}),
      ...(learnerType ? { learnerType } : {})
    });

    // Check if aborted after API call
    if (signal?.aborted) {
      return false;
    }

    if (!response.success) {
      logger.error('Failed to update college name', new Error(response.error || 'API Error'));
      return false;
    }

    logger.info('College name updated successfully', { learnerId, collegeName });
    return true;
  } catch (error) {
    logger.error('Error updating college name', error instanceof Error ? error : new Error(String(error)));
    return false;
  }
}

export type CertificateServiceResult =
  | { success: true; certificateUrl: string; credentialId: string; nameUpdateFailed?: boolean; collegeNameUpdateFailed?: boolean }
  | { success: false; error: string };

/**
 * Generate certificate with user name and college name updates
 * Orchestrates the full certificate generation flow:
 * 1. Update user name in database (if provided)
 * 2. Update college name in database (if provided for educators)
 * 3. Fetch fresh learner data from database
 * 4. Generate certificate with updated data
 * 5. Return result with appropriate warnings
 * 
 * @param user User object for name updates
 * @param params Certificate generation parameters
 * @param signal Optional AbortSignal for cancellation
 * @returns Certificate generation result
 */
export async function generateCertificateWithNameUpdate(
  user: User | undefined,
  params: CertificateGenerationParams,
  signal?: AbortSignal
): Promise<CertificateServiceResult> {
  const {
    learnerId,
    learnerName,
    learnerIdText,
    courseId,
    courseName,
    educatorName,
    courseType,
    issuedOnDate,
    collegeName: passedCollegeName // College name passed from the modal
  } = params;

  // Check if aborted before starting
  if (signal?.aborted) {
    return {
      success: false,
      error: 'Operation was cancelled'
    };
  }

  let nameUpdateFailed = false;
  let collegeNameUpdateFailed = false;

  // Step 1: Update user name in database if user object is provided
  if (user?.id || user?.email) {
    const nameUpdated = await updateLearnerName(user, learnerName, signal);
    if (!nameUpdated) {
      nameUpdateFailed = true;
      logger.warn('Name update failed but continuing with certificate generation', {
        userId: user.id,
        email: user.email
      });
    }
  }

  // Check if aborted after name update
  if (signal?.aborted) {
    return {
      success: false,
      error: 'Operation was cancelled'
    };
  }

  // Step 2: Update college name in database if provided (for educators)
  if (passedCollegeName && learnerId) {
    const collegeNameUpdated = await updateLearnerCollegeName(learnerId, passedCollegeName, signal);
    if (!collegeNameUpdated) {
      collegeNameUpdateFailed = true;
      logger.warn('College name update failed but continuing with certificate generation', {
        learnerId,
        collegeName: passedCollegeName
      });
    }
  }

  // Check if aborted after college name update
  if (signal?.aborted) {
    return {
      success: false,
      error: 'Operation was cancelled'
    };
  }

  // Step 3: Generate certificate (this will fetch fresh data from database)
  logger.info('Generating certificate after database updates', {
    learnerId,
    learnerName,
    courseName,
    courseType,
    issuedOnDate,
    hadCollegeName: !!passedCollegeName
  });

  // Fetch learner_type from backend API to determine certificate template
  // IMPORTANT: Pass courseId to check if THIS specific course is part of an initiative
  logger.info('Fetching learner type and course initiative from API', { learnerId, courseId });

  let learnerType = 'learner'; // Default fallback
  let educatorType: string | undefined = undefined;
  let profileTitle: string | undefined = undefined;
  let profileDescription: string | undefined = undefined;
  let collegeName: string | undefined = undefined;
  let eventCode: string | undefined = undefined; // Event code based on course initiative

  try {
    const response = await apiPost<{
      success: boolean;
      data?: {
        learner_type: string | null;
        educator_type?: string | null;
        profile_title?: string | null;
        profile_description?: string | null;
        college_school_name: string | null;
        event_code: string | null; // Event code from course initiative or event_registrations
        event_id?: string | null;
      };
      error?: string;
    }>('/user/actions', {
      action: 'get-learner-data',
      learnerId: learnerId,
      courseId: courseId // NEW: Pass courseId to determine if this course is part of 100k initiative
    });

    if (response.success && response.data) {
      // Preserve original casing for discovery personas, while trimming
      learnerType = response.data.learner_type?.trim() || 'learner';
      educatorType = response.data.educator_type || undefined;
      profileTitle = response.data.profile_title || undefined;
      profileDescription = response.data.profile_description || undefined;
      collegeName = response.data.college_school_name || undefined;
      eventCode = response.data.event_code || undefined;

      logger.info('Fetched learner and course data for certificate generation', {
        rawLearnerType: response.data.learner_type,
        learnerType,
        educatorType,
        profileTitle,
        profileDescription,
        collegeName,
        eventCode,
        courseId,
        certificateType: eventCode === '100k_learners'
          ? '100k Learner (purple with initiative branding)'
          : eventCode === '100k_educators'
            ? 'Educator (gold)'
            : 'Standard (original blue)',
        message: eventCode
          ? `Course is part of ${eventCode} initiative`
          : 'Using standard certificate for this course'
      });
    } else {
      logger.warn('Could not fetch learner type from API, using default', {
        error: response.error,
        learnerId,
        courseId
      });
    }
  } catch (error) {
    logger.warn('Error fetching learner data from API, using default', {
      error: error instanceof Error ? error.message : String(error),
      learnerId,
      courseId
    });
  }

  const result = await generateCourseCertificate(
    learnerId,
    learnerName,
    courseId,
    courseName,
    educatorName,
    learnerIdText,
    courseType,
    issuedOnDate,
    learnerType, // Pass learner type for template selection
    collegeName, // Pass college/school name for educator certificates
    eventCode, // NEW: Pass event_code for event-specific templates (100k learners/educators)
    educatorType, // NEW: Pass educator_type from event_registrations metadata
    profileTitle, // NEW: Pass profileTitle from event metadata
    profileDescription // NEW: Pass profileDescription from event metadata
  );

  // Check if aborted after certificate generation
  if (signal?.aborted) {
    return {
      success: false,
      error: 'Operation was cancelled'
    };
  }

  // Transform CertificateResult to CertificateServiceResult
  if (result.success && result.certificateUrl && result.credentialId) {
    return {
      success: true,
      certificateUrl: result.certificateUrl,
      credentialId: result.credentialId,
      nameUpdateFailed,
      collegeNameUpdateFailed
    };
  } else {
    return {
      success: false,
      error: result.error || 'Certificate generation failed'
    };
  }
}
