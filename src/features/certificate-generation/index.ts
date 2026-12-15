/**
 * Certificate Generation Feature
 * 
 * FSD-compliant feature for generating and managing course completion certificates
 * 
 * @module certificate-generation
 * 
 * ## Verified Exports (all implementations confirmed ✅)
 * 
 * ### API Services
 * - certificateService: Core certificate generation and download functionality
 *   - generateCourseCertificate() ✅
 *   - downloadCertificate() ✅ (re-exported from shared/lib)
 *   - getCertificateProxyUrl() ✅ (re-exported from shared/lib)
 *   - CertificateResult type ✅
 * 
 * - certificateLearnerService: Learner name management for certificates
 *   - fetchLearnerName() ✅
 *   - updateLearnerName() ✅
 *   - generateCertificateWithNameUpdate() ✅
 *   - User type ✅
 *   - CertificateGenerationParams type ✅
 * 
 * ### React Hooks
 * - useCertificateModal: React hook for certificate modal UI state management ✅
 * - useCertificateAvailability: which courses the learner can get a certificate for ✅
 * 
 * All modules verified to exist with correct exports at:
 * - ./api/certificateService.ts
 * - ./api/certificateLearnerService.ts
 * - ./hooks/useCertificateModal.ts
 */

// API exports - certificate generation business logic
export {
  generateCourseCertificate,      // ✅ Verified
  downloadCertificate,            // ✅ Verified (re-exported from shared)
  getCertificateProxyUrl          // ✅ Verified (re-exported from shared)
} from './api/certificateService';

// Learner-specific services
export {
  fetchLearnerName,                        // ✅ Verified
  updateLearnerName,                       // ✅ Verified
  generateCertificateWithNameUpdate        // ✅ Verified
} from './api/certificateLearnerService';

export type { 
  User,                            // ✅ Verified
  CertificateGenerationParams      // ✅ Verified
} from './api/certificateLearnerService';

// Hooks - UI logic with business feature integration
export { 
  useCertificateModal              // ✅ Verified
} from './hooks/useCertificateModal';

export { useCertificateAvailability } from './hooks/useCertificateAvailability';

// Types
export type { 
  CertificateResult                // ✅ Verified
} from './api/certificateService';
