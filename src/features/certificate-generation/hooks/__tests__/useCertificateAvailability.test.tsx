import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: m.apiPost }));
import { useCertificateAvailability } from '../useCertificateAvailability';

const setup = (userId: string | undefined) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useCertificateAvailability(userId), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
};

describe('useCertificateAvailability', () => {
  beforeEach(() => { m.apiPost.mockReset(); });

  it('is false while loading, then true for every course when a default design exists', async () => {
    m.apiPost.mockResolvedValue({ data: { everyCourse: true, courseIds: [] } });
    const { result } = setup('user-1');
    expect(result.current('course-1')).toBe(false);
    await waitFor(() => expect(result.current('course-1')).toBe(true));
  });

  it('is true only for the courses that have a design', async () => {
    m.apiPost.mockResolvedValue({ data: { everyCourse: false, courseIds: ['course-1'] } });
    const { result } = setup('user-1');
    await waitFor(() => expect(result.current('course-1')).toBe(true));
    expect(result.current('course-2')).toBe(false);
  });

  it('stays false when the request fails', async () => {
    m.apiPost.mockRejectedValue(new Error('offline'));
    const { result } = setup('user-1');
    await waitFor(() => expect(m.apiPost).toHaveBeenCalled());
    expect(result.current('course-1')).toBe(false);
  });

  it('asks nothing without a user', () => {
    setup(undefined);
    expect(m.apiPost).not.toHaveBeenCalled();
  });
});
