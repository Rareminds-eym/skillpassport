import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  markRead: vi.fn(),
  onClose: vi.fn(),
  items: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/features/notifications', async () => ({
  useNewNotificationToast: (await import('@/features/notifications/model/useNewNotificationToast')).useNewNotificationToast,
  useAdminNotifications: () => ({
    items: mocks.items,
    unreadCount: mocks.items.filter((i) => !i.read).length,
    markRead: mocks.markRead,
    markAllRead: vi.fn(),
    remove: vi.fn(),
    hasMore: false,
    loadMore: vi.fn(),
    loading: false,
    error: null,
  }),
}));

import NotificationPanel from '../NotificationPanel';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.markRead.mockResolvedValue(undefined);
  mocks.items = [
    {
      id: 'notif-resp-1',
      recipient_id: 'admin-1',
      type: 'intervention_response_submitted',
      title: 'Educator Replied to Intervention',
      message: 'Seema Kr replied to the intervention note for john.',
      read: false,
      action_url: '/college-admin/mentors',
      created_at: new Date().toISOString(),
    },
  ];
});

afterEach(cleanup);

it('categorizes exam attendance completion under Learners and allows marking it read', () => {
  mocks.items = [{
    id: 'exam-attendance-notice', recipient_id: 'school-admin', type: 'exam_attendance_completed',
    title: 'Exam attendance completed',
    message: 'Mathematics attendance for UNIT-1 has been submitted. Present: 1. Absent: 0.',
    read: false, school_assessment_id: 'exam', action_url: '/school-admin/academics/exams',
    created_at: new Date().toISOString(),
  }];
  render(<MemoryRouter><NotificationPanel isOpen onClose={mocks.onClose} userId="school-admin" /></MemoryRouter>);
  expect(screen.getByText('Exam attendance completed')).toBeInTheDocument();
  expect(screen.getByText(/Mathematics attendance for UNIT-1/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Learners/i }));
  expect(screen.getByText('Exam attendance completed')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /System/i }));
  expect(screen.queryByText('Exam attendance completed')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Approvals/i }));
  expect(screen.queryByText('Exam attendance completed')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Unread/i }));
  expect(screen.getByText('Exam attendance completed')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }));
  expect(mocks.markRead).toHaveBeenCalledWith('exam-attendance-notice');
});

it('renders educator intervention reply notifications under Learners and marks read on navigation', () => {
  render(
    <MemoryRouter>
      <NotificationPanel isOpen onClose={mocks.onClose} userId="admin-1" />
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: /Learners/i }));
  expect(screen.getByText('Educator Replied to Intervention')).toBeInTheDocument();

  const actionLink = screen.getByRole('link', { name: 'View Mentor Interventions' });
  expect(actionLink).toHaveAttribute('href', '/college-admin/mentors');

  fireEvent.click(actionLink);
  expect(mocks.markRead).toHaveBeenCalledWith('notif-resp-1');
  expect(mocks.onClose).toHaveBeenCalledOnce();
});

it('shows all learner profile *_approval notifications under both Approvals and Learners tabs', () => {
  const now = new Date().toISOString();
  mocks.items = [
    {
      id: 'notif-exp',
      recipient_id: 'admin-1',
      type: 'experience_approval',
      title: 'New experience Submission',
      message: 'Learner john submitted experience "dvxc" at "dcxv"',
      read: false,
      created_at: now,
    },
    {
      id: 'notif-trn',
      recipient_id: 'admin-1',
      type: 'training_approval',
      title: 'New Training Submission',
      message: 'Learner submitted training "dvxc" at "dvxc"',
      read: false,
      created_at: now,
    },
    {
      id: 'notif-prj',
      recipient_id: 'admin-1',
      type: 'project_approval',
      title: 'New project Submission',
      message: 'Learner john submitted project "Portfolio"',
      read: false,
      created_at: now,
    },
    {
      id: 'notif-soft',
      recipient_id: 'admin-1',
      type: 'soft_skill_approval',
      title: 'New Soft Skill Submission',
      message: 'Learner john submitted soft skill "Communication"',
      read: false,
      created_at: now,
    },
    {
      id: 'notif-tech',
      recipient_id: 'admin-1',
      type: 'technical_skill_approval',
      title: 'New Technical Skill Submission',
      message: 'Learner john submitted technical skill "TypeScript"',
      read: false,
      created_at: now,
    },
    {
      id: 'notif-edu',
      recipient_id: 'admin-1',
      type: 'education_approval',
      title: 'New Education Submission',
      message: 'Learner john submitted education "B.Tech" at "ABC University"',
      read: false,
      created_at: now,
    },
    {
      id: 'notif-cert',
      recipient_id: 'admin-1',
      type: 'certificate_approval',
      title: 'New Certificate Submission',
      message: 'Learner john submitted certificate "AWS Cloud" from "Amazon"',
      read: false,
      created_at: now,
    },
  ];

  render(
    <MemoryRouter>
      <NotificationPanel isOpen onClose={mocks.onClose} userId="admin-1" />
    </MemoryRouter>,
  );

  const expectedTitles = [
    'New experience Submission',
    'New Training Submission',
    'New project Submission',
    'New Soft Skill Submission',
    'New Technical Skill Submission',
    'New Education Submission',
    'New Certificate Submission',
  ];

  fireEvent.click(screen.getByRole('button', { name: /Approvals/i }));
  for (const title of expectedTitles) {
    expect(screen.getByText(title)).toBeInTheDocument();
  }

  fireEvent.click(screen.getByRole('button', { name: /Learners/i }));
  for (const title of expectedTitles) {
    expect(screen.getByText(title)).toBeInTheDocument();
  }

  fireEvent.click(screen.getByRole('button', { name: /System/i }));
  for (const title of expectedTitles) {
    expect(screen.queryByText(title)).not.toBeInTheDocument();
  }
});
