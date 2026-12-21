import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AddLearnerModal from '../AddLearnerModal';

vi.mock('@/shared/api/apiClient', () => ({ apiPost: vi.fn() }));
vi.mock('@/shared/api/storageApiService', () => ({ uploadFile: vi.fn() }));
vi.mock('@/entities/user/api/userApiService', () => ({ default: {} }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: { getState: () => ({ user: { email: 'admin@example.test' } }) } }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: {} }));
afterEach(cleanup);

// Chrome mis-measures inputs inside a scrolling <fieldset> and jumps the form on the first key typed.
// jsdom cannot scroll, so this guards the structure: the fieldset only disables, a div inside it scrolls.
it('scrolls the manual form in a div inside the fieldset, not in the fieldset itself', () => {
  render(<AddLearnerModal isOpen onClose={() => {}}/>);
  fireEvent.click(screen.getByRole('button', { name: 'Manual Entry' }));

  const guardian = screen.getByPlaceholderText("Guardian's full name");
  const fieldset = guardian.closest('fieldset');
  const scroller = guardian.closest('.overflow-y-auto');
  if (!fieldset || !scroller) throw new Error('Manual form structure missing');

  expect(fieldset.className).not.toMatch(/overflow|max-h/);
  expect(scroller.tagName).toBe('DIV');
  expect(fieldset.contains(scroller)).toBe(true);
  expect(scroller).toContainElement(screen.getByPlaceholderText('Street address, building, etc.'));
});
