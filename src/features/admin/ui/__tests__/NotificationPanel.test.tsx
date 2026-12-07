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
