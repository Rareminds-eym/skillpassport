import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  useLearnerMentorData: vi.fn(),
}));

vi.mock('../../../model/useLearnerMentorData', () => ({
  useLearnerMentorData: mocks.useLearnerMentorData,
}));

import MentorTab from '../MentorTab';

describe('MentorTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders loading skeleton while loading', () => {
    mocks.useLearnerMentorData.mockReturnValue({
      assignments: [],
      loading: true,
      error: null,
      refetch: vi.fn(),
    });

    render(<MentorTab />);
    expect(screen.getByRole('status', { name: /Loading assigned mentor/i })).toBeInTheDocument();
  });

  it('renders empty state when no mentor is assigned', () => {
    mocks.useLearnerMentorData.mockReturnValue({
      assignments: [],
      loading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<MentorTab />);
    expect(screen.getByText('No Mentor Assigned Yet')).toBeInTheDocument();
  });

  it('renders error state with retry button', () => {
    const refetch = vi.fn();
    mocks.useLearnerMentorData.mockReturnValue({
      assignments: [],
      loading: false,
      error: 'Server error',
      refetch,
    });

    render(<MentorTab />);
    expect(screen.getByText('Unable to load assigned mentor')).toBeInTheDocument();
    expect(screen.getByText('Server error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Try Again/i }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('renders assigned mentor details including phone without Areas of Expertise', () => {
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
            phone: '9876543210',
            department: 'Computer Science & Engineering',
            designation: 'Assistant Professor',
            specialization: 'AI & ML',
            qualification: 'M.Tech',
            experience_years: 6,
            date_of_joining: '2020-08-01',
          },
          period: {
            id: 'period-1',
            name: 'Mentoring Period 2026-2027',
            academic_year: '2026-2027',
            start_date: '2026-12-04',
            end_date: '2027-06-02',
            office_location: 'CS Block 201',
            available_hours: 'Fri 3:00 PM',
            is_active: true,
          },
        },
      ],
      loading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<MentorTab />);
    expect(screen.getByText('Seema Kr')).toBeInTheDocument();
    expect(screen.getByText('FAC-101')).toBeInTheDocument();
    expect(screen.getByText('Assistant Professor')).toBeInTheDocument();
    expect(screen.getByText('Computer Science & Engineering')).toBeInTheDocument();
    expect(screen.getByText('seema@college.edu')).toBeInTheDocument();
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    expect(screen.getByText('M.Tech • AI & ML')).toBeInTheDocument();
    expect(screen.getByText('6 years')).toBeInTheDocument();
    expect(screen.getByText('CS Block 201')).toBeInTheDocument();
    expect(screen.getByText('Fri 3:00 PM')).toBeInTheDocument();
    expect(screen.queryByText('Areas of Expertise')).not.toBeInTheDocument();
  });

  it('paginates mentor cards after 2 entries and shows phone fallback when missing', () => {
    mocks.useLearnerMentorData.mockReturnValue({
      assignments: [
        {
          id: 'alloc-1',
          status: 'active',
          assigned_date: '2026-12-04',
          mentor: {
            id: 'mentor-1',
            first_name: 'Seema',
            last_name: 'Kr',
            email: 'seema@college.edu',
            phone: null,
            department: 'CSE',
            designation: null,
            specialization: null,
            qualification: null,
            experience_years: null,
          },
          period: null,
        },
        {
          id: 'alloc-2',
          status: 'active',
          assigned_date: '2026-12-04',
          mentor: {
            id: 'mentor-2',
            first_name: 'Arjun',
            last_name: 'Rao',
            email: 'arjun@college.edu',
            phone: '9988776655',
            department: 'ECE',
            designation: 'Professor',
            specialization: null,
            qualification: 'PhD',
            experience_years: 10,
          },
          period: null,
        },
        {
          id: 'alloc-3',
          status: 'pending',
          assigned_date: '2026-12-05',
          mentor: {
            id: 'mentor-3',
            first_name: 'Meera',
            last_name: 'Nair',
            email: 'meera@college.edu',
            phone: '9123456780',
            department: 'IT',
            designation: 'Associate Professor',
            specialization: 'Cloud',
            qualification: 'M.Tech',
            experience_years: 5,
          },
          period: null,
        },
      ],
      loading: false,
      error: null,
      refetch: vi.fn(),
    });

    render(<MentorTab />);
    expect(screen.getByText('Seema Kr')).toBeInTheDocument();
    expect(screen.getByText('Arjun Rao')).toBeInTheDocument();
    expect(screen.queryByText('Meera Nair')).not.toBeInTheDocument();
    expect(screen.getByText('Not provided')).toBeInTheDocument();
    expect(screen.getByText('Showing 1-2 of 3 mentors')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: '2' }));
    expect(screen.getByText('Meera Nair')).toBeInTheDocument();
    expect(screen.queryByText('Seema Kr')).not.toBeInTheDocument();
    expect(screen.getByText('Showing 3-3 of 3 mentors')).toBeInTheDocument();
  });
});
