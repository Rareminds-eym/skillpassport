import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ user: { id: 'admin' } as { id: string } | null, fetch: vi.fn() }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: { getState: () => ({ user: m.user }) } }));
// getAccessToken is deprecated and may return null for a signed-in user; uploads must not depend on it.
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { fetch: m.fetch, getAccessToken: () => null } }));
vi.mock('@/shared/api/apiUtils', () => ({ getApiUrl: () => '/api/storage' }));

import { storageService } from '../storageService';

const pdf = () => new File(['%PDF'], 'degree.pdf', { type: 'application/pdf' });

beforeEach(() => {
  vi.clearAllMocks();
  m.user = { id: 'admin' };
  m.fetch.mockResolvedValue(new Response(JSON.stringify({ success: true, url: 'https://cdn/teachers/t1/degree.pdf' }), { status: 200 }));
});

describe('storageService uploads (signed-in check)', () => {
  it('uploads for a signed-in user through the authenticated client', async () => {
    await expect(storageService.uploadTeacherDocument(pdf(), 't1', 'degree')).resolves.toEqual({ success: true, url: 'https://cdn/teachers/t1/degree.pdf' });
    expect(m.fetch).toHaveBeenCalledWith('/api/storage/upload', expect.objectContaining({ method: 'POST', body: expect.any(FormData) }));
    const filename = (m.fetch.mock.calls[0][1].body as FormData).get('filename');
    expect(filename).toMatch(/^teachers\/t1\/documents\/degree\/\d+_degree\.pdf$/);
  });

  it('refuses without a signed-in user and sends nothing', async () => {
    m.user = null;
    await expect(storageService.uploadTeacherDocument(pdf(), 't1', 'degree')).resolves.toEqual({ success: false, error: 'Authentication required. Please log in.' });
    expect(m.fetch).not.toHaveBeenCalled();
  });
});
