import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  useUser: vi.fn(),
  useEducatorSchool: vi.fn(),
  useMentorAllocation: vi.fn(),
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mocks.navigate,
  };
});

vi.mock('@/shared/model/authStore', () => ({
  useUser: mocks.useUser,
}));

vi.mock('@/features/educator/model/useEducatorSchool', () => ({
  useEducatorSchool: mocks.useEducatorSchool,
}));

vi.mock('@/features/college-admin/model/useMentorAllocation', () => ({
  useMentorAllocation: mocks.useMentorAllocation,
}));

vi.mock('@/features/analytics', () => ({
  KPICard: ({ title, value }: { title: string; value: number | string }) => (
    <div>
      {title}: {value}
    </div>
  ),
}));

vi.mock('@/features/college-admin', () => ({
  MentorResponseModal: () => null,
}));

import MyMentees from '../MyMentees';

describe('MyMentees page', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.useUser.mockReturnValue({
      id: 'educator-user-1',
      email: 'seema@college.edu',
      role: 'college_educator',
    });

    mocks.useEducatorSchool.mockReturnValue({
      school: null,
      college: { id: 'college-1', name: 'Law College' },
      educatorType: 'college',
      educatorRole: 'lecturer',
      assignedClassIds: [],
      loading: false,
      error: null,
    });

    mocks.useMentorAllocation.mockReturnValue({
      mentors: [
        {
          id: 'lecturer-1',
          user_id: 'educator-user-1',
          first_name: 'Seema',
          last_name: 'Kr',
          email: 'seema@college.edu',
          department: 'Computer Science & Engineering',
          designation: 'Faculty',
          allocations: [
            {
              id: 'period-upcoming',
              mentor_id: 'lecturer-1',
              status: 'active',
              assigned_date: '2026-12-04',
              created_at: '2026-12-04T00:00:00Z',
              period: {
                id: 'period-upcoming',
                college_id: 'college-1',
                name: 'Mentoring Period 2027',
                academic_year: '2026-2027',
                start_date: '2099-08-07',
                end_date: '2099-09-07',
                default_mentor_capacity: 15,
                default_office_location: 'cs block',
                default_available_hours: 'mon-10:00pm',
                is_active: true,
                created_at: '2026-12-04T00:00:00Z',
                created_by: 'lecturer-1',
              },
              learners: [
                {
                  id: 'learner-1',
                  name: 'john',
                  email: 'john@college.edu',
                  roll_number: 'roll-2345',
                  semester: 1,
                  current_cgpa: 8.2,
                  college_id: 'college-1',
                  batch: '2026-2030',
                  at_risk: false,
                },
              ],
            },
          ],
          current_load: 1,
          at_risk_learners: 0,
          total_interventions: 0,
        },
      ],
      notes: [],
      loading: false,
      error: null,
      updateNoteResponse: vi.fn(),
      refetch: vi.fn(),
    });
  });

  it('resolves collegeId via useEducatorSchool and renders mentees from upcoming active periods', async () => {
    render(
      <MemoryRouter>
        <MyMentees />
      </MemoryRouter>,
    );

    expect(mocks.useMentorAllocation).toHaveBeenCalledWith('college-1');
    expect(await screen.findByText('john')).toBeInTheDocument();
    expect(screen.getByText('Total Mentees: 1')).toBeInTheDocument();

    fireEvent.click(screen.getByText(/Aug 2099 - Sep 2099/));
    expect(await screen.findByText('Upcoming Period')).toBeInTheDocument();
  });

  it('navigates to /educator/mentor-notes when clicking Add Note', async () => {
    render(
      <MemoryRouter>
        <MyMentees />
      </MemoryRouter>,
    );

    const addNoteBtn = await screen.findByRole('button', { name: /Add Intervention Note/i });
    fireEvent.click(addNoteBtn);

    expect(mocks.navigate).toHaveBeenCalledWith(
      '/educator/mentor-notes',
      expect.objectContaining({
        state: expect.objectContaining({
          selectedLearner: expect.objectContaining({ id: 'learner-1', name: 'john' }),
        }),
      }),
    );
  });
});
