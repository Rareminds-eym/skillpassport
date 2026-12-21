import { z } from 'zod';
import { apiPost } from '@/shared/api/apiClient';

/**
 * Teacher bulk CSV import API (POST /college-admin/school-admin).
 * The school is always resolved server-side from the signed-in admin;
 * nothing here sends an organization id.
 */

const ENDPOINT = '/college-admin/school-admin';

const PrecheckSchema = z.object({
  existing_emails: z.array(z.string()),
  existing_employee_ids: z.array(z.string()),
});
export type TeacherPrecheckResult = z.infer<typeof PrecheckSchema>;

const QueueSchema = z.object({ batch_id: z.string().min(1) });

export const TeacherBatchStatusSchema = z.object({
  batch_id: z.string(),
  status: z.enum(['pending', 'processing', 'completed', 'failed']),
  total_rows: z.number(),
  processed_rows: z.number(),
  success_count: z.number(),
  failed_count: z.number(),
  pending_count: z.number(),
  progress_percentage: z.number(),
  created_at: z.string().optional(),
  completed_at: z.string().nullable().optional(),
  errors_count: z.number(),
  /** Teacher profile rows that already exist (they are created shortly after the logins); null when unknown. */
  profiles_ready: z.number().nullable().optional(),
});
export type TeacherBatchStatus = z.infer<typeof TeacherBatchStatusSchema>;

const ErrorsSchema = z.object({
  errors: z.array(z.object({ row: z.number(), email: z.string(), error: z.string() })),
  total_errors: z.number(),
});
export type TeacherBatchErrors = z.infer<typeof ErrorsSchema>;

/** Unwrap the `{ success, data }` envelope and validate the payload shape. */
async function post<T>(schema: z.ZodType<T>, body: Record<string, unknown>): Promise<T> {
  const response = await apiPost<{ data?: unknown }>(ENDPOINT, body);
  const parsed = schema.safeParse(response?.data);
  if (!parsed.success) throw new Error('Unexpected response from the server. Please try again.');
  return parsed.data;
}

export const teacherBulkImportService = {
  /** Emails / employee IDs from the file that are already used (so the preview can flag them). */
  precheck(emails: string[], employeeIds: string[]): Promise<TeacherPrecheckResult> {
    return post(PrecheckSchema, { action: 'bulk-teacher-precheck', emails, employee_ids: employeeIds });
  },

  /** Queue the validated rows (canonical CSV). Returns the batch id to poll. */
  async queue(csvData: string): Promise<string> {
    const { batch_id } = await post(QueueSchema, { action: 'bulk-upload-teacher-csv', csv_data: csvData });
    return batch_id;
  },

  getStatus(batchId: string): Promise<TeacherBatchStatus> {
    return post(TeacherBatchStatusSchema, { action: 'bulk-upload-teacher-status', batch_id: batchId });
  },

  getErrors(batchId: string): Promise<TeacherBatchErrors> {
    return post(ErrorsSchema, { action: 'bulk-upload-teacher-errors', batch_id: batchId });
  },
};
