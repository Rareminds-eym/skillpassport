/**
 * Unit tests for payment receipt handlers.
 * Contexts carry the session user the storage router attaches
 * (`authenticatedContext.user`); uploads are bound to that session id and
 * downloads verify payment ownership against SSO transaction records.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const f = vi.hoisted(() => ({
  upload: vi.fn(),
  getObject: vi.fn(),
  extractKeyFromUrl: vi.fn(),
  transactions: vi.fn(),
  subscription: vi.fn(),
}));

vi.mock('../../utils/r2-client', () => ({
  R2Client: class MockR2Client {
    static extractKeyFromUrl = f.extractKeyFromUrl;
    upload = f.upload;
    getObject = f.getObject;
  },
}));
vi.mock('../../../../lib/sso-client', () => ({
  ssoGetUserTransactions: f.transactions,
  ssoGetUserSubscription: f.subscription,
}));

import { handleUploadPaymentReceipt, handleGetPaymentReceipt } from '../payment-receipt';

const PDF_B64 = btoa('%PDF-1.4 fake receipt content');
const SESSION_USER = 'user-456';
const GET_USER = '12345678-user';

function uploadCtx(body: unknown, userId: string | undefined = SESSION_USER) {
  return {
    request: new Request('http://localhost/upload-payment-receipt', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
    env: { R2_BUCKET: {} },
    user: userId ? { id: userId } : undefined,
  } as any;
}

function getCtx(url: string, userId: string | undefined = GET_USER) {
  return {
    request: new Request(`http://localhost${url}`),
    env: { R2_BUCKET: {} },
    user: userId ? { id: userId } : undefined,
  } as any;
}

describe('Payment Receipt Handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    f.upload.mockResolvedValue(undefined);
    f.getObject.mockResolvedValue(new Response(new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])]), {
      status: 200,
      headers: { 'Content-Type': 'application/pdf' },
    }));
    f.extractKeyFromUrl.mockImplementation((url: string) =>
      url.includes('.r2.dev/') ? url.split('.r2.dev/')[1] : null);
    f.transactions.mockResolvedValue([{ razorpay_payment_id: 'pay_123' }]);
    f.subscription.mockResolvedValue({ subscription: null });
  });

  describe('handleUploadPaymentReceipt', () => {
    it('uploads with all parameters under the session user namespace', async () => {
      const response = await handleUploadPaymentReceipt(uploadCtx({
        pdfBase64: PDF_B64, paymentId: 'payment-123', userId: SESSION_USER, userName: 'John Doe', filename: 'receipt.pdf',
      }));
      const data = await response.json() as Record<string, unknown>;

      expect(response.status).toBe(200);
      const responseData = data.data as { url: string; fileKey: string; filename: string };
      expect(responseData.fileKey).toMatch(/^payment_pdf\/john_doe_user-456\/payment123_\d+\.pdf$/);
      expect(responseData.filename).toBe('receipt.pdf');
      expect(f.upload).toHaveBeenCalled();
    });

    it('rejects a body userId that does not match the session user', async () => {
      const response = await handleUploadPaymentReceipt(uploadCtx({
        pdfBase64: PDF_B64, paymentId: 'payment-123', userId: 'someone-else',
      }));
      expect(response.status).toBe(403);
      expect(f.upload).not.toHaveBeenCalled();
    });

    it('rejects non-PDF payloads', async () => {
      const response = await handleUploadPaymentReceipt(uploadCtx({
        pdfBase64: btoa('hello not a pdf'), paymentId: 'payment-123', userId: SESSION_USER,
      }));
      expect(response.status).toBe(400);
      expect(f.upload).not.toHaveBeenCalled();
    });

    it('uploads without optional parameters', async () => {
      const response = await handleUploadPaymentReceipt(uploadCtx({
        pdfBase64: PDF_B64, paymentId: 'payment-123', userId: SESSION_USER,
      }));
      const data = await response.json() as { data: { fileKey: string } };
      expect(response.status).toBe(200);
      expect(data.data.fileKey).toMatch(/^payment_pdf\/user_user-456\/payment123_\d+\.pdf$/);
    });

    it.each([
      ['pdfBase64', { paymentId: 'payment-123', userId: SESSION_USER }],
      ['paymentId', { pdfBase64: PDF_B64, userId: SESSION_USER }],
      ['userId', { pdfBase64: PDF_B64, paymentId: 'payment-123' }],
    ])('rejects request missing %s', async (_field, body) => {
      const response = await handleUploadPaymentReceipt(uploadCtx(body));
      expect(response.status).toBe(400);
      expect(f.upload).not.toHaveBeenCalled();
    });

    it('rejects invalid base64 data', async () => {
      const response = await handleUploadPaymentReceipt(uploadCtx({
        pdfBase64: 'invalid-base64!!!', paymentId: 'payment-123', userId: SESSION_USER,
      }));
      expect(response.status).toBe(400);
      expect(f.upload).not.toHaveBeenCalled();
    });

    it('rejects invalid JSON body', async () => {
      const response = await handleUploadPaymentReceipt(uploadCtx('invalid json{{{'));
      expect(response.status).toBe(400);
    });

    it('rejects non-POST requests', async () => {
      const response = await handleUploadPaymentReceipt({
        request: new Request('http://localhost/upload-payment-receipt', { method: 'GET' }),
        env: { R2_BUCKET: {} }, user: { id: SESSION_USER },
      } as any);
      expect(response.status).toBe(405);
    });

    it('surfaces R2 upload failures as 500', async () => {
      f.upload.mockRejectedValueOnce(new Error('R2 upload failed'));
      const response = await handleUploadPaymentReceipt(uploadCtx({
        pdfBase64: PDF_B64, paymentId: 'payment-123', userId: SESSION_USER,
      }));
      expect(response.status).toBe(500);
      expect(JSON.stringify(await response.json())).toContain('Failed to upload payment receipt');
    });
  });

  describe('handleGetPaymentReceipt', () => {
    const KEY = 'payment_pdf/user_12345678/pay_123_456.pdf';

    it('downloads in download mode when the payment belongs to the user', async () => {
      const response = await handleGetPaymentReceipt(getCtx(`/payment-receipt?key=${KEY}&mode=download`));
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('application/pdf');
      expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="pay_123_456.pdf"');
    });

    it('downloads inline when requested', async () => {
      const response = await handleGetPaymentReceipt(getCtx(`/payment-receipt?key=${KEY}&mode=inline`));
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Disposition')).toBe('inline; filename="pay_123_456.pdf"');
    });

    it('denies when SSO records show no such payment for this user, despite a matching folder prefix', async () => {
      f.transactions.mockResolvedValue([]);
      const response = await handleGetPaymentReceipt(getCtx(`/payment-receipt?key=${KEY}`));
      expect(response.status).toBe(403);
      expect(f.getObject).not.toHaveBeenCalled();
    });

    it('falls back to the folder-prefix check when the SSO lookup is unavailable', async () => {
      f.transactions.mockRejectedValue(new Error('SSO unavailable'));
      f.subscription.mockRejectedValue(new Error('SSO unavailable'));
      const response = await handleGetPaymentReceipt(getCtx(`/payment-receipt?key=${KEY}`));
      expect(response.status).toBe(200);
    });

    it('extracts the key from a full URL parameter', async () => {
      const response = await handleGetPaymentReceipt(
        getCtx('/payment-receipt?url=https://pub-123.r2.dev/payment_pdf/user_12345678/pay_123_456.pdf'),
      );
      expect(response.status).toBe(200);
      expect(f.extractKeyFromUrl).toHaveBeenCalled();
    });

    it('rejects request without key or url parameter', async () => {
      f.extractKeyFromUrl.mockReturnValueOnce(null);
      const response = await handleGetPaymentReceipt(getCtx('/payment-receipt'));
      expect(response.status).toBe(400);
    });

    it('rejects unauthenticated requests', async () => {
      const response = await handleGetPaymentReceipt(getCtx(`/payment-receipt?key=${KEY}`, ''));
      expect(response.status).toBe(401);
    });

    it('rejects non-GET requests', async () => {
      const response = await handleGetPaymentReceipt({
        request: new Request(`http://localhost/payment-receipt?key=${KEY}`, { method: 'POST' }),
        env: { R2_BUCKET: {} }, user: { id: GET_USER },
      } as any);
      expect(response.status).toBe(405);
    });

    it('returns 404 when R2 has no object for an owned payment', async () => {
      f.getObject.mockResolvedValueOnce(new Response(null, { status: 404 }));
      const response = await handleGetPaymentReceipt(getCtx(`/payment-receipt?key=${KEY}`));
      expect(response.status).toBe(404);
    });
  });
});
