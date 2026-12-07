import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  apiPost: vi.fn(),
  deleteRegistration: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: m.apiPost }));
vi.mock('react-hot-toast', () => ({ default: m.toast }));
vi.mock('@/features/college-admin', () => ({
  collegeEventRegistrationsService: { deleteRegistration: m.deleteRegistration },
}));

import { REGISTRATIONS_PAGE_SIZE, useRegistrations } from '../useRegistrations';

const reg = (id: string) => ({ id, registered_at: '2026-12-05T09:13:00Z', attended: false, learner: { name: id, email: `${id}@x.test` } });
const page = (ids: string[], total: number) => ({ data: { registrations: ids.map(reg), total } });
const event = { id: 'E1', title: 'Tech Fest' } as Parameters<ReturnType<typeof useRegistrations>['exportAttendeesCSV']>[0];

beforeEach(() => vi.clearAllMocks());

describe('useRegistrations', () => {
  it('loads one page with the total', async () => {
    m.apiPost.mockResolvedValue(page(['R21', 'R22'], 45));
    const { result } = renderHook(() => useRegistrations(vi.fn()));
    await act(() => result.current.loadRegistrations('E1', 2));
    expect(m.apiPost).toHaveBeenCalledWith('/college-admin/events', {
      action: 'get-event-registrations', event_id: 'E1', page: 2, page_size: REGISTRATIONS_PAGE_SIZE,
    });
    expect(result.current.registrations.map((r) => r.id)).toEqual(['R21', 'R22']);
    expect(result.current.total).toBe(45);
    expect(result.current.page).toBe(2);
    expect(result.current.totalPages).toBe(3);
  });

  it('moves to the last page when the requested one is now empty', async () => {
    m.apiPost.mockResolvedValueOnce(page([], 40)).mockResolvedValueOnce(page(['R40'], 40));
    const { result } = renderHook(() => useRegistrations(vi.fn()));
    await act(() => result.current.loadRegistrations('E1', 3));
    expect(m.apiPost).toHaveBeenLastCalledWith('/college-admin/events', expect.objectContaining({ page: 2 }));
    expect(result.current.page).toBe(2);
    expect(result.current.registrations.map((r) => r.id)).toEqual(['R40']);
  });

  it('reloads the current page and counts after a removal', async () => {
    m.deleteRegistration.mockResolvedValue(undefined);
    m.apiPost.mockResolvedValue(page(['R21'], 21));
    const onCountsChange = vi.fn();
    const { result } = renderHook(() => useRegistrations(onCountsChange));
    await act(() => result.current.loadRegistrations('E1', 2));
    await act(async () => { await result.current.removeRegistration('R21', 'E1'); });
    expect(m.deleteRegistration).toHaveBeenCalledWith('R21');
    expect(m.apiPost).toHaveBeenLastCalledWith('/college-admin/events', expect.objectContaining({ event_id: 'E1', page: 2 }));
    expect(onCountsChange).toHaveBeenCalled();
  });

  it('exports every registration, not only the visible page', async () => {
    const csv: string[] = [];
    vi.stubGlobal('Blob', class { constructor(parts: string[]) { csv.push(parts.join('')); } });
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const first = Array.from({ length: 1000 }, (_, i) => `R${i}`);
    m.apiPost.mockResolvedValueOnce(page(first, 1001)).mockResolvedValueOnce(page(['R1000'], 1001));
    const { result } = renderHook(() => useRegistrations(vi.fn()));
    await act(() => result.current.exportAttendeesCSV(event));
    expect(m.apiPost.mock.calls.map(([, body]) => [body.page, body.page_size])).toEqual([[1, 1000], [2, 1000]]);
    expect(csv[0].split('\n')).toHaveLength(1002); // header + 1001 rows
    expect(click).toHaveBeenCalled();
    click.mockRestore();
    vi.unstubAllGlobals();
  });

  it('reports an export failure without downloading', async () => {
    m.apiPost.mockImplementationOnce(async () => { throw new Error('offline'); });
    const { result } = renderHook(() => useRegistrations(vi.fn()));
    await act(() => result.current.exportAttendeesCSV(event));
    expect(m.toast.error).toHaveBeenCalledWith('Failed to export registrations');
  });
});
