import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import AllocationConfigurationModal from '../AllocationConfigurationModal';

describe('AllocationConfigurationModal overlap validation', () => {
  const learner = {
    id: 1,
    name: 'john',
    rollNo: 'roll-2345',
    department: 'MCA',
    semester: 1,
    cgpa: 8.5,
    atRisk: false,
    email: 'john@college.edu',
    batch: '2026',
  };

  const mentor = {
    id: 10,
    name: 'Seema Kr',
    email: 'seema@college.edu',
    department: 'Computer Science & Engineering',
    designation: 'Faculty',
    allocations: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('allows allocating dates that overlap a period with zero active learners', () => {
    const onAllocate = vi.fn();
    const today = new Date();
    const nextMonth = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const emptyPeriodStart = today.toISOString().split('T')[0];
    const emptyPeriodEnd = nextMonth.toISOString().split('T')[0];

    render(
      <AllocationConfigurationModal
        selectedlearners={[learner]}
        selectedMentor={mentor}
        onClose={vi.fn()}
        onBack={vi.fn()}
        onAllocate={onAllocate}
        getMentorCurrentLoad={() => 0}
        getMentorActiveAllocations={() => []}
        allAllocations={[
          {
            id: 99,
            mentorId: 10,
            learners: [],
            allocationPeriod: {
              startDate: emptyPeriodStart,
              endDate: emptyPeriodEnd,
            },
            capacity: 15,
            officeLocation: 'CS Block',
            availableHours: 'Mon 3pm',
            status: 'available',
            createdAt: emptyPeriodStart,
            createdBy: 'admin',
            academicYear: '2026-2027',
            semester: 'All',
          },
        ]}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText('e.g., CS Block, Room 301'), {
      target: { value: 'CS Block' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g., Mon-Fri 10:00-12:00, 14:00-16:00'), {
      target: { value: 'Mon 3pm' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Complete Allocation/i }));

    expect(screen.queryByText(/overlaps with an existing allocation/i)).not.toBeInTheDocument();
    expect(onAllocate).toHaveBeenCalledTimes(1);
  });

  it('blocks allocating dates that overlap an active allocation with assigned learners', () => {
    const onAllocate = vi.fn();
    const today = new Date();
    const nextMonth = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const activeStart = today.toISOString().split('T')[0];
    const activeEnd = nextMonth.toISOString().split('T')[0];

    render(
      <AllocationConfigurationModal
        selectedlearners={[learner]}
        selectedMentor={mentor}
        onClose={vi.fn()}
        onBack={vi.fn()}
        onAllocate={onAllocate}
        getMentorCurrentLoad={() => 1}
        getMentorActiveAllocations={() => []}
        allAllocations={[
          {
            id: 100,
            mentorId: 10,
            learners: [{ ...learner, id: 2, name: 'alice' }],
            allocationPeriod: {
              startDate: activeStart,
              endDate: activeEnd,
            },
            capacity: 15,
            officeLocation: 'CS Block',
            availableHours: 'Mon 3pm',
            status: 'active',
            createdAt: activeStart,
            createdBy: 'admin',
            academicYear: '2026-2027',
            semester: 'All',
          },
        ]}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText('e.g., CS Block, Room 301'), {
      target: { value: 'CS Block' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g., Mon-Fri 10:00-12:00, 14:00-16:00'), {
      target: { value: 'Mon 3pm' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Complete Allocation/i }));

    expect(screen.getByText(/overlaps with an existing allocation/i)).toBeInTheDocument();
    expect(onAllocate).not.toHaveBeenCalled();
  });

  it('shows warning immediately and disables allocation when a past date is selected', () => {
    const onAllocate = vi.fn();

    render(
      <AllocationConfigurationModal
        selectedlearners={[learner]}
        selectedMentor={mentor}
        onClose={vi.fn()}
        onBack={vi.fn()}
        onAllocate={onAllocate}
        getMentorCurrentLoad={() => 0}
        getMentorActiveAllocations={() => []}
        allAllocations={[]}
      />,
    );

    const startInput = screen.getByLabelText(/Start Date/i) as HTMLInputElement;
    const endInput = screen.getByLabelText(/End Date/i) as HTMLInputElement;
    expect(startInput.min).toBeTruthy();
    expect(endInput.min).toBeTruthy();

    fireEvent.change(startInput, { target: { value: '2025-01-05' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/Start date cannot be in the past/i);

    const submitButton = screen.getByRole('button', { name: /Complete Allocation/i });
    expect(submitButton).toBeDisabled();
    fireEvent.click(submitButton);
    expect(onAllocate).not.toHaveBeenCalled();

    const futureStart = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    fireEvent.change(startInput, { target: { value: futureStart } });
    fireEvent.change(endInput, { target: { value: '2025-04-03' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/End date cannot be in the past/i);
    expect(submitButton).toBeDisabled();
  });
});
