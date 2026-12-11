import {fetchAssessmentRoster} from './assessmentRoster';
import { apiPost } from '@/shared/api/apiClient';


export interface InvigilatorAssignment {
  id: string; exam_timetable_id: string; invigilator_id: string; invigilator_name: string;
  invigilator_type?: string;
  duty_date: string; duty_start_time: string; duty_end_time: string;
  educator_id?: string; exam_timetable?: { room?: string };
}
export interface ModerationLog {
  id: string; subject_id: string; moderation_type: string; approval_status: string | null;
  reason?: string; moderated_at?: string;
}
export interface SavedMarkEntry extends MarkEntry {
  learners?: { name: string; roll_number?: string; admission_number?: string };
  mark_moderation_log?: ModerationLog[];
}

export interface Assessment {
  timetable_published_at?: string | null;
  published_timetable?: ExamTimetable[] | null;
  id: string;
  assessment_code: string;
  type: string;
  academic_year: string;
  department_id?: string;
  program_id?: string;
  semester: number;
  course_id: string;
  course_name: string;
  course_code: string;
  duration_minutes: number;
  total_marks: number;
  pass_marks: number;
  weightage?: number;
  instructions?: string;
  syllabus_coverage?: { subjects?: { id: string; name: string; totalMarks: number; passingMarks: number; duration: number }[]; totalSubjects?: number; examType?: string; grade?: string; section?: string };
  question_paper_pattern?: unknown;
  status?: string;
  is_published?: boolean;
  is_locked?: boolean;
  created_by?: string;
  approved_by?: string;
  faculty_id?: string;
  college_id?: string;
  // New school-specific fields
  school_id?: string;
  teacher_id?: string;
  // New targeting system
  target_classes?: {
    type: 'single_section' | 'whole_grade' | 'multiple_sections';
    grade: string;
    sections: string[] | null;
    class_ids: string[];
  };
  // Date range fields
  start_date?: string;
  end_date?: string;
  created_at?: string;
  updated_at?: string;
  approved_at?: string;
}

export interface ExamTimetable {
  id: string;
  assessment_id: string;
  course_name: string;
  course_code: string;
  exam_date: string;
  start_time: string;
  end_time: string;
  duration_minutes: number;
  room: string;
  building?: string;
  capacity?: number;
  batch_section?: string;
  invigilators: string[];
  chief_invigilator?: string;
  status: string;
  special_instructions?: string;
  // Professional schema fields
  subject_id?: string;
  school_id?: string;
  class_id?: string;
}

export interface ExamRoom {
  id: string;
  room_code: string;
  room_name: string;
  building?: string;
  floor?: string;
  total_capacity: number;
  exam_capacity: number;
  has_projector: boolean;
  has_ac: boolean;
  has_cctv: boolean;
  status: string;
}

export interface MarkEntry {
  id: string;
  assessment_id: string;
  learner_id: string;
  subject_id?: string; // Add subject_id field
  marks_obtained?: number | null;
  total_marks: number;
  percentage?: number;
  grade?: string;
  is_absent: boolean;
  is_exempt: boolean;
  remarks?: string;
  original_marks?: number;
  moderated_by?: string;
  moderation_reason?: string;
  moderation_date?: string;
  entered_by: string;
  entered_at: string;
  is_locked: boolean;
}

export interface Learner {
  id: string;
  name: string;
  email: string;
  roll_number?: string;
  admission_number?: string;
  grade?: string;
  section?: string;
  school_id?: string;
  college_id?: string;
  is_deleted?: boolean;
}

export interface SchoolEducator {
  school_educator_class_assignments?: { subject: string; is_primary: boolean; school_classes: { grade: string; section: string; academic_year: string; school_id: string } }[];
  id: string;
  user_id?: string;
  first_name: string;
  last_name: string;
  email: string;
  employee_id?: string;
  specialization?: string;
  subjects_handled: string[];
  designation?: string;
  department?: string;
  account_status: string;
}

export interface CurriculumSubject {
  id: string;
  name: string;
  description?: string;
  is_active: boolean;
  display_order: number;
  school_id?: string;
}

export interface AssessmentType {
  id: string;
  name: string;
  description?: string;
  is_active: boolean;
  school_id?: string;
}

export interface SchoolClass {
  id: string;
  name: string;
  grade: string;
  section?: string;
  academic_year: string;
  max_learners?: number;
  current_learners?: number;
  school_id: string;
  room_no?: string;
}

async function examAction<T>(operation: string, params: Record<string, unknown> = {}): Promise<T> {
  const response = await apiPost<{ data: T }>('/exams/actions', { action: `school-${operation}`, ...params });
  return response.data;
}

class ExamsService {
  async buildTargetClasses(schoolId: string, grade: string, section?: string, academicYear?: string) {
    const classes = (await this.getSchoolClasses(schoolId, academicYear)).filter(c => c.grade === grade && (!section || c.section === section));
    if (!classes.length) throw new Error('No classes match the selected grade, section and academic year.');
    return { type: section ? 'single_section' as const : 'whole_grade' as const, grade, sections: section ? [section] : null, class_ids: classes.map(c => c.id) };
  }
  getlearnersByTargetClasses(targetClasses: Assessment['target_classes']): Promise<Learner[]> {
    return targetClasses?.class_ids?.length ? fetchAssessmentRoster({ classIds: targetClasses.class_ids }) : Promise.resolve([]);
  }
  async getClassRoom(schoolId: string, grade: string, section?: string): Promise<string | null> {
    return (await this.getSchoolClasses(schoolId)).find(c => c.grade === grade && (!section || c.section === section))?.room_no || null;
  }
  publishTimetable(assessmentId: string) {return examAction<Assessment>('publish-timetable',{assessmentId});}
  getAssessmentTypes(schoolId?: string) { return examAction<AssessmentType[]>('types', { schoolId }); }
  createAssessmentType(name: string) { return examAction<AssessmentType>('create-type', { name }); }
  getSubjects(schoolId?: string) { return examAction<CurriculumSubject[]>('subjects', { schoolId }); }
  getSchoolClasses(schoolId: string, academicYear?: string) { return examAction<SchoolClass[]>('classes', { schoolId, academicYear }); }
  getEducators(schoolId?: string) { return examAction<SchoolEducator[]>('educators', { schoolId }); }
  getExamRooms(schoolId?: string, collegeId?: string) { return examAction<ExamRoom[]>('rooms', { schoolId, collegeId }); }
  getLearners(schoolId?: string, collegeId?: string, grade?: string, section?: string) { return fetchAssessmentRoster({ schoolId, collegeId, grade, section }); }
  getlearnersByClassId(classId: string) { return fetchAssessmentRoster({ classIds: [classId] }); }
  async getAllSchoolRooms(schoolId: string) {
    const [classes, rooms] = await Promise.all([this.getSchoolClasses(schoolId), this.getExamRooms(schoolId)]);
    const result = new Map<string, { id: string; name: string; type: string; description: string }>();
    classes.forEach(c => { if(c.room_no) result.set(c.room_no, { id: `class_${c.room_no}`, name: c.room_no, type: 'class_room', description: c.name }); });
    rooms.forEach(r => result.set(r.room_name, { id: r.id, name: r.room_name, type: 'exam_room', description: r.room_code }));
    return [...result.values()].sort((a,b) => a.name.localeCompare(b.name));
  }
  getAssessments(schoolId?: string, collegeId?: string) { return examAction<Assessment[]>('list', { schoolId, collegeId }); }
  createAssessment(assessment: Partial<Assessment>) { return examAction<Assessment>('create', { assessment }); }
  updateAssessment(id: string, updates: Partial<Assessment>) { return examAction<Assessment>('update', { id, updates }); }
  async deleteAssessment(id: string) { await examAction('delete', { id }); }
  getExamTimetable(assessmentId: string) { return examAction<ExamTimetable[]>('timetable', { assessmentId }); }
  createTimetableEntry(entry: Partial<ExamTimetable>) { return examAction<ExamTimetable>('create-session', { entry }); }
  async deleteTimetableEntry(id: string) { await examAction('delete-session', { id }); }
  getInvigilatorAssignments(examTimetableId?: string) { return examAction<InvigilatorAssignment[]>('assignments', { examTimetableId }); }
  createInvigilatorAssignment(assignment: Record<string, unknown>) { return examAction<InvigilatorAssignment>('assign', { assignment }); }
  async deleteInvigilatorAssignment(id: string) { await examAction('unassign', { id }); }
  saveInvigilation(assessmentId: string, entries: {session_id: string; invigilator_id: string; attendance_owner: boolean}[]) {
    return examAction('save-invigilation', {assessmentId, entries});
  }
  setAttendanceOwner(sessionId:string,assignmentId:string) {return examAction('set-attendance-owner',{sessionId,assignmentId});}
  getSubjectAttendance(assessmentId:string,subjectId:string) {return examAction<{learners:{id:string;email?:string}[];attendance:{learner_id:string;status:'present'|'absent'|'exempt'|null}[]}>('subject-attendance',{assessmentId,subjectId});}
  getMarkEntries(assessmentId: string, subjectId?: string) { return examAction<SavedMarkEntry[]>('marks', { assessmentId, subjectId }); }
  saveMarkEntries(markEntries: Partial<MarkEntry>[]) { return examAction<MarkEntry[]>('save-marks', { markEntries }); }
  moderateMarks(markEntryId: string, moderationData: Record<string, unknown>) { return examAction<MarkEntry>('moderate', { markEntryId, moderationData }); }
  publishAssessment(assessmentId: string) { return examAction<Assessment>('publish', { assessmentId }); }
  approveSubjectModeration(assessmentId: string, subjectId: string) { return examAction<ModerationLog[]>('approve', { assessmentId, subjectId }); }
}

export const examsService = new ExamsService();
