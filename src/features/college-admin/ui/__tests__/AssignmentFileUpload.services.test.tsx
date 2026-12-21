import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ upload: vi.fn(), remove: vi.fn() }));
vi.mock('@/features/educator-copilot', () => ({ uploadInstructionFile: mocks.upload, deleteInstructionFile: mocks.remove }));
vi.mock('@/shared/model/authStore', () => ({ useUser: () => ({ id: 'actor' }), useAuthStore: { getState: () => ({ user: { id: 'actor' } }) } }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { getAccessToken: () => 'synthetic-token' } }));
vi.mock('@/shared/ui', () => ({
  ConfirmationModal: ({ isOpen, onConfirm }: { isOpen: boolean; onConfirm: () => void }) => isOpen ? <button onClick={onConfirm}>Confirm file deletion</button> : null,
  NotificationModal: () => null,
}));
import AssignmentFileUpload from '../AssignmentFileUpload';
beforeEach(() => { mocks.upload.mockReset().mockResolvedValue({ attachment_id: 'file' }); mocks.remove.mockReset().mockResolvedValue(true); });
afterEach(cleanup);
it.each([false, true])('uses the composed file service without replacing existing default behavior (injected=%s)', async injected => {
  const service = { uploadInstructionFile: vi.fn().mockResolvedValue({ attachment_id: 'school-file' }), deleteInstructionFile: vi.fn() };
  const ref = createRef<{ uploadStagedFiles: (id: string) => Promise<unknown[]> }>();
  const view = render(<AssignmentFileUpload ref={ref} mode="staged" {...(injected ? { fileService: service } : {})} />);
  const file = new File(['synthetic'], 'instructions.pdf', { type: 'application/pdf' });
  fireEvent.change(view.container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  await act(async () => { await ref.current!.uploadStagedFiles('assignment'); });
  expect(injected ? service.uploadInstructionFile : mocks.upload).toHaveBeenCalledWith('assignment', file, 'synthetic-token');
  expect(injected ? mocks.upload : service.uploadInstructionFile).not.toHaveBeenCalled();
});
it('routes existing file deletion through the composed service', async () => {
  const service = { uploadInstructionFile: vi.fn(), deleteInstructionFile: vi.fn().mockResolvedValue(true) };
  render(<AssignmentFileUpload fileService={service} existingFiles={[{ attachment_id: 'school-file', file_name: 'instructions.pdf' }]} />);
  fireEvent.click(screen.getByTitle('Delete file'));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Confirm file deletion' })));
  expect(service.deleteInstructionFile).toHaveBeenCalledWith('school-file', 'synthetic-token');
  expect(mocks.remove).not.toHaveBeenCalled();
});
