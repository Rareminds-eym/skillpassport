import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AddLearnerModal from '../AddLearnerModal';
const f = vi.hoisted(() => ({ post: vi.fn(), parse: vi.fn(), queue: vi.fn(), status: vi.fn(), errors: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: f.post }));
vi.mock('@/shared/api/storageService', () => ({ default: {} }));
vi.mock('@/entities/user/api/userApiService', () => ({ default: {} }));
vi.mock('@/shared/model/authStore', () => ({ useAuthStore: { getState: () => ({ user: { id: 'admin', email: 'admin@example.test', role: 'school_admin' } }) } }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: {} }));
vi.mock('@/features/college-admin/api/learnerAdmissionService', () => ({ learnerAdmissionService: { queueBulkUpload: f.queue, getBulkStatus: f.status, getBulkErrors: f.errors } }));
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

it('waits only for learners that were imported, not for rows that failed as existing members', async () => {
  f.parse.mockImplementation((_file: File, options: { complete: (result: unknown) => Promise<void> }) => {
    void options.complete({ errors: [], data: [
      { name: 'Ved', email: 'ved@example.test', contactnumber: '9876543210' },
      { name: 'Old', email: 'Old@Example.test', contactnumber: '9876543211' },
    ] });
  });
  f.status.mockResolvedValue({ success: true, data: { status: 'completed', total_rows: 2, processed_rows: 2, success_count: 1, failed_count: 1 } });
  f.errors.mockResolvedValue({ success: true, data: { errors: [{ row: 2, email: 'old@example.test', error: 'Already a member of this college' }], total_errors: 1 } });
  const onSuccess = vi.fn().mockResolvedValue(true);
  const { container } = render(<AddLearnerModal isOpen onClose={() => {}} onSuccess={onSuccess}/>);
  fireEvent.change(container.querySelector('input[accept=".csv"]')!, { target: { files: [new File(['fixture'], 'learners.csv', { type: 'text/csv' })] } });
  await screen.findByRole('cell', { name: 'Ved' });
  fireEvent.click(screen.getByRole('button', { name: 'Import 2 Valid Learners' }));
  await screen.findByText('Imported 1 learner successfully');
  expect(onSuccess).toHaveBeenCalledWith({ bulk: true, emails: ['ved@example.test'], expected: 1, partial: true });
});

it('waits once for a learner whose email is repeated in the file, matching the emails the list can show', async () => {
  f.parse.mockImplementation((_file: File, options: { complete: (result: unknown) => Promise<void> }) => {
    void options.complete({ errors: [], data: [
      { name: 'Ved', email: 'ved@example.test', contactnumber: '9876543210' },
      { name: 'Ved Copy', email: 'Ved@Example.test', contactnumber: '9876543211' },
      { name: 'Asha', email: 'asha@example.test', contactnumber: '9876543212' },
    ] });
  });
  f.status.mockResolvedValue({ success: true, data: { status: 'completed', total_rows: 3, processed_rows: 3, success_count: 2, failed_count: 1 } });
  f.errors.mockResolvedValue({ success: true, data: { errors: [{ row: 1, email: 'ved@example.test', error: 'Duplicate email in file' }], total_errors: 1 } });
  const onSuccess = vi.fn().mockResolvedValue(true);
  const { container } = render(<AddLearnerModal isOpen onClose={() => {}} onSuccess={onSuccess}/>);
  fireEvent.change(container.querySelector('input[accept=".csv"]')!, { target: { files: [new File(['fixture'], 'learners.csv', { type: 'text/csv' })] } });
  await screen.findByRole('cell', { name: 'Asha' });
  fireEvent.click(screen.getByRole('button', { name: 'Import 3 Valid Learners' }));
  await screen.findByText('Imported 2 learners successfully');
  expect(onSuccess).toHaveBeenCalledWith({ bulk: true, emails: ['ved@example.test', 'asha@example.test'], expected: 2, partial: true });
});

it('clears the processed CSV so the same rows cannot be imported again', async () => {
  await importCsv(vi.fn().mockResolvedValue(false));
  await screen.findByText(/still being added to your list/);
  expect(screen.queryByRole('button', { name: /Import \d+ Valid Learner/ })).toBeNull();
  expect(screen.queryByRole('cell', { name: 'Ved' })).toBeNull();
  expect(screen.getByText('No file chosen')).toBeVisible();
});
