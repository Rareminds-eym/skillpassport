import { forwardRef, useImperativeHandle } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ post: vi.fn(), upload: vi.fn(), imperative: vi.fn(), user: { id: 'actor', org_id: 'school-a', email: 'actor@example.invalid', full_name: 'Synthetic Educator', educator_id: 'untrusted-legacy-profile' }, fileService: null as unknown }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: mocks.post }));
vi.mock('@/shared/api/storageApiService', () => ({ default: { uploadFile: mocks.upload, deleteFile: vi.fn() } }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { getAccessToken: () => 'synthetic-token' } }));
vi.mock('@/shared/model/authStore', () => ({ useUser: () => mocks.user, useIsAuthenticated: () => true, useAuthStore: { getState: () => ({ user: mocks.user }) } }));
vi.mock('@/features/educator/model/useEducatorSchool', () => ({ useEducatorSchool: () => ({ school: { id: 'school-a' }, loading: false }) }));
vi.mock('@/shared/config/logging', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock('@/features/educator', async () => ({
  ...await import('../../../features/educator/api/assignmentsService'),
  GradingModal: () => null,
  LearnerSelectionModal: ({ isOpen, onAssign }: { isOpen: boolean; onAssign: (ids: string[]) => Promise<void> }) => isOpen ? <button onClick={() => onAssign(['learner-record'])}>Choose school learner</button> : null,
}));
vi.mock('@/features/college-admin', () => ({
  AssignmentFileUpload: forwardRef(({ fileService, onFilesSelected }: { fileService: unknown; onFilesSelected: (files: File[]) => void }, ref) => {
    mocks.fileService = fileService;
    useImperativeHandle(ref, () => ({ uploadStagedFiles: mocks.imperative }));
    return <button onClick={() => onFilesSelected([new File(['synthetic'], 'instructions.pdf')])}>Choose instruction file</button>;
  }),
}));
vi.mock('@/shared/ui', () => ({
  ConfirmationModal: ({ isOpen, onConfirm }: { isOpen: boolean; onConfirm: () => void }) => isOpen ? <button onClick={onConfirm}>Confirm deletion</button> : null,
  NotificationModal: ({ isOpen, title, message }: { isOpen: boolean; title: string; message: string }) => isOpen ? <div role="alert">{title}: {message}</div> : null,
}));
import Assessments from '../Assessments';
const deadline = () => new Date(Date.now() + 2 * 86400000).toISOString();
const assignment = () => ({ assignment_id: 'assignment', title: 'Original task', description: 'Original description', instructions: 'Original instructions', course_name: 'Mathematics', course_code: 'MATH', total_points: 100, skill_outcomes: ['Creativity'], assign_classes: 'class-a', school_class_id: 'class-a', due_date: deadline(), assignment_type: 'project', is_deleted: false, assignment_attachments: [{ attachment_id: 'file', file_name: 'instructions.pdf' }] });
beforeEach(() => {
  mocks.imperative.mockReset().mockResolvedValue([]); mocks.upload.mockReset().mockResolvedValue({ url: 'https://files.invalid/instruction.pdf' }); mocks.fileService = null;
  mocks.post.mockReset().mockImplementation(async (path: string, params: Record<string, unknown>) => {
    expect(path).toBe('/educator/actions');
    switch (params.action) {
      case 'get-educator-by-user-id': return { data: { id: 'profile' } };
      case 'get-educator-school-and-classes': return { data: { school_id: 'school-a', classes: [{ id: 'class-a', name: 'Class A' }, { id: 'class-b', name: 'Class B' }] } };
      case 'get-curriculum-subjects': return { data: [{ id: 'math', name: 'Mathematics', subject_code: 'MATH' }] };
      case 'get-assignments-by-educator': return { data: [assignment()] };
      case 'get-assignment-statistics': return { data: { total: 1, submitted: 0, graded: 0, averageGrade: 0 } };
      case 'get-assignment-by-id': return { data: assignment() };
      case 'get-assignment-attachments': return { data: [{ attachment_id: 'file', file_name: 'instructions.pdf' }] };
      case 'create-assignments-for-classes': return { data: (params.classIds as string[]).map(id => ({ ...assignment(), ...(params.baseData as object), assignment_id: `new-${id}`, school_class_id: id, assign_classes: id })) };
      case 'add-assignment-attachment': return { data: { attachment_id: 'new-file', ...(params.attachmentData as object) } };
      case 'update-assignment': return { data: { ...assignment(), ...(params.updates as object) } };
      case 'assign-to-learners': return { data: [] };
      case 'delete-assignment': return { data: { deleted: true } };
      default: throw new Error(`Unexpected school fixture action: ${params.action}`);
    }
  });
});
afterEach(cleanup);
async function openActions(container: HTMLElement) {
  const heading = await screen.findByText('Original task');
  const card = heading.closest('.group');
  if (!card) throw new Error('Fixture task card missing');
  fireEvent.click(card.querySelector('button')!);
  expect(container).toBeTruthy();
}
it('lists school assignments, unwraps edit details and saves through the school owner', async () => {
  const view = render(<Assessments />);
  await openActions(view.container);
  fireEvent.click(screen.getByRole('button', { name: 'Edit Task' }));
  await screen.findByDisplayValue('Original task');
  expect(screen.getByDisplayValue('Original instructions')).toBeTruthy();
  expect(mocks.fileService).toHaveProperty('uploadInstructionFile');
  fireEvent.change(screen.getByDisplayValue('Original task'), { target: { value: 'Updated task' } });
  fireEvent.click(screen.getByRole('button', { name: 'Update Assignment' }));
  await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/educator/actions', expect.objectContaining({ action: 'update-assignment', assignmentId: 'assignment', updates: expect.objectContaining({ title: 'Updated task', educator_id: 'profile' }) })));
  await screen.findByText('Updated task');
});
it('creates for each selected school class, uploads each file and allocates record IDs', async () => {
  const view = render(<Assessments />);
  await screen.findByText('Original task');
  fireEvent.click(screen.getByRole('button', { name: 'New Task' }));
  fireEvent.change(screen.getByPlaceholderText('e.g., Creative Problem Solving Challenge'), { target: { value: 'New school task' } });
  const course = screen.getByRole('option', { name: 'Select a subject' }).parentElement!;
  await screen.findByRole('option', { name: 'Mathematics' });
  fireEvent.change(course, { target: { value: 'Mathematics' } });
  const dates = view.container.querySelectorAll('input[type="datetime-local"]');
  fireEvent.change(dates[1], { target: { value: deadline().slice(0, 16) } });
  fireEvent.click(screen.getByRole('button', { name: 'Creativity' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Class A' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Class B' }));
  fireEvent.click(screen.getByRole('button', { name: 'Choose instruction file' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save as Draft' }));
  await screen.findByRole('button', { name: 'Choose school learner' });
  expect(mocks.upload).toHaveBeenCalledTimes(2);
  expect(mocks.post).toHaveBeenCalledWith('/educator/actions', expect.objectContaining({ action: 'create-assignments-for-classes', classIds: ['class-a', 'class-b'] }));
  fireEvent.click(screen.getByRole('button', { name: 'Choose school learner' }));
  await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/educator/actions', { action: 'assign-to-learners', assignmentId: 'new-class-a', learnerIds: ['learner-record'] }));
});
it('deletes through the school owner after confirmation', async () => {
  const view = render(<Assessments />);
  await openActions(view.container);
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
  await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/educator/actions', { action: 'delete-assignment', assignmentId: 'assignment' }));
  await waitFor(() => expect(screen.queryByText('Original task')).toBeNull());
});
