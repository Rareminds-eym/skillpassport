import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  EVENT_LEARNER_PAGE_SIZE,
  eventLearnerPickerService,
  type EventLearnerQuery,
} from '@/features/college-admin/api/eventLearnerPickerService';

export const SEARCH_DEBOUNCE_MS = 300;

interface Options {
  eventId: string;
  /** Event capacity; null/undefined means unlimited. */
  capacity?: number | null;
  /** Learners already registered for the event. */
  registeredCount: number;
}

/** Error message from an API error, or a generic fallback. */
export function errorMessage(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * State for the "Add Learners" modal: filters, debounced search, server-side
 * pagination, a selection that survives page/filter changes, "Select all" and bulk add.
 */
export function useEventLearnerPicker({ eventId, capacity, registeredCount }: Options) {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [departmentId, setDepartmentIdState] = useState<string | null>(null);
  const [programId, setProgramIdState] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());

  // Debounce typing; a new search always starts from page 1.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const filtersQuery = useQuery({
    queryKey: ['college-event-learner-filters'],
    queryFn: () => eventLearnerPickerService.getFilters(),
    staleTime: 5 * 60 * 1000,
  });

  const departments = filtersQuery.data?.departments ?? [];
  const programs = useMemo(() => {
    const all = filtersQuery.data?.programs ?? [];
    return departmentId ? all.filter((p) => p.department_id === departmentId) : all;
  }, [filtersQuery.data, departmentId]);

  const setDepartmentId = useCallback((id: string | null) => {
    setDepartmentIdState(id);
    // Keep the chosen program only when it belongs to the new department.
    setProgramIdState((current) => {
      if (!current || !id) return current;
      const program = filtersQuery.data?.programs.find((p) => p.id === current);
      return program?.department_id === id ? current : null;
    });
    setPage(1);
  }, [filtersQuery.data]);

  const setProgramId = useCallback((id: string | null) => {
    setProgramIdState(id);
    setPage(1);
  }, []);

  const query: EventLearnerQuery = useMemo(
    () => ({ eventId, search, departmentId, programId }),
    [eventId, search, departmentId, programId],
  );

  const listQuery = useQuery({
    queryKey: ['college-event-candidates', eventId, page, search, departmentId, programId],
    queryFn: () => eventLearnerPickerService.listCandidates(query, page),
    placeholderData: keepPreviousData,
  });

  const total = listQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / EVENT_LEARNER_PAGE_SIZE));

  const addMutation = useMutation({
    mutationFn: () => eventLearnerPickerService.bulkRegister(eventId, [...selected]),
  });
  // A previous add error (e.g. "Only 2 seats left") is stale once the selection changes.
  const { reset: resetAddError } = addMutation;

  const toggle = useCallback((learnerId: string) => {
    resetAddError();
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(learnerId)) next.delete(learnerId);
      else next.add(learnerId);
      return next;
    });
  }, [resetAddError]);

  const clearSelection = useCallback(() => {
    resetAddError();
    setSelected(new Set());
  }, [resetAddError]);

  const selectAllMutation = useMutation({
    mutationFn: () => eventLearnerPickerService.listCandidateIds(query),
    onSuccess: (ids) => {
      resetAddError();
      setSelected((prev) => new Set([...prev, ...ids]));
    },
  });

  const seatsLeft = capacity === null || capacity === undefined ? null : Math.max(capacity - registeredCount, 0);
  const selectedCount = selected.size;
  const overCapacity = seatsLeft !== null && selectedCount > seatsLeft;

  return {
    // filters
    searchInput,
    setSearchInput,
    departmentId,
    setDepartmentId,
    programId,
    setProgramId,
    departments,
    programs,
    filtersError: filtersQuery.isError ? errorMessage(filtersQuery.error, 'Could not load departments and programs.') : null,
    // list
    learners: listQuery.data?.learners ?? [],
    total,
    page,
    totalPages,
    setPage,
    isLoading: listQuery.isPending,
    isFetching: listQuery.isFetching,
    listError: listQuery.isError ? errorMessage(listQuery.error, 'Could not load learners.') : null,
    retryList: () => { void listQuery.refetch(); },
    // selection
    selected,
    selectedCount,
    toggle,
    clearSelection,
    selectAll: () => selectAllMutation.mutate(),
    isSelectingAll: selectAllMutation.isPending,
    selectAllError: selectAllMutation.isError ? errorMessage(selectAllMutation.error) : null,
    // capacity + add
    seatsLeft,
    overCapacity,
    addSelected: addMutation.mutateAsync,
    isAdding: addMutation.isPending,
    addError: addMutation.isError ? errorMessage(addMutation.error) : null,
    refreshList: () => { void listQuery.refetch(); },
  };
}

export type EventLearnerPickerState = ReturnType<typeof useEventLearnerPicker>;
