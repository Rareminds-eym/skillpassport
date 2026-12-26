import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom/vitest';

const mocks = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: mocks.apiPost }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: { getState: () => ({ user: { id: 'admin', email: 'admin@example.test' } }) } }));
vi.mock('@/shared/lib', () => ({ formatProgramLabel: (name: string) => name, getProgramSpecializations: () => [] }));
import ProgramSectionManagement from '../ProgramSectionManagement';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('shows and searches lecturer names in the faculty column and keeps unassigned sections distinct', async () => {
  const facultyData = [{ id: 'lecturer', user_id: 'faculty-user', first_name: 'Anu', last_name: 'Rao',
    users: { firstName: null, lastName: null, email: 'anu@example.test' } }];
  const section = { program_id: 'program', semester: 1, max_learners: 60, current_learners: 3, status: 'active',
    programs: { name: 'Science', code: 'BSC', departments: { id: 'department', name: 'Science' } } };
  mocks.apiPost.mockImplementation(async (_path: string, params: { action: string }) => ({ success: true,
    data: params.action === 'get-org-by-admin-or-email' ? { id: 'college' } : {
      deptData: [{ id: 'department', name: 'Science' }], progData: [{ id: 'program', name: 'Science' }], facultyData,
      sectionsData: [{ ...section, id: 'a', section: 'A', faculty_id: 'lecturer' },
        { ...section, id: 'b', section: 'B', faculty_id: 'faculty-user' },
        { ...section, id: 'c', section: 'C', faculty_id: null }],
    } }));
  render(<MemoryRouter><ProgramSectionManagement /></MemoryRouter>);
  await screen.findAllByText('Anu Rao');
  const table = screen.getByRole('table');
  expect(within(table).getAllByText('Anu Rao')).toHaveLength(2);
  expect(within(table).queryByText('anu@example.test')).not.toBeInTheDocument();
  expect(within(table).getByText('Not Assigned')).toBeInTheDocument();
  fireEvent.change(screen.getByPlaceholderText('Search sections...'), { target: { value: 'Anu' } });
  expect(within(table).getAllByText('Anu Rao')).toHaveLength(2);
  expect(within(table).queryByText('Not Assigned')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Add Section' }));
  expect(screen.getByRole('option', { name: 'Anu Rao' })).toHaveValue('faculty-user');
});
