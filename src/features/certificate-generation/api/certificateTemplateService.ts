import { ApiError, apiPost } from '@/shared/api/apiClient';
import { getLogger } from '@/shared/config/logging';
import {
  renderCertificateTemplate, type CertificateTemplate, type CertificateValues,
} from '../lib/renderCertificateTemplate';

const logger = getLogger('certificate-template-service');

export interface RenderedCertificate {
  templateId: string;
  html: string;
  width: number;
  height: number;
}

/**
 * Load the design chosen for this course and the logged-in learner, and fill it in.
 * Throws an error whose message can be shown to the learner.
 */
export async function renderCourseCertificate(
  courseId: string, values: CertificateValues, baseUrl: string,
): Promise<RenderedCertificate> {
  let template: CertificateTemplate;
  try {
    ({ data: template } = await apiPost<{ data: CertificateTemplate }>('/course/actions', {
      action: 'get-certificate-template',
      courseId,
    }));
  } catch (error) {
    if (error instanceof ApiError && error.code === 'TEMPLATE_NOT_FOUND') {
      throw new Error('No certificate is available for this course.');
    }
    logger.error('Failed to load certificate template', error instanceof Error ? error : new Error(String(error)), { courseId });
    throw new Error('Could not load your certificate. Please try again.');
  }

  const html = renderCertificateTemplate(template, values, baseUrl);
  if (!html) {
    logger.error('Certificate template rejected', new Error('Unsafe or incomplete certificate template'), {
      code: template.code, version: template.version, courseId,
    });
    throw new Error('This certificate cannot be created right now. Please contact support.');
  }
  return { templateId: template.id, html, width: template.width, height: template.height };
}
