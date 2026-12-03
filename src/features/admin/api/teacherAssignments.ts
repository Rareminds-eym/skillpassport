import { apiPost } from '@/shared/api/apiClient';

export interface AssignmentSubject {
  id: string;
  name: string;
  subject_code: string;
  subject_type: 'core' | 'elective' | 'skill';
  class_ids: string[];
}
export interface AssignmentTeacher { id: string; first_name: string; last_name: string; email: string }
export interface TeacherAssignment {
  id: string;
  educator_id: string;
  subject: string;
  academic_year: string;
  is_primary: boolean;
  school_educators: AssignmentTeacher | null;
}
export interface AssignmentConfiguration {
  schoolClass: { id: string; name: string; academic_year: string; account_status: string };
  subjects: AssignmentSubject[];
  educators: AssignmentTeacher[];
  assignments: TeacherAssignment[];
}
const request = async <T>(action: string, params: Record<string, unknown>) => {
  const result = await apiPost<{ data: T }>('/class-management/actions', { action, ...params });
  return result.data;
};
export const loadTeacherAssignments = (classId: string) => request<AssignmentConfiguration>('assignment-configuration', { classId });
export const saveTeacherAssignment = (params: {
  classId: string; subjectId: string; educatorId: string; assignmentId?: string; isPrimary: boolean;
}) => request<TeacherAssignment>('assign-educator', params);
export const removeTeacherAssignment = (assignmentId: string) => request('remove-assignment', { assignmentId });
export async function addAssignmentSubject(classId: string, draft: { name: string; code: string; type: string }) {
  const result = await apiPost<{ data: AssignmentSubject }>('/school-admin/settings', {
    action: 'createSubject', ...draft, classes: [classId],
  });
  return result.data;
}
export async function linkAssignmentSubject(classId: string, subject: AssignmentSubject) {
  return request<AssignmentSubject>('link-assignment-subject', { classId, subjectId: subject.id });
}
