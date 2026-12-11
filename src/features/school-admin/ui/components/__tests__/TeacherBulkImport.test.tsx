import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildTeacherTemplateCsv } from '../../../lib/teacherCsv';

const service = vi.hoisted(() => ({ precheck: vi.fn(), queue: vi.fn(), getStatus: vi.fn(), getErrors: vi.fn() }));
vi.mock('../../../api/teacherBulkImportService', () => ({ teacherBulkImportService: service }));
vi.mock('@/shared/model/authStore', () => {
  const user = { id: 'admin-1' };
  return { useAuthStore: (select: (s: { user: typeof user }) => unknown) => select({ user }) };
});

import TeacherBulkImport from '../TeacherBulkImport';

const header = 'firstName,lastName,email,phone,designation,department,qualification,experienceYears,dateOfBirth,subjects,teacherRole';
const goodRow = 'Asha,Rao,asha@example.com,9876543210,Teacher,Science,B.Ed,2,1995-01-10,Physics:advanced:2,principal';
const badRow = 'Ravi,Kumar,not-an-email,123,Teacher,Science,B.Ed,2,1995-01-10,Physics,';

function status(over: Record<string, unknown> = {}) {
  return { batch_id: 'B1', status: 'processing', total_rows: 1, processed_rows: 0, success_count: 0, failed_count: 0, pending_count: 1, progress_percentage: 0, errors_count: 0, ...over };
}

function renderImport() {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  return render(<QueryClientProvider client={client}><TeacherBulkImport /></QueryClientProvider>);
}

function upload(content: string, name = 'teachers.csv') {
  const input = screen.getByLabelText(/Choose CSV file/i) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File([content], name, { type: 'text/csv' })] } });
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  service.precheck.mockResolvedValue({ existing_emails: [], existing_employee_ids: [] });
});
afterEach(cleanup);

describe('TeacherBulkImport', () => {
  it('downloads the template built from the column definitions', () => {
    const createUrl = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderImport();
    fireEvent.click(screen.getByRole('button', { name: /Download template/i }));
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalled();
    expect(buildTeacherTemplateCsv().split('\n')[0]).toContain('subjects');
    click.mockRestore();
    vi.unstubAllGlobals();
  });

  it('shows a simple upload hint with the column names instead of the column guide', () => {
    renderImport();
    expect(screen.queryByText('Column guide')).toBeNull();
    expect(screen.getByText(/^firstName, lastName, email, phone, designation, department, qualification, experienceYears, dateOfBirth, subjects$/)).toBeVisible();
    expect(screen.getByText(/Optional: specialization, employeeId, gender, address, city, state, country, pincode, teacherRole\./)).toBeVisible();
  });

  it('rejects non-CSV files and files missing required columns', async () => {
    renderImport();
    upload('x', 'teachers.xlsx');
    expect(await screen.findByRole('alert')).toHaveTextContent(/\.csv file/);
    upload('firstName,email\nA,a@example.com');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Missing required columns: lastName/);
  });

  it('previews rows, flags existing emails, and imports only valid rows', async () => {
    service.precheck.mockResolvedValue({ existing_emails: [], existing_employee_ids: [] });
    service.queue.mockResolvedValue('B1');
    service.getStatus.mockResolvedValue(status({ status: 'completed', processed_rows: 1, success_count: 1 }));
    renderImport();
    upload([header, goodRow, badRow].join('\n'));

    expect(await screen.findByText(/1 ready, 1 with errors/)).toBeInTheDocument();
    expect(screen.getByText('Email format is invalid')).toBeInTheDocument();
    expect(screen.getByText('principal')).toBeInTheDocument();
    expect(service.precheck).toHaveBeenCalledWith(['asha@example.com'], []);

    fireEvent.click(screen.getByRole('button', { name: 'Import 1 teacher' }));
    await waitFor(() => expect(service.queue).toHaveBeenCalledTimes(1));
    const sentCsv = service.queue.mock.calls[0][0] as string;
    expect(sentCsv).toContain('asha@example.com');
    expect(sentCsv).not.toContain('not-an-email');

    expect(await screen.findByText('Import complete')).toBeInTheDocument();
    expect(sessionStorage.getItem('teacher-import:admin-1')).toBe('B1');
  });

  it('marks rows that already exist on the server', async () => {
    service.precheck.mockResolvedValue({ existing_emails: ['asha@example.com'], existing_employee_ids: [] });
    renderImport();
    upload([header, goodRow].join('\n'));
    expect(await screen.findByText('A teacher or user with this email already exists')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 0 teachers' })).toBeDisabled();
  });

  it('resumes a saved import, shows failures, and offers the error report', async () => {
    sessionStorage.setItem('teacher-import:admin-1', 'B9');
    service.getStatus.mockResolvedValue(status({ batch_id: 'B9', status: 'completed', total_rows: 2, processed_rows: 2, success_count: 1, failed_count: 1, errors_count: 1 }));
    service.getErrors.mockResolvedValue({ errors: [{ row: 3, email: 'dup@example.com', error: 'Email already registered' }], total_errors: 1 });
    renderImport();
    expect(await screen.findByText('Import finished with errors')).toBeInTheDocument();
    expect(await screen.findByText('Email already registered')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Download error report/ })).toBeInTheDocument();
    expect(service.queue).not.toHaveBeenCalled();
  });

  it('waits until every imported teacher is in the Teachers list before saying complete', async () => {
    sessionStorage.setItem('teacher-import:admin-1', 'B5');
    const done = { batch_id: 'B5', status: 'completed', total_rows: 10, processed_rows: 10, success_count: 10 };
    service.getStatus
      .mockResolvedValueOnce(status({ ...done, profiles_ready: 3 }))
      .mockResolvedValue(status({ ...done, profiles_ready: 10 }));
    renderImport();
    expect(await screen.findByText('Setting up teacher profiles...')).toBeInTheDocument();
    expect(screen.getByText(/3 of 10 teachers ready in the Teachers list/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '30');
    expect(screen.queryByText('Import complete')).toBeNull();

    expect(await screen.findByText('Import complete', undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View teachers' })).toHaveAttribute('href', '/school-admin/teachers/list');
  }, 10000);

  it('shows progress while processing and a retry when status checks fail', async () => {
    sessionStorage.setItem('teacher-import:admin-1', 'B2');
    service.getStatus.mockResolvedValueOnce(status({ batch_id: 'B2', total_rows: 4, processed_rows: 1 }));
    renderImport();
    expect(await screen.findByText(/1 of 4 processed/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');

    cleanup();
    service.getStatus.mockReset().mockRejectedValue(new Error('offline'));
    renderImport();
    // The hook retries 4 times, 2 s apart, before showing the retry button.
    expect(await screen.findByRole('button', { name: 'Check status' }, { timeout: 12000 })).toBeInTheDocument();
    expect(screen.getByText(/will not import the file twice/)).toBeInTheDocument();
  }, 20000);
});
