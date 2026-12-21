import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ upload: vi.fn(), api: vi.fn() }));
vi.mock('@/shared/api', () => ({ storageService: { uploadTeacherDocument: m.upload } }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: m.api }));
vi.mock('@/entities/user/lib/teacherValidation', () => ({
  validateDocument: (file: File) => (file.type === 'application/pdf' ? { isValid: true } : { isValid: false, error: 'Invalid file format. Only PDF/JPG/PNG allowed.' }),
}));

import UploadTeacherDocumentsModal from '../UploadTeacherDocumentsModal';

const teacher = { id: 't1', first_name: 'Asha', last_name: 'Rao', experience_years: 0, metadata: { source: 'bulk_teacher_import' } };
const pdf = (name: string) => new File(['x'], name, { type: 'application/pdf' });

function renderModal(onClose = vi.fn(), onUploaded = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UploadTeacherDocumentsModal teacher={teacher} onClose={onClose} onUploaded={onUploaded} />
    </QueryClientProvider>,
  );
  return { onClose, onUploaded };
}

beforeEach(() => {
  vi.clearAllMocks();
  m.api.mockResolvedValue({ success: true });
  m.upload.mockResolvedValue({ success: true, url: 'https://cdn/file.pdf' });
});
afterEach(cleanup);

describe('UploadTeacherDocumentsModal', () => {
  it('is an accessible dialog that closes on Escape', () => {
    const { onClose } = renderModal();
    expect(screen.getByRole('dialog', { name: 'Upload documents' })).toBeInTheDocument();
    expect(screen.getByText(/For Asha Rao/)).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('requires the missing documents and rejects invalid files', () => {
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Degree certificate is required.');
    expect(screen.getByRole('alert')).toHaveTextContent('ID proof is required.');

    fireEvent.change(screen.getByLabelText(/Degree certificate/), { target: { files: [new File(['x'], 'deg.exe', { type: 'application/x-msdownload' })] } });
    fireEvent.change(screen.getByLabelText(/ID proof/), { target: { files: [pdf('id.pdf')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
    expect(screen.getByRole('alert')).toHaveTextContent('deg.exe: Invalid file format');
    expect(m.upload).not.toHaveBeenCalled();
  });

  it('uploads, refreshes the list and shows success', async () => {
    const { onUploaded } = renderModal();
    fireEvent.change(screen.getByLabelText(/Degree certificate/), { target: { files: [pdf('deg.pdf')] } });
    fireEvent.change(screen.getByLabelText(/ID proof/), { target: { files: [pdf('id.pdf')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
    expect(await screen.findByText('Documents uploaded successfully.')).toBeInTheDocument();
    expect(m.upload).toHaveBeenCalledTimes(2);
    expect(onUploaded).toHaveBeenCalledTimes(1);
  });
});
