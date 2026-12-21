import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  useLearnerMentorData: vi.fn(),
  getCollegeLearnerClassInfo: vi.fn(),
  getCollegeClassmates: vi.fn(),
  fetchCollegeLearnerAssignments: vi.fn(),
  getCollegeLearnerAssignmentStats: vi.fn(),
}));

vi.mock('@/shared/model/authStore', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'user-1', email: 'john@college.edu' } }) },
  useUser: () => ({ id: 'user-1', email: 'john@college.edu' }),
}));

vi.mock('@/entities/learner/model/useLearnerDataByEmail', () => ({
  useLearnerDataByEmail: () => ({
    learnerData: { id: 'learner-1', rawData: { user_id: 'user-1' } },
    loading: false,
  }),
}));

vi.mock('@/features/college-admin', () => ({
  getCollegeLearnerClassInfo: mocks.getCollegeLearnerClassInfo,
  getCollegeClassmates: mocks.getCollegeClassmates,
  fetchCollegeLearnerAssignments: mocks.fetchCollegeLearnerAssignments,
  getCollegeLearnerAssignmentStats: mocks.getCollegeLearnerAssignmentStats,
  updateCollegeLearnerAssignmentStatus: vi.fn(),
  submitCollegeAssignment: vi.fn(),
}));

vi.mock('@/features/myclass', () => ({
  CollegeClassHeader: () => <div>College Header</div>,
  AssignmentsTab: () => <div>Assignments Tab</div>,
}));

vi.mock('../tabs/CollegeCoursesTab', () => ({
  default: () => <div>Courses Tab</div>,
}));

vi.mock('../tabs/OverviewTab', () => ({
  default: () => <div>Overview Tab</div>,
}));

vi.mock('../tabs/ClassmatesTab', () => ({
  default: () => <div>Classmates Tab</div>,
}));

vi.mock('@/entities/learner/ui/LearnerAssignmentFileUpload', () => ({
  default: () => null,
}));

vi.mock('@/shared/ui/NotificationModal', () => ({
  default: () => null,
}));

vi.mock('../../model/useLearnerMentorData', () => ({
  useLearnerMentorData: mocks.useLearnerMentorData,
}));

import CollegeMyClass from '../CollegeMyClass';

describe('CollegeMyClass Mentor tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCollegeLearnerClassInfo.mockResolvedValue({
      id: 'section-1',
      program_id: 'prog-1',
      program_name: 'MCA',
      program_code: 'MCA',
      department_name: 'Applications',
      semester: 1,
      section: 'A',
      current_learners: 1,
    });
    mocks.getCollegeClassmates.mockResolvedValue([]);
    mocks.fetchCollegeLearnerAssignments.mockResolvedValue([]);
    mocks.getCollegeLearnerAssignmentStats.mockResolvedValue({
      total: 0,
      todo: 0,
      inProgress: 0,
      submitted: 0,
      graded: 0,
      averageGrade: 0,
    });
    mocks.useLearnerMentorData.mockReturnValue({
      assignments: [
        {
          id: 'alloc-1',
          status: 'active',
          assigned_date: '2026-12-04',
          mentor: {
            id: 'mentor-1',
            employee_id: 'FAC-101',
            first_name: 'Seema',
            last_name: 'Kr',
            email: 'seema@college.edu',
            phone: null,
            department: 'Computer Science & Engineering',
            designation: 'Faculty',
            specialization: null,
            qualification: null,
            experience_years: null,
            date_of_joining: null,
          },
          period: null,
        },
      ],
      loading: false,
      error: null,
      refetch: vi.fn(),
    });
  });

  it('places the Mentor tab next to My Books and lazily loads MentorTab on click', async () => {
    render(
      <MemoryRouter initialEntries={['/learner/my-class']}>
        <CollegeMyClass />
      </MemoryRouter>,
    );

    const mentorButton = await screen.findByRole('button', { name: /Mentor/i });
    const buttons = screen.getAllByRole('button');
    const labels = buttons.map((b) => b.textContent?.trim());
    const myBooksIndex = labels.findIndex((t) => t?.includes('My Books'));
    const mentorIndex = labels.findIndex((t) => t?.includes('Mentor'));
    expect(myBooksIndex).toBeGreaterThan(-1);
    expect(mentorIndex).toBe(myBooksIndex + 1);

    fireEvent.click(mentorButton);

    expect(await screen.findByText('My Mentor')).toBeInTheDocument();
    expect(await screen.findByText('Seema Kr')).toBeInTheDocument();
  });
});
