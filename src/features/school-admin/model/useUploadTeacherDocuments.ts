import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { storageService } from '@/shared/api';
import { apiPost } from '@/shared/api/apiClient';
import type { TeacherDocumentFiles, TeacherDocumentKind } from '../lib/teacherDocuments';

export interface UploadTeacherDocumentsInput {
  teacherId: string;
  files: TeacherDocumentFiles;
  /** Letters already on the record; new ones are appended, never replaced. */
  existingExperienceLetters: string[];
}

export interface UploadTeacherDocumentsResult {
  /** File names that failed to upload (successful ones are still saved). */
  failedFiles: string[];
  /** Reason per failed file name, from the storage service. */
  failureReasons: Record<string, string>;
}

export type FileUploadState = 'uploading' | 'done' | 'error';

/**
 * Upload a teacher's documents to storage, then save the URLs on the teacher
 * record. Same steps as manual onboarding (storageService.uploadTeacherDocument
 * + 'update-teacher-document-urls').
 */
export function useUploadTeacherDocuments(onSaved?: () => void) {
  const [progress, setProgress] = useState<Record<string, FileUploadState>>({});

  const mutation = useMutation({
    mutationFn: async ({ teacherId, files, existingExperienceLetters }: UploadTeacherDocumentsInput): Promise<UploadTeacherDocumentsResult> => {
      const queue: Array<{ file: File; kind: TeacherDocumentKind }> = [
        ...(files.degreeCertificate ? [{ file: files.degreeCertificate, kind: 'degree' as const }] : []),
        ...(files.idProof ? [{ file: files.idProof, kind: 'id-proof' as const }] : []),
        ...files.experienceLetters.map((file) => ({ file, kind: 'experience' as const })),
      ];
      setProgress(Object.fromEntries(queue.map(({ file }) => [file.name, 'uploading' as const])));

      let degreeUrl: string | undefined;
      let idProofUrl: string | undefined;
      const experienceUrls: string[] = [];
      const failedFiles: string[] = [];
      const failureReasons: Record<string, string> = {};

      for (const { file, kind } of queue) {
        let url: string | undefined;
        let reason = 'Upload failed';
        try {
          const result = await storageService.uploadTeacherDocument(file, teacherId, kind);
          if (result.success && result.url) url = result.url;
          else if (result.error) reason = result.error;
        } catch (err) {
          if (err instanceof Error && err.message) reason = err.message;
        }
        setProgress((prev) => ({ ...prev, [file.name]: url ? 'done' : 'error' }));
        if (!url) {
          failedFiles.push(file.name);
          failureReasons[file.name] = reason;
          continue;
        }
        if (kind === 'degree') degreeUrl = url;
        else if (kind === 'id-proof') idProofUrl = url;
        else experienceUrls.push(url);
      }

      if (degreeUrl || idProofUrl || experienceUrls.length > 0) {
        await apiPost('/college-admin/school-admin', {
          action: 'update-teacher-document-urls',
          teacher_id: teacherId,
          ...(degreeUrl ? { degree_certificate_url: degreeUrl } : {}),
          ...(idProofUrl ? { id_proof_url: idProofUrl } : {}),
          ...(experienceUrls.length > 0 ? { experience_letters_url: [...existingExperienceLetters, ...experienceUrls] } : {}),
        });
        onSaved?.();
      }
      if (failedFiles.length === queue.length) {
        const reasons = [...new Set(Object.values(failureReasons))].join(' ');
        throw new Error(`No document could be uploaded. ${reasons}`.trim());
      }
      return { failedFiles, failureReasons };
    },
  });

  return {
    upload: mutation.mutate,
    isUploading: mutation.isPending,
    result: mutation.data ?? null,
    error: mutation.error instanceof Error ? mutation.error.message : null,
    progress,
    reset: () => { mutation.reset(); setProgress({}); },
  };
}
