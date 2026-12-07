import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AddLearnerModal from '../AddLearnerModal';
const f = vi.hoisted(() => ({ post: vi.fn(), parse: vi.fn(), queue: vi.fn(), status: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: f.post }));
vi.mock('@/shared/api/storageService', () => ({ default: {} }));
vi.mock('@/entities/user/api/userApiService', () => ({ default: {} }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: { getState: () => ({ user: { id: 'admin', email: 'admin@example.test', role: 'school_admin' } }) } }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: {} }));
vi.mock('@/features/college-admin/api/learnerAdmissionService', () => ({ learnerAdmissionService: { queueBulkUpload: f.queue, getBulkStatus: f.status } }));
vi.mock('papaparse', async () => {
  const actual = await vi.importActual<{ default: typeof import('papaparse') }>('papaparse');
  return { default: { ...actual.default, parse: f.parse } };
});
beforeEach(() => {
  vi.clearAllMocks();
  f.post.mockResolvedValue({ data: { id: 'org', organization_type: 'college' } });
  f.queue.mockResolvedValue({ success: true, data: { batch_id: 'batch' } });
  f.status.mockResolvedValue({ success: true, data: { status: 'completed', total_rows: 1, processed_rows: 1, success_count: 1, failed_count: 0 } });
  f.parse.mockImplementation((_file: File, options: { complete: (result: unknown) => Promise<void> }) => {
    void options.complete({ errors: [], data: [{ name: 'Ved', email: 'Ved@Example.test', contactnumber: '9876543210' }] });
  });
});
afterEach(cleanup);
async function importCsv(onSuccess: () => unknown) {
  const { container } = render(<AddLearnerModal isOpen onClose={() => {}} onSuccess={onSuccess}/>);
  fireEvent.change(container.querySelector('input[accept=".csv"]')!, { target: { files: [new File(['fixture'], 'learners.csv', { type: 'text/csv' })] } });
  await screen.findByRole('cell', { name: 'Ved' });
  fireEvent.click(screen.getByRole('button', { name: 'Import 1 Valid Learner' }));
}

it('does not report success while the imported learners are not on the list yet', async () => {
  const onSuccess = vi.fn().mockResolvedValue(false);
  await importCsv(onSuccess);
  expect(await screen.findByText(/1 learner was imported but is still being added to your list/)).toBeVisible();
  expect(onSuccess).toHaveBeenCalledWith({ bulk: true, emails: ['ved@example.test'], expected: 1, partial: false });
  expect(screen.queryByText(/Successfully imported/)).toBeNull();
});

it.each([
  ['the page confirms every learner is visible', true],
  ['the page does not report visibility (college page)', undefined],
])('reports success when %s', async (_case, visible) => {
  await importCsv(vi.fn().mockResolvedValue(visible));
  expect(await screen.findByText('Successfully imported 1 learner!')).toBeVisible();
});
