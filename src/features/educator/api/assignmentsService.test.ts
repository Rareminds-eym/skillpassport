import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ post: vi.fn(), upload: vi.fn(), remove: vi.fn() }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: mocks.post }));
vi.mock('@/shared/api/storageApiService', () => ({ default: { uploadFile: mocks.upload, deleteFile: mocks.remove } }));
import { createAssignmentsForClassesWithStagedFiles, schoolAssignmentFiles, getAssignmentById, getInstructionFiles } from './assignmentsService';
beforeEach(() => {
  mocks.post.mockReset(); mocks.upload.mockReset().mockResolvedValue({ url: 'https://files.invalid/instruction.pdf' }); mocks.remove.mockReset().mockResolvedValue(undefined);
});
it('creates and uploads instruction files for every class through the school endpoints', async () => {
  mocks.post.mockImplementation(async (path: string, params: { action: string; assignmentId?: string; attachmentData?: object }) => {
    expect(path).toBe('/educator/actions');
    if (params.action === 'create-assignments-for-classes') return { data: [{ assignment_id: 'a' }, { assignment_id: 'b' }] };
    if (params.action === 'add-assignment-attachment') return { data: { attachment_id: params.assignmentId, ...params.attachmentData } };
    throw new Error('Unexpected fixture request');
  });
  const file = new File(['synthetic'], 'instructions.pdf');
  const result = await createAssignmentsForClassesWithStagedFiles({ title: 'Synthetic' }, ['class-a', 'class-b'], [file], 'synthetic-token');
  expect(result).toHaveLength(2);
  expect(mocks.post.mock.calls.filter(([, params]) => params.action === 'add-assignment-attachment').map(([, params]) => params.assignmentId)).toEqual(['a', 'b']);
  expect(mocks.upload).toHaveBeenCalledTimes(2);
});
it('uses the existing instruction filter and unwraps the detail envelope', async () => {
  mocks.post.mockResolvedValue({ data: { assignment_id: 'a', title: 'Current' } });
  expect(await getAssignmentById('a')).toMatchObject({ assignment_id: 'a' });
  await getInstructionFiles('a');
  expect(mocks.post).toHaveBeenLastCalledWith('/educator/actions', { action: 'get-assignment-attachments', assignmentId: 'a', fileNamePattern: 'INSTRUCTION' });
});
it('surfaces upload failure without claiming the assignment files were saved', async () => {
  mocks.post.mockResolvedValue({ data: [{ assignment_id: 'a' }] }); mocks.upload.mockRejectedValue(new Error('Synthetic upload failure'));
  await expect(createAssignmentsForClassesWithStagedFiles({}, ['class-a'], [new File(['x'], 'x.pdf')], 'synthetic-token')).rejects.toThrow('Synthetic upload failure');
  expect(mocks.post).toHaveBeenCalledTimes(1);
});
it('checks authorized metadata before deleting storage or database content', async () => {
  mocks.post.mockRejectedValue(new Error('Forbidden'));
  await expect(schoolAssignmentFiles.deleteInstructionFile('foreign', 'synthetic-token')).rejects.toThrow('Forbidden');
  expect(mocks.remove).not.toHaveBeenCalled();
});
