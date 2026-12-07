import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AddLearnerModal from '../AddLearnerModal';

const f = vi.hoisted(() => ({ post: vi.fn(), parse: vi.fn(), queue: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: f.post }));
vi.mock('@/shared/api/storageService', () => ({ default: {} }));
vi.mock('@/entities/user/api/userApiService', () => ({ default: {} }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: { getState: () => ({ user: { id: 'admin', email: 'admin@example.test', role: 'school_admin' } }) } }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: {} }));
vi.mock('@/features/college-admin/api/learnerAdmissionService', () => ({ learnerAdmissionService: { queueBulkUpload: f.queue } }));
vi.mock('papaparse', async () => {
  const actual = await vi.importActual<{ default: typeof import('papaparse') }>('papaparse');
  return { default: { ...actual.default, parse: f.parse } };
});

const classes = [
  { id: '5A-2025', grade: '5', section: 'A', academic_year: '2025-2026', max_learners: 30, current_learners: 0 },
  { id: '5A-2026', grade: '5', section: 'A', academic_year: '2026-2027', max_learners: 30, current_learners: 29 },
];
const row = (name: string, academicyear: string) => ({
  name, email: `${name.toLowerCase()}@example.test`, contactnumber: '9876543210', grade: '5', section: 'A', academicyear,
});

beforeEach(() => {
  vi.clearAllMocks();
  f.post.mockImplementation(async (_url: string, body: { action: string }) => (
    body.action === 'get-admission-classes' ? { data: classes } : { data: { id: 'school', organization_type: 'school' } }
  ));
  f.queue.mockResolvedValue({ success: false, error: { message: 'Fixture stopped after queue acknowledgement' } });
  f.parse.mockImplementation((_file: File, options: { complete: (result: unknown) => Promise<void> }) => {
    void options.complete({ errors: [], data: [row('Kabir', '2026-27'), row('Ananya', '2026-2027'), row('Rohan', '2030-2031')] });
  });
});
afterEach(cleanup);

it('accepts only learners whose class exists for that academic year and has a free seat', async () => {
  const { container } = render(<AddLearnerModal isOpen onClose={() => {}}/>);
  const input = container.querySelector('input[accept=".csv"]');
  if (!input) throw new Error('CSV input missing');
  fireEvent.change(input, { target: { files: [new File(['fixture'], 'grade5.csv', { type: 'text/csv' })] } });

  expect(await screen.findByText('• Class 5-A (2026-2027) is full')).toBeVisible();
  expect(screen.getByText('• Class 5-A does not exist for academic year 2030-2031')).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'Import 1 Valid Learner' }));
  await waitFor(() => expect(f.queue).toHaveBeenCalledTimes(1));
  const actual = await vi.importActual<{ default: typeof import('papaparse') }>('papaparse');
  const queued = actual.default.parse<Record<string, string>>(f.queue.mock.calls[0][0] as string, { header: true }).data;
  expect(queued).toEqual([expect.objectContaining({ name: 'Kabir', academicyear: '2026-27', grade: '5', section: 'A' })]);
});
