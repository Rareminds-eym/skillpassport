import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: {} }));
vi.mock('@/shared/api/apiClient', async () => ({
  ...await vi.importActual<typeof import('@/shared/api/apiClient')>('@/shared/api/apiClient'), apiPost: m.apiPost,
}));
import { ApiError } from '@/shared/api/apiClient';
import { renderCourseCertificate } from '../certificateTemplateService';

const values = {
  learnerName: 'Asha', learnerId: 'L-1', courseName: 'Course', credentialId: 'CERT-1', courseType: 'course' as const,
  completionDate: '2026-12-01T10:00:00.000Z', issueDate: '2026-12-10T10:00:00.000Z',
};
const template = {
  id: 'template-1', code: 'test', version: 1, width: 1055, height: 1491, labels: {},
  html_template: '<div class="background">{{learner_name}}</div>',
};

describe('renderCourseCertificate', () => {
  beforeEach(() => { m.apiPost.mockReset(); });

  it('sends only the course, and returns the filled design with its size', async () => {
    m.apiPost.mockResolvedValue({ data: template });
    expect(await renderCourseCertificate('course-1', values, '')).toEqual({
      templateId: 'template-1', html: '<div class="background">Asha</div>', width: 1055, height: 1491,
    });
    expect(m.apiPost).toHaveBeenCalledWith('/course/actions', { action: 'get-certificate-template', courseId: 'course-1' });
  });

  it('says so when no design is set up', async () => {
    m.apiPost.mockRejectedValue(new ApiError(404, 'No certificate template', 'TEMPLATE_NOT_FOUND'));
    await expect(renderCourseCertificate('course-1', values, '')).rejects.toThrow('No certificate is available for this course.');
  });

  it('asks the learner to retry on any other failure, without showing internal details', async () => {
    m.apiPost.mockRejectedValue(new ApiError(500, 'internal detail', 'INTERNAL_ERROR'));
    await expect(renderCourseCertificate('course-1', values, '')).rejects.toThrow('Could not load your certificate. Please try again.');
  });

  it('refuses an unsafe design', async () => {
    m.apiPost.mockResolvedValue({ data: { ...template, html_template: '<div class="background"><script></script></div>' } });
    await expect(renderCourseCertificate('course-1', values, '')).rejects.toThrow('cannot be created right now');
  });
});
