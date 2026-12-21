import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface ModalProps {
  event: { id: string };
  registeredCount: number;
  onClose: () => void;
  onAdded: (eventId: string) => void;
}

const modal = vi.hoisted(() => ({ props: null as null | ModalProps }));
vi.mock('../AddLearnersModal', () => ({
  AddLearnersModal: (props: ModalProps) => {
    modal.props = props;
    return (
      <div role="dialog" aria-label="Add Learners to Event">
        <button onClick={() => props.onAdded(props.event.id)}>simulate added</button>
        <button onClick={props.onClose}>simulate close</button>
      </div>
    );
  },
}));

import { RegistrationsTab } from '../RegistrationsTab';

type TabProps = Parameters<typeof RegistrationsTab>[0];

const event = {
  id: 'E1', title: 'Tech Fest', status: 'published', event_type: 'seminar', start_date: '2026-12-10T10:00:00Z',
  end_date: '2026-12-10T12:00:00Z', capacity: 50,
} as unknown as NonNullable<TabProps['selectedEvent']>;
const registrations = [
  { id: 'R1', event_id: 'E1', learner_id: 'L1', registered_at: '2026-12-01T10:00:00Z', attended: false, learner: { name: 'Aditya', email: 'a@x.test' } },
] as unknown as TabProps['registrations'];

function setup(paging: { total?: number; page?: number; totalPages?: number } = {}) {
  const onLearnersAdded = vi.fn();
  const onPageChange = vi.fn();
  render(
    <RegistrationsTab
      events={[event]}
      registrations={registrations}
      loading={false}
      total={paging.total ?? 1}
      page={paging.page ?? 1}
      totalPages={paging.totalPages ?? 1}
      onPageChange={onPageChange}
      collegeId="C1"
      selectedEvent={event}
      eventRegCounts={{ E1: 1 }}
      onSelectEvent={vi.fn()}
      onLearnersAdded={onLearnersAdded}
      onRemoveRegistration={vi.fn()}
      onMarkAttendance={vi.fn()}
      onExportCSV={vi.fn()}
    />,
  );
  return { onLearnersAdded, onPageChange };
}

beforeEach(() => { modal.props = null; });

describe('RegistrationsTab', () => {
  it('opens the Add Learners modal for the selected event with the registered count', () => {
    setup();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add Learner/ }));
    expect(screen.getByRole('dialog', { name: 'Add Learners to Event' })).toBeInTheDocument();
    expect(modal.props?.event).toBe(event);
    expect(modal.props?.registeredCount).toBe(1);
  });

  it('uses the total across all pages for the count and the seats left', () => {
    setup({ total: 45, page: 1, totalPages: 3 });
    expect(screen.getByText(/45 registrations/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add Learner/ }));
    expect(modal.props?.registeredCount).toBe(45);
  });

  it('pages through registrations', () => {
    const { onPageChange } = setup({ total: 45, page: 2, totalPages: 3 });
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(onPageChange).toHaveBeenLastCalledWith(3);
    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(onPageChange).toHaveBeenLastCalledWith(1);
  });

  it('shows the full event name on hover (title) for long names', () => {
    setup();
    for (const heading of screen.getAllByRole('heading', { name: 'Tech Fest' })) {
      expect(heading).toHaveAttribute('title', 'Tech Fest');
    }
  });

  it('hides pagination when everything fits on one page', () => {
    setup();
    expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
  });

  it('reports added learners and closes the modal', () => {
    const { onLearnersAdded } = setup();
    fireEvent.click(screen.getByRole('button', { name: /Add Learner/ }));
    fireEvent.click(screen.getByRole('button', { name: 'simulate added' }));
    expect(onLearnersAdded).toHaveBeenCalledWith('E1');
    fireEvent.click(screen.getByRole('button', { name: 'simulate close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
