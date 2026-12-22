/**
 * Unit tests for course certificate handler
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleCourseCertificate } from '../certificate';

// Mock R2Client
vi.mock('../../utils/r2-client', () => {
  const mockGetObject = vi.fn();
  const mockExtractKeyFromUrl = vi.fn();

  return {
    R2Client: class MockR2Client {
      static extractKeyFromUrl = mockExtractKeyFromUrl;
      getObject = mockGetObject;
    },
    mockGetObject,
    mockExtractKeyFromUrl,
  };
});

// Import mocks after vi.mock
const { mockGetObject, mockExtractKeyFromUrl } = (await import('../../utils/r2-client')) as any;

describe('Course Certificate Handler', () => {
  let mockEnv: any;

  beforeEach(() => {
    mockEnv = {
      R2_BUCKET: {},
    };

    // Reset mocks
    vi.clearAllMocks();
    mockGetObject.mockResolvedValue(
      new Response(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47]) as any]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      })
    );
    mockExtractKeyFromUrl.mockImplementation((url: string) => {
      if (url.includes('.r2.dev/')) {
        const parts = url.split('.r2.dev/');
        return parts[1] || null;
      }
      return null;
    });
  });

  describe('handleCourseCertificate', () => {
    it('should get certificate with key parameter in inline mode', async () => {
      const request = new Request(
        'http://localhost/course-certificate?key=certificates/user123/cert.png&mode=inline'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);

      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('image/png');
      expect(response.headers.get('Content-Disposition')).toBe('inline; filename="cert.png"');
    });

    it('should get certificate with key parameter in download mode', async () => {
      const request = new Request(
        'http://localhost/course-certificate?key=certificates/user123/cert.png&mode=download'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);

      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Disposition')).toBe(
        'attachment; filename="cert.png"'
      );
    });

    it('should default to inline mode when mode not specified', async () => {
      const request = new Request(
        'http://localhost/course-certificate?key=certificates/user123/cert.png'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);

      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Disposition')).toBe('inline; filename="cert.png"');
    });

    it('should extract key from URL parameter', async () => {
      mockExtractKeyFromUrl.mockReturnValueOnce('certificates/user123/cert.png');

      const request = new Request(
        'http://localhost/course-certificate?url=https://pub-123.r2.dev/certificates/user123/cert.png'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);

      expect(response.status).toBe(200);
      expect(mockExtractKeyFromUrl).toHaveBeenCalled();
    });

    it('should extract key from custom domain URL with certificates pattern', async () => {
      mockExtractKeyFromUrl.mockReturnValueOnce(null);

      const request = new Request(
        'http://localhost/course-certificate?url=https://custom.domain.com/certificates/user123/cert.png'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);

      expect(response.status).toBe(200);
      expect(mockGetObject).toHaveBeenCalledWith('certificates/user123/cert.png');
    });

    it('should handle different content types', async () => {
      mockGetObject.mockResolvedValueOnce(
        new Response(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) as any]), {
          status: 200,
          headers: { 'Content-Type': 'image/jpeg' },
        })
      );

      const request = new Request(
        'http://localhost/course-certificate?key=certificates/user123/cert.jpg'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);

      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('image/jpeg');
      expect(response.headers.get('Content-Disposition')).toBe('inline; filename="cert.jpg"');
    });

    it('should default to image/png when content type not provided', async () => {
      // Create a response without Content-Type header
      const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]);
      const mockResponse = new Response(blob, { status: 200 });
      // Remove Content-Type header
      const headers = new Headers(mockResponse.headers);
      headers.delete('Content-Type');
      const responseWithoutContentType = new Response(mockResponse.body, {
        status: 200,
        headers,
      });

      mockGetObject.mockResolvedValueOnce(responseWithoutContentType);

      const request = new Request(
        'http://localhost/course-certificate?key=certificates/user123/cert.png'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);

      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('image/png');
    });

    it('should return a page titled with the certificate name in view mode', async () => {
      const request = new Request(
        'http://localhost/api/storage/course-certificate?key=certificates/user%201/cert.png&mode=view&name=Python%20Basics'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);
      const html = await response.text();

      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(html).toContain('<title>Python Basics</title>');
      expect(html).toContain(
        'src="/api/storage/course-certificate?key=certificates%2Fuser%201%2Fcert.png&amp;mode=inline"'
      );
    });

    it('should escape the name and the key in view mode', async () => {
      const attack = encodeURIComponent('</title><script>alert(1)</script>"');
      const request = new Request(
        `http://localhost/api/storage/course-certificate?key=${attack}&mode=view&name=${attack}`
      );

      const html = await (await handleCourseCertificate({ request, env: mockEnv } as any)).text();

      expect(html).not.toContain('<script>');
      expect(html).toContain('<title>&lt;/title&gt;&lt;script&gt;');
    });

    it.each([
      ['', 'Certificate'],
      ['&name=%20%20', 'Certificate'],
      [`&name=${'a'.repeat(250)}`, 'a'.repeat(200)],
    ])('should fall back or shorten the title in view mode (%#)', async (name, title) => {
      const request = new Request(`http://localhost/course-certificate?key=cert.png&mode=view${name}`);

      const html = await (await handleCourseCertificate({ request, env: mockEnv } as any)).text();

      expect(html).toContain(`<title>${title}</title>`);
    });

    it('should return other file types as the file in view mode', async () => {
      mockGetObject.mockResolvedValueOnce(
        new Response('%PDF', { status: 200, headers: { 'Content-Type': 'application/pdf' } })
      );
      const request = new Request('http://localhost/course-certificate?key=cert.pdf&mode=view&name=X');

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);

      expect(response.headers.get('Content-Type')).toBe('application/pdf');
      expect(response.headers.get('Content-Disposition')).toBe('inline; filename="cert.pdf"');
      expect(await response.text()).toBe('%PDF');
    });

    it('should return 404 in view mode when the certificate is not found', async () => {
      mockGetObject.mockResolvedValueOnce(new Response(null, { status: 404 }));
      const request = new Request('http://localhost/course-certificate?key=none.png&mode=view');

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);

      expect(response.status).toBe(404);
    });

    it('should reject request without key or url parameter', async () => {
      mockExtractKeyFromUrl.mockReturnValueOnce(null);

      const request = new Request('http://localhost/course-certificate');

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);
      const data = await response.json() as Record<string, unknown>;

      expect(response.status).toBe(400);
      expect(data.error).toBe('File key or URL is required');
    });

    it('should reject non-GET requests', async () => {
      const request = new Request('http://localhost/course-certificate?key=test.png', {
        method: 'POST',
      });

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);
      const data = await response.json() as Record<string, unknown>;

      expect(response.status).toBe(405);
      expect(data.error).toBe('Method not allowed');
    });

    it('should return 404 when certificate not found', async () => {
      mockGetObject.mockResolvedValueOnce(new Response(null, { status: 404 }));

      const request = new Request(
        'http://localhost/course-certificate?key=certificates/nonexistent.png'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);
      const data = await response.json() as Record<string, unknown>;

      expect(response.status).toBe(404);
      expect(data.error).toBe('File not found or access denied');
    });

    it('should include CORS headers in response', async () => {
      const request = new Request(
        'http://localhost/course-certificate?key=certificates/user123/cert.png'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);

      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(response.headers.get('Access-Control-Allow-Methods')).toBeDefined();
    });

    it('should handle R2 client errors gracefully', async () => {
      mockGetObject.mockRejectedValueOnce(new Error('R2 connection failed'));

      const request = new Request(
        'http://localhost/course-certificate?key=certificates/user123/cert.png'
      );

      const response = await handleCourseCertificate({ request, env: mockEnv } as any);
      const data = await response.json() as Record<string, unknown>;

      expect(response.status).toBe(500);
      expect(data.error).toBe('Failed to get certificate');
      expect(data.details).toBe('R2 connection failed');
    });
  });
});
