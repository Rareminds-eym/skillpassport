/**
 * Document rules for teachers created by the bulk CSV import.
 *
 * Bulk-imported teachers are active without documents (product decision). The
 * Teachers list offers "Upload documents" until the same documents the manual
 * onboarding form requires are present.
 */

/** metadata.source written by the server for bulk-imported teachers (SyncService.syncTeacher). */
export const BULK_TEACHER_IMPORT_SOURCE = 'bulk_teacher_import';

export interface TeacherDocumentState {
  experience_years?: number | null;
  degree_certificate_url?: string | null;
  id_proof_url?: string | null;
  experience_letters_url?: string[] | null;
  metadata?: { source?: string } | null;
}

export type TeacherDocumentKind = 'degree' | 'id-proof' | 'experience';

export interface TeacherDocumentFiles {
  degreeCertificate: File | null;
  idProof: File | null;
  experienceLetters: File[];
}

/** Which documents are still missing (same rules as manual onboarding). */
export function missingTeacherDocuments(teacher: TeacherDocumentState): TeacherDocumentKind[] {
  const missing: TeacherDocumentKind[] = [];
  if (!teacher.degree_certificate_url) missing.push('degree');
  if (!teacher.id_proof_url) missing.push('id-proof');
  if ((teacher.experience_years ?? 0) > 0 && !(teacher.experience_letters_url?.length)) missing.push('experience');
  return missing;
}

/** Show the "Upload documents" button only for bulk-imported teachers who still miss a required document. */
export function needsDocumentUpload(teacher: TeacherDocumentState): boolean {
  return teacher.metadata?.source === BULK_TEACHER_IMPORT_SOURCE && missingTeacherDocuments(teacher).length > 0;
}

/**
 * Validate the chosen files: every missing document must be provided, and each
 * file must pass `checkFile` (the shared validateDocument: PDF/JPG/PNG + size limit).
 */
export function validateTeacherDocumentFiles(
  files: TeacherDocumentFiles,
  teacher: TeacherDocumentState,
  checkFile: (file: File) => { isValid: boolean; error?: string },
): string[] {
  const errors: string[] = [];
  const missing = missingTeacherDocuments(teacher);
  if (missing.includes('degree') && !files.degreeCertificate) errors.push('Degree certificate is required.');
  if (missing.includes('id-proof') && !files.idProof) errors.push('ID proof is required.');
  if (missing.includes('experience') && files.experienceLetters.length === 0) {
    errors.push('At least one experience letter is required because this teacher has work experience.');
  }
  const chosen = [files.degreeCertificate, files.idProof, ...files.experienceLetters].filter((f): f is File => f !== null);
  for (const file of chosen) {
    const result = checkFile(file);
    if (!result.isValid) errors.push(`${file.name}: ${result.error ?? 'Invalid file'}`);
  }
  if (chosen.length === 0 && errors.length === 0) errors.push('Choose at least one document to upload.');
  return errors;
}
