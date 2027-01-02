import { describe, expect, it, vi } from 'vitest';
import { handleCertificateDesignImage } from '../certificate-design-image';

const ID = '7f3a9c1e-2b4d-4c6e-8f00-123456789abc';
const call = (query: string, object: unknown = null, method = 'GET') => {
  const get = vi.fn(async () => object);
  const request = new Request(`https://sp.test/api/storage/certificate-design-image${query}`, { method });
  return { get, response: handleCertificateDesignImage({ request, env: { R2_BUCKET: { get } } }) };
};

describe('certificate design image', () => {
  it('serves the webp image from the certificate-designs folder', async () => {
    const { get, response } = call(`?id=${ID}`, { body: 'IMG', httpMetadata: { contentType: 'image/webp' } });
    const result = await response;
    expect(get).toHaveBeenCalledWith(`certificate-designs/${ID}.webp`);
    expect(result.status).toBe(200);
    expect(result.headers.get('Content-Type')).toBe('image/webp');
    expect(result.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await result.text()).toBe('IMG');
  });

  it.each(['', '?id=../secret', `?id=${ID}.webp`, '?id=ABC', `?id=${ID.toUpperCase()}`])(
    'refuses %s without touching the bucket',
    async (query) => {
      const { get, response } = call(query);
      expect((await response).status).toBe(400);
      expect(get).not.toHaveBeenCalled();
    },
  );

  it('answers 404 for a missing image or a file that is not webp', async () => {
    expect((await call(`?id=${ID}`).response).status).toBe(404);
    expect((await call(`?id=${ID}`, { body: 'x', httpMetadata: { contentType: 'text/html' } }).response).status).toBe(404);
  });

  it('answers 503, not 404, when the bucket is not connected', async () => {
    const request = new Request(`https://sp.test/api/storage/certificate-design-image?id=${ID}`);
    const result = await handleCertificateDesignImage({ request, env: {} });
    expect(result.status).toBe(503);
  });

  it('answers 503 without the storage error text when the bucket fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const request = new Request(`https://sp.test/api/storage/certificate-design-image?id=${ID}`);
    const get = vi.fn(async () => { throw new Error('private storage detail'); });
    const result = await handleCertificateDesignImage({ request, env: { R2_BUCKET: { get } } });
    expect(result.status).toBe(503);
    expect(await result.text()).not.toContain('private storage detail');
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('only answers GET', async () => {
    expect((await call(`?id=${ID}`, null, 'POST').response).status).toBe(405);
  });
});
