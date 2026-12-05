import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const svc = vi.hoisted(() => ({
  getFilters: vi.fn(),
  getFacets: vi.fn(),
  listCandidates: vi.fn(),
  listCandidateIds: vi.fn(),
  bulkRegister: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/features/college-admin/api/eventLearnerPickerService', () => ({
  EVENT_LEARNER_PAGE_SIZE: 20,
  eventLearnerPickerService: svc,
}));
vi.mock('react-hot-toast', () => ({ default: toast }));

import { AddLearnersModal } from '../AddLearnersModal';

const learner = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: `Learner ${id}`, email: `${id}@x.test`, program_name: 'B.Tech CSE', department_name: 'CS', semester: null, section: null, is_registered: false, ...over,
});

function setup(props: { capacity?: number | null; registeredCount?: number } = {}) {
  const onClose = vi.fn();
  const onAdded = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  render(
    <AddLearnersModal
      event={{ id: 'E1', title: 'Tech Fest', capacity: props.capacity ?? null }}
      registeredCount={props.registeredCount ?? 0}
      onClose={onClose}
      onAdded={onAdded}
    />,
    { wrapper },
  );
  return { onClose, onAdded };
}

const addButton = () => screen.getByRole('button', { name: /^Add \d+ learners?$/ });

beforeEach(() => {
  vi.clearAllMocks();
  svc.getFilters.mockResolvedValue({
    departments: [{ id: 'D1', name: 'Computer Science' }],
    programs: [{ id: 'P1', name: 'B.Tech CSE', department_id: 'D1' }],
  });
  svc.getFacets.mockResolvedValue({ specializations: ['hr', 'Marketing'], semesters: [3, 5], sections: ['A'] });
  svc.listCandidates.mockResolvedValue({
    learners: [learner('L1'), learner('L2'), learner('L3', { is_registered: true })], total: 3, page: 1, page_size: 20,
  });
});

describe('AddLearnersModal', () => {
  it('is an accessible dialog that lists learners without typing', async () => {
    setup();
    expect(screen.getByRole('dialog', { name: 'Add Learners to Event' })).toBeInTheDocument();
    expect(await screen.findByText('Learner L1')).toBeInTheDocument();
    expect(screen.getByLabelText('Search learners')).toBeInTheDocument();
    expect(screen.getByLabelText('Department')).toBeInTheDocument();
    expect(screen.getByLabelText('Program')).toBeInTheDocument();
    expect(screen.getByLabelText('Specialization')).toBeInTheDocument();
    expect(screen.getByLabelText('Semester')).toBeInTheDocument();
    expect(screen.getByLabelText('Section')).toBeInTheDocument();
    expect(screen.queryByText('Type to search learners')).not.toBeInTheDocument();
  });

  it('shows already registered learners as checked, disabled and badged', async () => {
    setup();
    const row = (await screen.findByText('Learner L3')).closest('label') as HTMLElement;
    const box = within(row).getByRole('checkbox');
    expect(box).toBeChecked();
    expect(box).toBeDisabled();
    expect(within(row).getByText('Registered')).toBeInTheDocument();
  });

  it('offers departments and programs from the server', async () => {
    setup();
    expect(await screen.findByRole('option', { name: 'Computer Science' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Department'), { target: { value: 'D1' } });
    await waitFor(() => expect(svc.listCandidates).toHaveBeenLastCalledWith(
      expect.objectContaining({ departmentId: 'D1', programId: null }), 1,
    ));
  });

  it('offers specialization, semester and section options and filters the list', async () => {
    setup();
    expect(await screen.findByRole('option', { name: 'Marketing' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'All specializations' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Semester 5' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Specialization'), { target: { value: 'Marketing' } });
    fireEvent.change(screen.getByLabelText('Semester'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Section'), { target: { value: 'A' } });
    await waitFor(() => expect(svc.listCandidates).toHaveBeenLastCalledWith(
      expect.objectContaining({ specialization: 'Marketing', semester: 3, section: 'A' }), 1,
    ));
    fireEvent.change(screen.getByLabelText('Semester'), { target: { value: '' } });
    expect(screen.getByLabelText('Section')).toHaveValue('');
  });

  it('shows semester and section in the learner row', async () => {
    svc.listCandidates.mockResolvedValue({ learners: [learner('L1', { semester: 3, section: 'A' })], total: 1, page: 1, page_size: 20 });
    setup();
    expect(await screen.findByText('B.Tech CSE · CS · Sem 3 · Section A')).toBeInTheDocument();
  });

  it('disables Add until something is selected, then adds, toasts and closes', async () => {
    svc.bulkRegister.mockResolvedValue({ added: 2, already_registered: 0, remaining_capacity: null });
    const { onAdded, onClose } = setup();
    await screen.findByText('Learner L1');
    expect(addButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /Learner L1/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Learner L2/ }));
    expect(addButton()).toHaveTextContent('Add 2 learners');
    fireEvent.click(addButton());
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith('E1'));
    expect(svc.bulkRegister).toHaveBeenCalledWith('E1', ['L1', 'L2']);
    expect(toast.success).toHaveBeenCalledWith('Added 2 learners to Tech Fest');
    expect(onClose).toHaveBeenCalled();
  });

  it('select all selects every matching learner across pages', async () => {
    svc.listCandidateIds.mockResolvedValue(['L1', 'L2', 'L4', 'L5']);
    setup();
    await screen.findByText('Learner L1');
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(await screen.findByText(/4 learners selected/)).toBeInTheDocument();
    expect(addButton()).toHaveTextContent('Add 4 learners');
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.getByText(/0 learners selected/)).toBeInTheDocument();
  });

  it('blocks a selection larger than the seats left with a clear message', async () => {
    setup({ capacity: 10, registeredCount: 9 });
    await screen.findByText('Learner L1');
    expect(screen.getByText(/1 seat left/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Learner L1/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Learner L2/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('Only 1 seat left for this event. You selected 2 learners.');
    expect(addButton()).toBeDisabled();
  });

  it('keeps the modal open and shows the server message when the add fails', async () => {
    svc.bulkRegister.mockImplementation(async () => { throw new Error('Only 0 seats left for this event. You selected 1 learners.'); });
    const { onAdded, onClose } = setup();
    await screen.findByText('Learner L1');
    fireEvent.click(screen.getByRole('checkbox', { name: /Learner L1/ }));
    fireEvent.click(addButton());
    expect(await screen.findByText(/Only 0 seats left/)).toBeInTheDocument();
    expect(onAdded).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows an empty state', async () => {
    svc.listCandidates.mockResolvedValue({ learners: [], total: 0, page: 1, page_size: 20 });
    setup();
    expect(await screen.findByText('No learners match these filters')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select all' })).toBeDisabled();
  });

  it('shows an error state with Retry', async () => {
    svc.listCandidates.mockRejectedValueOnce(new Error('Could not load learners.'));
    setup();
    expect(await screen.findByText('Could not load learners.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Learner L1')).toBeInTheDocument();
  });

  it('paginates', async () => {
    svc.listCandidates.mockResolvedValue({ learners: [learner('L1')], total: 45, page: 1, page_size: 20 });
    setup();
    expect(await screen.findByText('Page 1 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(svc.listCandidates).toHaveBeenLastCalledWith(expect.anything(), 2));
  });

  it('closes with Escape and the close button', async () => {
    const { onClose } = setup();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
