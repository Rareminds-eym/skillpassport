import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ apiPost: vi.fn(), upload: vi.fn(), html2canvas: vi.fn(), render: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: m.apiPost }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { isInitialized: () => true, fetch: m.upload } }));
vi.mock('../certificateTemplateService', () => ({ renderCourseCertificate: m.render }));
vi.mock('html2canvas', () => ({ default: m.html2canvas }));
import { generateCourseCertificate } from '../certificateService';

const generate = () => generateCourseCertificate(
  'learner-1', 'Asha', 'course-1', 'Course', 'Teacher', 'L-1', 'course', null, 'My College');

describe('generateCourseCertificate', () => {
  let drawn: string;
  let cornerAlpha: number;
  let encoded: number; // how many times the drawing was turned into a PNG
  beforeEach(() => {
    vi.clearAllMocks();
    drawn = '';
    cornerAlpha = 255;
    encoded = 0;
    m.html2canvas.mockImplementation(async (element: HTMLElement, { width, height }: { width: number; height: number }) => {
      drawn = element.textContent ?? '';
      return {
        width, height, toDataURL: () => { encoded += 1; return 'data:image/png;base64,AAAA'; },
        getContext: () => ({ getImageData: () => ({ data: [255, 255, 255, cornerAlpha] }) }),
      };
    });
    m.upload.mockResolvedValue({ ok: true, json: async () => ({ key: 'uploads/user-1/1-a.png' }) });
    m.apiPost.mockResolvedValue({ success: true });
  });

  it('draws the design from the database at its own size and records which design was used', async () => {
    m.render.mockResolvedValue({
      templateId: 'template-1', html: '<div class="background">From database</div>', width: 1055, height: 1491,
    });
    expect((await generate()).success).toBe(true);
    expect(m.render.mock.calls[0][0]).toBe('course-1');
    expect(m.render.mock.calls[0][1]).toMatchObject({ learnerName: 'Asha', collegeName: 'My College' });
    expect(drawn).toBe('From database');
    expect(m.html2canvas.mock.calls[0][1]).toMatchObject({ width: 1055, height: 1491 });
    expect(m.apiPost.mock.calls[0][1].certificateData.template_id).toBe('template-1');
  });

  it('does not save an empty image when the browser could not draw the certificate', async () => {
    m.render.mockResolvedValue({
      templateId: 'template-1', html: '<div class="background">Certificate</div>', width: 1055, height: 1491,
    });
    cornerAlpha = 0;
    expect(await generate()).toEqual({ success: false, error: expect.stringContaining('could not be created') });
    expect(encoded).toBe(0); // checked before the large PNG encode
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.apiPost).not.toHaveBeenCalled();
  });

  it('creates nothing and returns the message when there is no design', async () => {
    m.render.mockRejectedValue(new Error('No certificate is available for this course.'));
    expect(await generate()).toEqual({ success: false, error: 'No certificate is available for this course.' });
    expect(m.html2canvas).not.toHaveBeenCalled();
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.apiPost).not.toHaveBeenCalled();
  });
});
