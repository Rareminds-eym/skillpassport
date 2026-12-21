import { describe, expect, it } from 'vitest';
import { missingTeacherDocuments, needsDocumentUpload, validateTeacherDocumentFiles } from '../teacherDocuments';

const bulk = { metadata: { source: 'bulk_teacher_import' }, experience_years: 0 };
const pdf = (name: string) => new File(['x'], name, { type: 'application/pdf' });
const ok = () => ({ isValid: true });

describe('needsDocumentUpload', () => {
  it('is true only for bulk-imported teachers with missing documents', () => {
    expect(needsDocumentUpload(bulk)).toBe(true);
    expect(needsDocumentUpload({ ...bulk, degree_certificate_url: 'd', id_proof_url: 'i' })).toBe(false);
    expect(needsDocumentUpload({ metadata: { source: 'school_admin_added' } })).toBe(false);
    expect(needsDocumentUpload({ metadata: null })).toBe(false);
  });

  it('requires experience letters only when the teacher has experience', () => {
    const docs = { ...bulk, degree_certificate_url: 'd', id_proof_url: 'i' };
    expect(missingTeacherDocuments({ ...docs, experience_years: 3 })).toEqual(['experience']);
    expect(needsDocumentUpload({ ...docs, experience_years: 3, experience_letters_url: ['e'] })).toBe(false);
  });
});

describe('validateTeacherDocumentFiles', () => {
  const none = { degreeCertificate: null, idProof: null, experienceLetters: [] };

  it('requires each missing document', () => {
    expect(validateTeacherDocumentFiles(none, { ...bulk, experience_years: 2 }, ok)).toEqual([
      'Degree certificate is required.',
      'ID proof is required.',
      'At least one experience letter is required because this teacher has work experience.',
    ]);
  });

  it('only asks for what is still missing', () => {
    const files = { ...none, idProof: pdf('id.pdf') };
    expect(validateTeacherDocumentFiles(files, { ...bulk, degree_certificate_url: 'd' }, ok)).toEqual([]);
  });

  it('reports invalid files using the shared document check', () => {
    const files = { degreeCertificate: pdf('degree.exe'), idProof: pdf('id.pdf'), experienceLetters: [] };
    const check = (file: File) => (file.name.endsWith('.exe') ? { isValid: false, error: 'Invalid file format.' } : { isValid: true });
    expect(validateTeacherDocumentFiles(files, bulk, check)).toEqual(['degree.exe: Invalid file format.']);
  });
});
