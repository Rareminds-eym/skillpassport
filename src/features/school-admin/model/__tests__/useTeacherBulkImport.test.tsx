import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const service = vi.hoisted(() => ({ precheck: vi.fn(), queue: vi.fn(), getStatus: vi.fn(), getErrors: vi.fn() }));
vi.mock('../../api/teacherBulkImportService', () => ({ teacherBulkImportService: service }));
vi.mock('@/shared/model/authStore', () => ({
  useAuthStore: (select: (s: { user: { id: string } }) => unknown) => select({ user: { id: 'admin-1' } }),
}));

import { MAX_TEACHER_CSV_BYTES, PROFILE_SYNC_WAIT_MS, useTeacherBulkImport } from '../useTeacherBulkImport';

const header = 'firstName,lastName,email,phone,designation,department,qualification,experienceYears,dateOfBirth,subjects';
const row = (email: string) => `Asha,Rao,${email},9876543210,Teacher,Science,B.Ed,2,1995-01-10,Physics`;

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  service.precheck.mockResolvedValue({ existing_emails: [], existing_employee_ids: [] });
});

describe('useTeacherBulkImport', () => {
  it('rejects files over 1 MB and more than 500 rows', async () => {
    const { result } = renderHook(() => useTeacherBulkImport(), { wrapper });
    const big = new File(['x'], 'big.csv');
    Object.defineProperty(big, 'size', { value: MAX_TEACHER_CSV_BYTES + 1 });
    await act(() => result.current.loadFile(big));
    expect(result.current.fileError).toMatch(/1 MB/);

    const many = [header, ...Array.from({ length: 501 }, (_, i) => row(`t${i}@example.com`))].join('\n');
    await act(() => result.current.loadFile(new File([many], 'many.csv')));
    expect(result.current.fileError).toMatch(/limit is 500/);
  });

  it('keeps the preview when the existence precheck is unavailable', async () => {
    service.precheck.mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useTeacherBulkImport(), { wrapper });
    await act(() => result.current.loadFile(new File([[header, row('a@example.com')].join('\n')], 't.csv')));
    expect(result.current.validCount).toBe(1);
    expect(result.current.precheckWarning).toMatch(/Could not check/);
  });

  it('queues once, stores the batch, and reset clears it', async () => {
    service.queue.mockResolvedValue('B1');
    service.getStatus.mockResolvedValue({ batch_id: 'B1', status: 'processing', total_rows: 1, processed_rows: 0, success_count: 0, failed_count: 0, pending_count: 1, progress_percentage: 0, errors_count: 0 });
    const { result } = renderHook(() => useTeacherBulkImport(), { wrapper });
    await act(() => result.current.loadFile(new File([[header, row('a@example.com')].join('\n')], 't.csv')));
    act(() => result.current.startImport());
    await waitFor(() => expect(result.current.batchId).toBe('B1'));
    act(() => result.current.startImport());
    expect(service.queue).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('teacher-import:admin-1')).toBe('B1');
    expect(result.current.isProcessing).toBe(true);

    act(() => result.current.reset());
    expect(result.current.batchId).toBeNull();
    expect(result.current.rows).toBeNull();
    expect(sessionStorage.getItem('teacher-import:admin-1')).toBeNull();
  });

  it('shows failed rows with the admin\'s spreadsheet line numbers', async () => {
    service.queue.mockResolvedValue('B3');
    service.getStatus.mockResolvedValue({ batch_id: 'B3', status: 'completed', total_rows: 2, processed_rows: 2, success_count: 1, failed_count: 1, pending_count: 0, progress_percentage: 100, errors_count: 1 });
    // Worker row 2 = second sent teacher = spreadsheet line 4 (line 3 had an error and was not sent).
    service.getErrors.mockResolvedValue({ errors: [{ row: 2, email: 'c@example.com', error: 'Email already registered' }], total_errors: 1 });
    const { result } = renderHook(() => useTeacherBulkImport(), { wrapper });
    const csv = [header, row('a@example.com'), row('bad-email'), row('c@example.com')].join('\n');
    await act(() => result.current.loadFile(new File([csv], 't.csv')));
    act(() => result.current.startImport());
    await waitFor(() => expect(result.current.failures).toEqual([{ row: 4, email: 'c@example.com', error: 'Email already registered' }]));
    expect(JSON.parse(sessionStorage.getItem('teacher-import:admin-1:rows') ?? '[]')).toEqual([2, 4]);
  });

  it('stops waiting for teacher profiles after the time limit and reports how many are pending', async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      sessionStorage.setItem('teacher-import:admin-1', 'B6');
      service.getStatus.mockResolvedValue({ batch_id: 'B6', status: 'completed', total_rows: 5, processed_rows: 5, success_count: 5, failed_count: 0, pending_count: 0, progress_percentage: 100, errors_count: 0, profiles_ready: 2 });
      const { result, rerender } = renderHook(() => useTeacherBulkImport(), { wrapper });
      await waitFor(() => expect(result.current.isSyncingProfiles).toBe(true));
      expect(result.current.isFinished).toBe(false);

      now += PROFILE_SYNC_WAIT_MS + 1;
      rerender();
      expect(result.current.isSyncingProfiles).toBe(false);
      expect(result.current.isFinished).toBe(true);
      expect(result.current.profilesStillPending).toBe(3);
    } finally {
      clock.mockRestore();
    }
  });

  it('shows the server error when queueing fails', async () => {
    service.queue.mockRejectedValue(new Error('SSO_SERVICE not configured'));
    const { result } = renderHook(() => useTeacherBulkImport(), { wrapper });
    await act(() => result.current.loadFile(new File([[header, row('a@example.com')].join('\n')], 't.csv')));
    act(() => result.current.startImport());
    await waitFor(() => expect(result.current.queueError).toBe('SSO_SERVICE not configured'));
    expect(result.current.batchId).toBeNull();
  });
});
