import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { User } from '@/shared/model/authStore';

const mocks = vi.hoisted(() => ({ api: vi.fn(), notifications: vi.fn(), user: null as User | null }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: mocks.api }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: (select: (state: { user: User | null }) => unknown) => select({ user: mocks.user }) }));
vi.mock('@/features/notifications', () => ({ useNotifications: mocks.notifications }));
vi.mock('../NotificationPanel', () => ({ default: () => null }));
import Header from '../Header';

const view = () => <MemoryRouter><Header onMenuToggle={vi.fn()} showMobileMenu={false} /></MemoryRouter>;
type ProfileResponse = { data: { first_name: string; last_name: string; email: string } | null };
const profile = (name: string): ProfileResponse => ({ data: { first_name: name, last_name: 'Educator', email: `${name}@example.invalid` } });
function deferred() {
  let resolve!: (value: ReturnType<typeof profile>) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<ReturnType<typeof profile>>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  mocks.api.mockReset();
  mocks.notifications.mockReset().mockReturnValue({ unreadCount: 0 });
  mocks.user = { id: 'actor-a', email: 'actor-a@example.invalid' };
  localStorage.clear();
});
afterEach(cleanup);

describe('educator header authenticated identity', () => {
  it('does not select an account from legacy storage when authentication is absent', () => {
    mocks.user = null;
    localStorage.setItem('userEmail', 'other@example.invalid');
    localStorage.setItem('user', JSON.stringify({ email: 'other@example.invalid' }));
    render(view());
    expect(mocks.api).not.toHaveBeenCalled();
    expect(mocks.notifications).toHaveBeenLastCalledWith(null);
  });

  it('requests a self profile without a caller-controlled email and uses current auth email for notifications', async () => {
    mocks.api.mockResolvedValue(profile('Current'));
    localStorage.setItem('userEmail', 'stale@example.invalid');
    render(view());
    await screen.findByText('Current Educator');
    expect(mocks.api).toHaveBeenCalledWith('/educator/actions', { action: 'fetch-educator-by-email' });
    expect(mocks.notifications).toHaveBeenLastCalledWith('actor-a@example.invalid');
  });

  it('clears the previous account immediately and ignores its late response after switching accounts', async () => {
    const old = deferred(), current = deferred();
    mocks.api.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const rendered = render(view());
    mocks.user = { id: 'actor-b', email: 'actor-b@example.invalid' };
    rendered.rerender(view());
    await act(async () => { current.resolve(profile('Current')); });
    await screen.findByText('Current Educator');
    await act(async () => { old.resolve(profile('Old')); });
    expect(screen.queryByText('Old Educator')).toBeNull();
    expect(mocks.notifications).toHaveBeenLastCalledWith('actor-b@example.invalid');
    mocks.user = null;
    rendered.rerender(view());
    expect(screen.queryByText('Current Educator')).toBeNull();
    expect(mocks.notifications).toHaveBeenLastCalledWith(null);
  });

  it('refreshes the profile and prevents an older refresh from replacing the latest result', async () => {
    const old = deferred(), current = deferred();
    mocks.api.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    render(view());
    act(() => window.dispatchEvent(new Event('educatorProfileUpdated')));
    await act(async () => { current.resolve(profile('Updated')); });
    await screen.findByText('Updated Educator');
    await act(async () => { old.resolve(profile('Old')); });
    expect(screen.queryByText('Old Educator')).toBeNull();
  });

  it('does not display a loaded profile while a different account is loading', async () => {
    mocks.api.mockResolvedValueOnce(profile('Previous'));
    const next = deferred();
    mocks.api.mockReturnValueOnce(next.promise);
    const rendered = render(view());
    await screen.findByText('Previous Educator');
    mocks.user = { id: 'actor-b' };
    rendered.rerender(view());
    expect(screen.queryByText('Previous Educator')).toBeNull();
    expect(mocks.notifications).toHaveBeenLastCalledWith(null);
    await act(async () => { next.resolve(profile('Next')); });
    await screen.findByText('Next Educator');
  });

  it.each([null, new Error('Synthetic failure')])('clears stale profile on unavailable profile or failed refresh: %s', async failure => {
    mocks.api.mockResolvedValueOnce(profile('Current'));
    const request = deferred();
    mocks.api.mockReturnValueOnce(request.promise);
    render(view());
    await screen.findByText('Current Educator');
    act(() => window.dispatchEvent(new Event('educatorProfileUpdated')));
    await act(async () => {
      if (failure) request.reject(failure);
      else request.resolve({ data: null });
    });
    await waitFor(() => expect(screen.queryByText('Current Educator')).toBeNull());
  });

  it('removes refresh listeners and ignores pending work after unmount', async () => {
    const request = deferred();
    mocks.api.mockReturnValue(request.promise);
    const rendered = render(view());
    rendered.unmount();
    act(() => window.dispatchEvent(new Event('educatorProfileUpdated')));
    expect(mocks.api).toHaveBeenCalledTimes(1);
    await act(async () => { request.resolve(profile('Unmounted')); });
  });
});
