import { useEffect, useId, type FC } from 'react';
import toast from 'react-hot-toast';
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { Button } from '@/shared/ui/ButtonNew';
import { Pagination, PaginationContent, PaginationItem } from '@/shared/ui/Pagination';
import { useEventLearnerPicker } from '../hooks/useEventLearnerPicker';

interface AddLearnersModalProps {
  event: { id: string; title: string; capacity?: number | null };
  /** Learners already registered for the event. */
  registeredCount: number;
  onClose: () => void;
  /** Called after learners were added, so the caller can reload registrations and counts. */
  onAdded: (eventId: string) => void;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

const fieldClass =
  'w-full rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500';

interface FilterSelectProps {
  label: string;
  /** Text of the first option, which clears the filter. */
  allLabel: string;
  value: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (value: string | null) => void;
}

/** Labelled filter dropdown; choosing the first option clears the filter (null). */
const FilterSelect: FC<FilterSelectProps> = ({ label, allLabel, value, options, onChange }) => {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-gray-600">{label}</label>
      <select id={id} className={fieldClass} value={value} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{allLabel}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
};

export const AddLearnersModal: FC<AddLearnersModalProps> =({ event, registeredCount, onClose, onAdded }) => {
  const ids = { title: useId(), search: useId() };
  const picker = useEventLearnerPicker({ eventId: event.id, capacity: event.capacity, registeredCount });
  const { selectedCount, seatsLeft, isAdding } = picker;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isAdding) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, isAdding]);

  const handleAdd = async () => {
    if (selectedCount === 0 || picker.overCapacity) return;
    try {
      const result = await picker.addSelected();
      toast.success(`Added ${plural(result.added, 'learner')} to ${event.title}`);
      onAdded(event.id);
      onClose();
    } catch {
      // The message is shown inline (picker.addError); refresh so the list reflects the latest state.
      picker.refreshList();
    }
  };

  const listBody = () => {
    if (picker.isLoading) {
      return (
        <div className="p-8 text-center" role="status">
          <div className="mx-auto mb-2 h-6 w-6 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" aria-hidden="true" />
          <p className="text-sm text-gray-500">Loading learners...</p>
        </div>
      );
    }
    if (picker.listError) {
      return (
        <div className="p-8 text-center" role="alert">
          <p className="text-sm text-red-600">{picker.listError}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={picker.retryList}>Retry</Button>
        </div>
      );
    }
    if (picker.learners.length === 0) {
      return (
        <div className="p-8 text-center">
          <MagnifyingGlassIcon className="mx-auto mb-3 h-10 w-10 text-gray-300" aria-hidden="true" />
          <p className="text-gray-500">No learners match these filters</p>
          <p className="mt-1 text-sm text-gray-400">Try a different search or filter</p>
        </div>
      );
    }
    return (
      <ul className="divide-y divide-gray-100" aria-label="Learners">
        {picker.learners.map((learner) => {
          const checked = learner.is_registered || picker.selected.has(learner.id);
          const detail = [
            learner.program_name,
            learner.department_name,
            learner.semester ? `Sem ${learner.semester}` : null,
            learner.section ? `Section ${learner.section}` : null,
          ].filter(Boolean).join(' · ');
          return (
            <li key={learner.id}>
              <label
                className={`flex items-center gap-3 p-3 transition ${learner.is_registered ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-blue-50'}`}
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                  checked={checked}
                  disabled={learner.is_registered}
                  onChange={() => picker.toggle(learner.id)}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-gray-900">{learner.name || 'Unknown'}</span>
                  <span className="block truncate text-xs text-gray-500">{learner.email}</span>
                  {detail && <span className="block truncate text-xs text-gray-400">{detail}</span>}
                </span>
                {learner.is_registered && (
                  <span className="shrink-0 rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-700">Registered</span>
                )}
              </label>
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={ids.title}
        className="flex h-[100dvh] w-full flex-col overflow-hidden bg-white shadow-xl sm:h-auto sm:max-h-[90vh] sm:max-w-2xl sm:rounded-xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b bg-gradient-to-r from-blue-50 to-indigo-50 p-4">
          <div className="min-w-0">
            <h2 id={ids.title} className="text-lg font-semibold text-gray-900">Add Learners to Event</h2>
            <p className="truncate text-sm text-gray-500">{event.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isAdding}
            aria-label="Close"
            className="rounded-lg p-2 transition hover:bg-white/50 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
          >
            <XMarkIcon className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="sm:col-span-2 lg:col-span-3">
            <label htmlFor={ids.search} className="sr-only">Search learners</label>
            <div className="relative">
              <MagnifyingGlassIcon className="absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400" aria-hidden="true" />
              <input
                id={ids.search}
                type="search"
                placeholder="Search by name or email..."
                value={picker.searchInput}
                onChange={(e) => picker.setSearchInput(e.target.value)}
                className={`${fieldClass} pl-10`}
                autoFocus
              />
            </div>
          </div>
          <FilterSelect
            label="Department"
            allLabel="All departments"
            value={picker.departmentId ?? ''}
            options={picker.departments.map((d) => ({ value: d.id, label: d.name }))}
            onChange={picker.setDepartmentId}
          />
          <FilterSelect
            label="Program"
            allLabel="All programs"
            value={picker.programId ?? ''}
            options={picker.programs.map((p) => ({ value: p.id, label: p.name }))}
            onChange={picker.setProgramId}
          />
          <FilterSelect
            label="Specialization"
            allLabel="All specializations"
            value={picker.specialization ?? ''}
            options={picker.specializations.map((v) => ({ value: v, label: v }))}
            onChange={picker.setSpecialization}
          />
          <FilterSelect
            label="Semester"
            allLabel="All semesters"
            value={picker.semester === null ? '' : String(picker.semester)}
            options={picker.semesters.map((n) => ({ value: String(n), label: `Semester ${n}` }))}
            onChange={(value) => picker.setSemester(value ? Number(value) : null)}
          />
          <FilterSelect
            label="Section"
            allLabel="All sections"
            value={picker.section ?? ''}
            options={picker.sections.map((v) => ({ value: v, label: v }))}
            onChange={picker.setSection}
          />
          {picker.filtersError && <p className="text-xs text-red-600 sm:col-span-2 lg:col-span-3" role="alert">{picker.filtersError}</p>}
          {picker.facetsError && <p className="text-xs text-red-600 sm:col-span-2 lg:col-span-3" role="alert">{picker.facetsError}</p>}
        </div>

        {/* Selection toolbar */}
        <div className="flex flex-col gap-2 border-b bg-gray-50 px-4 py-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-gray-500">{plural(picker.total, 'learner')} found</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={picker.selectAll}
              disabled={picker.isSelectingAll || picker.total === 0 || isAdding}
            >
              {picker.isSelectingAll ? 'Selecting...' : 'Select all'}
            </Button>
            {selectedCount > 0 && (
              <Button variant="ghost" size="sm" onClick={picker.clearSelection} disabled={isAdding}>Clear selection</Button>
            )}
          </div>
          {picker.selectAllError && <p className="text-xs text-red-600" role="alert">{picker.selectAllError}</p>}
        </div>

        {/* List */}
        <div className="min-h-0 flex-1 overflow-y-auto sm:max-h-[360px]" aria-busy={picker.isFetching}>
          {listBody()}
        </div>

        {/* Pagination */}
        {picker.totalPages > 1 && !picker.listError && (
          <Pagination className="border-t py-2">
            <PaginationContent>
              <PaginationItem>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="Previous page"
                  onClick={() => picker.setPage(picker.page - 1)}
                  disabled={picker.page <= 1 || picker.isFetching}
                >
                  Previous
                </Button>
              </PaginationItem>
              <PaginationItem>
                <span className="px-2 text-sm text-gray-600" aria-live="polite">Page {picker.page} of {picker.totalPages}</span>
              </PaginationItem>
              <PaginationItem>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="Next page"
                  onClick={() => picker.setPage(picker.page + 1)}
                  disabled={picker.page >= picker.totalPages || picker.isFetching}
                >
                  Next
                </Button>
              </PaginationItem>
            </PaginationContent>
          </Pagination>
        )}

        {/* Footer */}
        <div className="flex flex-col gap-3 border-t bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm" aria-live="polite">
            <p className="font-medium text-gray-700">
              {plural(selectedCount, 'learner')} selected
              {seatsLeft !== null && <span className="font-normal text-gray-500"> · {plural(seatsLeft, 'seat')} left</span>}
            </p>
            {picker.overCapacity && seatsLeft !== null && (
              <p className="text-red-600" role="alert">
                Only {plural(seatsLeft, 'seat')} left for this event. You selected {plural(selectedCount, 'learner')}.
              </p>
            )}
            {picker.addError && <p className="text-red-600" role="alert">{picker.addError}</p>}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <button
              type="button"
              onClick={onClose}
              disabled={isAdding}
              className="rounded-lg bg-gray-100 px-4 py-2 text-sm text-gray-700 transition hover:bg-gray-200 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleAdd}
              disabled={selectedCount === 0 || picker.overCapacity || isAdding}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isAdding ? 'Adding...' : `Add ${plural(selectedCount, 'learner')}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AddLearnersModal;
