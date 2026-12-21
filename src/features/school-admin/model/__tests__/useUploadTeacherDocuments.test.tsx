import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ upload: vi.fn(), api: vi.fn() }));
vi.mock('@/shared/api', () => ({ storageService: { uploadTeacherDocument: m.upload } }));
vi.mock('@/shared/api/apiClient', () => ({ apiPost: m.api }));

import { useUploadTeacherDocuments } from '../useUploadTeacherDocuments';

const pdf = (name: string) => new File(['x'], name, { type: 'application/pdf' });
function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.api.mockResolvedValue({ success: true });
  m.upload.mockImplementation(async (file: File, _id: string, kind: string) => ({ success: true, url: `https://cdn/${kind}/${file.name}` }));
});

describe('useUploadTeacherDocuments', () => {
  it('uploads each file and saves the URLs, appending experience letters', async () => {
    const onSaved = vi.fn();
    const { result } = renderHook(() => useUploadTeacherDocuments(onSaved), { wrapper });
    act(() => result.current.upload({
      teacherId: 't1',
      files: { degreeCertificate: pdf('deg.pdf'), idProof: pdf('id.pdf'), experienceLetters: [pdf('exp.pdf')] },
      existingExperienceLetters: ['https://cdn/old.pdf'],
    }));
    await waitFor(() => expect(result.current.result).toEqual({ failedFiles: [], failureReasons: {} }));
    expect(m.upload).toHaveBeenCalledWith(expect.any(File), 't1', 'degree');
    expect(m.api).toHaveBeenCalledWith('/college-admin/school-admin', {
      action: 'update-teacher-document-urls',
      teacher_id: 't1',
      degree_certificate_url: 'https://cdn/degree/deg.pdf',
      id_proof_url: 'https://cdn/id-proof/id.pdf',
      experience_letters_url: ['https://cdn/old.pdf', 'https://cdn/experience/exp.pdf'],
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(result.current.progress).toEqual({ 'deg.pdf': 'done', 'id.pdf': 'done', 'exp.pdf': 'done' });
  });

  it('saves what uploaded and reports the files that failed', async () => {
    m.upload.mockImplementation(async (file: File) => (file.name === 'id.pdf' ? { success: false, error: 'boom' } : { success: true, url: 'https://cdn/d' }));
    const { result } = renderHook(() => useUploadTeacherDocuments(), { wrapper });
    act(() => result.current.upload({ teacherId: 't1', files: { degreeCertificate: pdf('deg.pdf'), idProof: pdf('id.pdf'), experienceLetters: [] }, existingExperienceLetters: [] }));
    await waitFor(() => expect(result.current.result).toEqual({ failedFiles: ['id.pdf'], failureReasons: { 'id.pdf': 'boom' } }));
    expect(m.api.mock.calls[0][1]).toEqual({ action: 'update-teacher-document-urls', teacher_id: 't1', degree_certificate_url: 'https://cdn/d' });
  });

  it('fails without saving when nothing uploaded', async () => {
    m.upload.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useUploadTeacherDocuments(), { wrapper });
    act(() => result.current.upload({ teacherId: 't1', files: { degreeCertificate: pdf('deg.pdf'), idProof: null, experienceLetters: [] }, existingExperienceLetters: [] }));
    await waitFor(() => expect(result.current.error).toBe('No document could be uploaded. network'));
    expect(m.api).not.toHaveBeenCalled();
  });
});
