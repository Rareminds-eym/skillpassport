import { AlertCircle, CheckCircle, Upload, X } from 'lucide-react';
import React, { useEffect, useId, useRef, useState } from 'react';
import { validateDocument } from '@/entities/user/lib/teacherValidation';
import {
  missingTeacherDocuments,
  validateTeacherDocumentFiles,
  type TeacherDocumentFiles,
  type TeacherDocumentState,
} from '../../lib/teacherDocuments';
import { useUploadTeacherDocuments } from '../../model/useUploadTeacherDocuments';

export interface UploadTeacherDocumentsModalProps {
  teacher: TeacherDocumentState & { id: string; first_name?: string; last_name?: string };
  onClose: () => void;
  /** Called after URLs are saved so the list can refresh. */
  onUploaded: () => void;
}

const EMPTY: TeacherDocumentFiles = { degreeCertificate: null, idProof: null, experienceLetters: [] };
const fileInput =
  'block w-full text-sm text-gray-700 file:mr-3 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-3 file:py-2 file:text-sm file:font-medium file:text-indigo-700 hover:file:bg-indigo-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600';

/** Upload the documents a bulk-imported teacher is still missing. */
const UploadTeacherDocumentsModal: React.FC<UploadTeacherDocumentsModalProps> = ({ teacher, onClose, onUploaded }) => {
  const titleId = useId();
  const ids = { degree: useId(), idProof: useId(), letters: useId() };
  const dialogRef = useRef<HTMLDivElement>(null);
  const [files, setFiles] = useState<TeacherDocumentFiles>(EMPTY);
  const [errors, setErrors] = useState<string[]>([]);
  const { upload, isUploading, result, error, progress } = useUploadTeacherDocuments(onUploaded);

  const missing = missingTeacherDocuments(teacher);
  const name = `${teacher.first_name ?? ''} ${teacher.last_name ?? ''}`.trim() || 'this teacher';
  const finished = result !== null && result.failedFiles.length === 0;

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLElement>('input, button')?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !isUploading) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isUploading, onClose]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const problems = validateTeacherDocumentFiles(files, teacher, (file) => validateDocument(file, true));
    setErrors(problems);
    if (problems.length > 0) return;
    upload({ teacherId: teacher.id, files, existingExperienceLetters: teacher.experience_letters_url ?? [] });
  };

  const field = (id: string, label: string, required: boolean, input: React.ReactNode) => (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-gray-700">
        {label} {required ? <span className="text-red-600" aria-hidden="true">*</span> : <span className="text-gray-400">(optional)</span>}
      </label>
      {input}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="max-h-[90vh] w-full overflow-y-auto rounded-t-2xl bg-white shadow-xl sm:max-w-lg sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-gray-200 p-4 sm:p-6">
          <div>
            <h2 id={titleId} className="text-lg font-semibold text-gray-900">Upload documents</h2>
            <p className="mt-1 text-sm text-gray-600">For {name}. PDF, JPG or PNG.</p>
          </div>
          <button type="button" onClick={onClose} disabled={isUploading} aria-label="Close" className="rounded-lg p-2 text-gray-500 hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600">
            <X aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>

        {finished ? (
          <div className="space-y-4 p-4 sm:p-6">
            <p role="status" className="flex items-center gap-2 text-sm text-green-700">
              <CheckCircle aria-hidden="true" className="h-5 w-5" /> Documents uploaded successfully.
            </p>
            <button type="button" onClick={onClose} className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 sm:w-auto">Done</button>
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="space-y-4 p-4 sm:p-6">
            {(errors.length > 0 || error || (result && result.failedFiles.length > 0)) && (
              <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <ul className="space-y-1">
                  {errors.map((e) => <li key={e}>{e}</li>)}
                  {error && <li>{error}</li>}
                  {result?.failedFiles.map((f) => (
                    <li key={f}>{f} could not be uploaded ({result.failureReasons[f] ?? 'Upload failed'}). The other files were saved; please try this one again.</li>
                  ))}
                </ul>
              </div>
            )}

            {field(ids.degree, 'Degree certificate', missing.includes('degree'), (
              <input id={ids.degree} type="file" accept=".pdf,.jpg,.jpeg,.png" className={fileInput}
                onChange={(e) => setFiles((f) => ({ ...f, degreeCertificate: e.target.files?.[0] ?? null }))} />
            ))}
            {field(ids.idProof, 'ID proof', missing.includes('id-proof'), (
              <input id={ids.idProof} type="file" accept=".pdf,.jpg,.jpeg,.png" className={fileInput}
                onChange={(e) => setFiles((f) => ({ ...f, idProof: e.target.files?.[0] ?? null }))} />
            ))}
            {field(ids.letters, 'Experience letters', missing.includes('experience'), (
              <input id={ids.letters} type="file" multiple accept=".pdf,.jpg,.jpeg,.png" className={fileInput}
                onChange={(e) => setFiles((f) => ({ ...f, experienceLetters: Array.from(e.target.files ?? []) }))} />
            ))}

            {Object.keys(progress).length > 0 && (
              <ul aria-live="polite" className="space-y-1 text-sm text-gray-600">
                {Object.entries(progress).map(([file, state]) => (
                  <li key={file}>{file}: {state === 'uploading' ? 'uploading...' : state === 'done' ? 'uploaded' : 'failed'}</li>
                ))}
              </ul>
            )}

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={onClose} disabled={isUploading} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600">
                Cancel
              </button>
              <button type="submit" disabled={isUploading} className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 disabled:opacity-50">
                <Upload aria-hidden="true" className="h-4 w-4" />
                {isUploading ? 'Uploading...' : 'Upload'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default UploadTeacherDocumentsModal;
