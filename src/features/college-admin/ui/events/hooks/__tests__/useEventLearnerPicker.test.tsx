import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const svc = vi.hoisted(() => ({
  getFilters: vi.fn(),
  listCandidates: vi.fn(),
  listCandidateIds: vi.fn(),
  bulkRegister: vi.fn(),
}));
vi.mock('@/features/college-admin/api/eventLearnerPickerService', () => ({
  EVENT_LEARNER_PAGE_SIZE: 20,
  eventLearnerPickerService: svc,
}));

import { useEventLearnerPicker } from '../useEventLearnerPicker';

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const filters = {
  departments: [{ id: 'D1', name: 'CS' }, { id: 'D2', name: 'Mech' }],
  programs: [{ id: 'P1', name: 'B.Tech CSE', department_id: 'D1' }, { id: 'P2', name: 'B.Tech ME', department_id: 'D2' }],
};
const pageOf = (ids: string[], total = 45) => ({
  learners: ids.map((id) => ({ id, name: id, email: `${id}@x.test`, program_name: null, department_name: null, is_registered: false })),
  total, page: 1, page_size: 20,
});

const render = (capacity: number | null = null, registeredCount = 0) =>
  renderHook(() => useEventLearnerPicker({ eventId: 'E1', capacity, registeredCount }), { wrapper });

beforeEach(() => {
  vi.clearAllMocks();
  svc.getFilters.mockResolvedValue(filters);
  svc.listCandidates.mockResolvedValue(pageOf(['L1', 'L2']));
});

describe('useEventLearnerPicker', () => {
  it('loads the first page without any search (all learners)', async () => {
    const { result } = render();
    await waitFor(() => expect(result.current.learners).toHaveLength(2));
    expect(svc.listCandidates).toHaveBeenCalledWith({ eventId: 'E1', search: '', departmentId: null, programId: null }, 1);
    expect(result.current.totalPages).toBe(3);
  });

  it('keeps the selection across pages and toggles items', async () => {
    const { result } = render();
    await waitFor(() => expect(result.current.learners).toHaveLength(2));
    act(() => result.current.toggle('L1'));
    act(() => result.current.setPage(2));
    act(() => result.current.toggle('L9'));
    expect([...result.current.selected]).toEqual(['L1', 'L9']);
    act(() => result.current.toggle('L1'));
    expect(result.current.selectedCount).toBe(1);
    act(() => result.current.clearSelection());
    expect(result.current.selectedCount).toBe(0);
  });

  it('narrows programs to the chosen department, resets page and drops a program from another department', async () => {
    const { result } = render();
    await waitFor(() => expect(result.current.departments).toHaveLength(2));
    act(() => result.current.setProgramId('P2'));
    act(() => result.current.setPage(3));
    act(() => result.current.setDepartmentId('D1'));
    expect(result.current.programs.map((p) => p.id)).toEqual(['P1']);
    expect(result.current.programId).toBeNull();
    expect(result.current.page).toBe(1);
    await waitFor(() => expect(svc.listCandidates).toHaveBeenLastCalledWith(
      { eventId: 'E1', search: '', departmentId: 'D1', programId: null }, 1,
    ));
  });

  it('debounces search and restarts from page 1', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result } = render();
      act(() => result.current.setPage(2));
      act(() => result.current.setSearchInput('  riya '));
      expect(svc.listCandidates).not.toHaveBeenCalledWith(expect.objectContaining({ search: 'riya' }), expect.anything());
      await act(async () => { vi.advanceTimersByTime(300); });
      expect(result.current.page).toBe(1);
      await waitFor(() => expect(svc.listCandidates).toHaveBeenLastCalledWith(
        { eventId: 'E1', search: 'riya', departmentId: null, programId: null }, 1,
      ));
    } finally {
      vi.useRealTimers();
    }
  });

  it('select all merges every matching id for the current filters', async () => {
    svc.listCandidateIds.mockResolvedValue(['L2', 'L3', 'L4']);
    const { result } = render();
    await waitFor(() => expect(result.current.departments).toHaveLength(2));
    act(() => result.current.setDepartmentId('D1'));
    act(() => result.current.toggle('L1'));
    act(() => result.current.selectAll());
    await waitFor(() => expect(result.current.selectedCount).toBe(4));
    expect(svc.listCandidateIds).toHaveBeenCalledWith({ eventId: 'E1', search: '', departmentId: 'D1', programId: null });
  });

  it('reports a select-all error (e.g. too many learners)', async () => {
    svc.listCandidateIds.mockRejectedValue(new Error('More than 2000 learners match. Narrow the list with filters.'));
    const { result } = render();
    act(() => result.current.selectAll());
    await waitFor(() => expect(result.current.selectAllError).toMatch(/More than 2000/));
  });

  it('computes seats left and over-capacity', async () => {
    const { result } = render(10, 7);
    expect(result.current.seatsLeft).toBe(3);
    act(() => { ['A', 'B', 'C', 'D'].forEach((id) => result.current.toggle(id)); });
    expect(result.current.overCapacity).toBe(true);
    const unlimited = render(null, 50);
    expect(unlimited.result.current.seatsLeft).toBeNull();
    expect(unlimited.result.current.overCapacity).toBe(false);
  });

  it('adds the selected learners in one request and surfaces server errors', async () => {
    svc.bulkRegister.mockResolvedValueOnce({ added: 2, already_registered: 0, remaining_capacity: null });
    const { result } = render();
    act(() => { result.current.toggle('L1'); result.current.toggle('L2'); });
    await act(async () => { await result.current.addSelected(); });
    expect(svc.bulkRegister).toHaveBeenCalledWith('E1', ['L1', 'L2']);

    svc.bulkRegister.mockRejectedValueOnce(new Error('Only 1 seat left for this event. You selected 2 learners.'));
    await act(async () => { await result.current.addSelected().catch(() => undefined); });
    await waitFor(() => expect(result.current.addError).toMatch(/Only 1 seat left/));

    // Changing the selection clears the stale error.
    act(() => result.current.toggle('L2'));
    await waitFor(() => expect(result.current.addError).toBeNull());
  });

  it('exposes list errors with a retry', async () => {
    svc.listCandidates.mockRejectedValueOnce(new Error('boom'));
    const { result } = render();
    await waitFor(() => expect(result.current.listError).toBe('boom'));
    svc.listCandidates.mockResolvedValueOnce(pageOf(['L1'], 1));
    act(() => result.current.retryList());
    await waitFor(() => expect(result.current.listError).toBeNull());
  });
});
