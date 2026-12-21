import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api/apiClient', () => ({ apiPost: api }));

import { teacherBulkImportService } from '../teacherBulkImportService';

const status = {
  batch_id: 'B1', status: 'processing', total_rows: 4, processed_rows: 2, success_count: 2, failed_count: 0,
  pending_count: 2, progress_percentage: 50, errors_count: 0,
};

beforeEach(() => api.mockReset());

describe('teacherBulkImportService', () => {
  it('sends the precheck without any organization id', async () => {
    api.mockResolvedValue({ data: { existing_emails: ['a@x.com'], existing_employee_ids: [] } });
    await expect(teacherBulkImportService.precheck(['a@x.com'], ['EMP1'])).resolves.toEqual({ existing_emails: ['a@x.com'], existing_employee_ids: [] });
    expect(api).toHaveBeenCalledWith('/college-admin/school-admin', { action: 'bulk-teacher-precheck', emails: ['a@x.com'], employee_ids: ['EMP1'] });
  });

  it('queues the CSV and returns the batch id', async () => {
    api.mockResolvedValue({ data: { batch_id: 'B1', status: 'processing' } });
    await expect(teacherBulkImportService.queue('csv')).resolves.toBe('B1');
    expect(api.mock.calls[0][1]).toEqual({ action: 'bulk-upload-teacher-csv', csv_data: 'csv' });
  });

  it('validates status and errors payloads', async () => {
    api.mockResolvedValueOnce({ data: status });
    await expect(teacherBulkImportService.getStatus('B1')).resolves.toMatchObject({ processed_rows: 2 });
    api.mockResolvedValueOnce({ data: { errors: [{ row: 3, email: 'b@x.com', error: 'exists' }], total_errors: 1 } });
    await expect(teacherBulkImportService.getErrors('B1')).resolves.toMatchObject({ total_errors: 1 });
  });

  it('rejects malformed responses and passes API errors through', async () => {
    api.mockResolvedValueOnce({ data: { batch_id: '' } });
    await expect(teacherBulkImportService.queue('csv')).rejects.toThrow('Unexpected response');
    api.mockRejectedValueOnce(new Error('School not found for admin'));
    await expect(teacherBulkImportService.getStatus('B1')).rejects.toThrow('School not found for admin');
  });
});
