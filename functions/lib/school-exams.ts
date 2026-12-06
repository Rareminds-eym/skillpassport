import {examAttendanceRows,subjectAttendance} from './school-exam-attendance';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveCurriculumSchool, schoolCurriculumAction, SchoolCurriculumError } from './school-curriculum';

// Database JSON columns and PostgREST relation shapes are validated at each operation boundary.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbRow = Record<string, any>;

// The browser sends operations, never database queries or an authoritative school/user ID.
const requireValue = (condition: unknown, message: string, status = 400) => {
  if (!condition) throw new SchoolCurriculumError(status, message);
};
function checked<T>(result: { data: T; error: unknown }): T {
  if (result.error) throw result.error;
  return result.data;
}
const pick = (value: DbRow, fields: string[]) => Object.fromEntries(
  fields.filter(key => value[key] !== undefined).map(key => [key, value[key]])
);
const marksOpen = (exam: DbRow) => !!exam.timetable_published_at && !!exam.published_timetable?.length && exam.published_timetable.every((entry: DbRow) => Date.parse(`${entry.exam_date}T${entry.end_time}+05:30`) <= Date.now());
const requireMarksOpen = (exam: DbRow) => requireValue(marksOpen(exam), 'Marks entry opens after all published exam sessions have ended (IST).', 409);
const subjectList = (exam: DbRow): DbRow[] => exam.syllabus_coverage?.subjects || [];

async function teacherExamAction(db: SupabaseClient,user: DbRow,schoolId: string,body: DbRow) {
  requireValue(user.roles?.some((role: string)=>['school_educator','educator'].includes(role)), 'School teacher access required.',403);
  requireValue(!body.schoolId || body.schoolId===schoolId,'School access denied.',403);
  const teacher=checked(await db.from('school_educators').select('id,user_id,first_name,last_name').eq('user_id',user.id).eq('school_id',schoolId).eq('account_status','active').maybeSingle());
  requireValue(teacher,'Active school teacher profile required.',403);
  const membership=checked(await db.from('organization_members').select('id').eq('user_id',user.id).eq('organization_id',schoolId).eq('status','active').maybeSingle());
  requireValue(membership,'Active school membership required.',403);
  if(body.action==='school-teacher-list') {
    const duties=checked(await db.from('invigilator_assignments').select('*,exam_timetable!inner(*,assessments!inner(id,assessment_code,status,is_published,is_locked,school_id))')
      .eq('invigilator_id',user.id).eq('exam_timetable.assessments.school_id',schoolId));
    const allDuties=duties.length?checked(await db.from('invigilator_assignments').select('id,exam_timetable_id,invigilator_id,invigilator_type,created_at').in('exam_timetable_id',duties.map(duty=>duty.exam_timetable_id)).order('created_at').order('id')):[];
    return {teacher,duties:duties.map(duty=>{const sessionDuties=allDuties.filter(item=>item.exam_timetable_id===duty.exam_timetable_id);const owner=sessionDuties.find(item=>item.invigilator_type==='chief')||sessionDuties[0];return {...duty,can_mark_attendance:owner?.invigilator_id===user.id};})};
  }
  if(['school-teacher-attendance','school-teacher-save-attendance'].includes(body.action)) {
    const session=checked(await db.from('exam_timetable').select('*').eq('id',body.sessionId).eq('school_id',schoolId).maybeSingle());
    requireValue(session,'Exam session not found.',404);
    const duty=checked(await db.from('invigilator_assignments').select('id').eq('exam_timetable_id',session.id).eq('invigilator_id',user.id).limit(1).maybeSingle());
    requireValue(duty,'Only an assigned invigilator can record attendance.',403);
    if(body.action==='school-teacher-save-attendance') {
      requireValue(Array.isArray(body.entries),'Attendance entries are required.');
      requireValue(body.entries.every((entry:DbRow)=>entry&&['present','absent'].includes(entry.status)),'Attendance must be present or absent.');
      checked(await db.rpc('save_school_exam_attendance',{p_session_id:session.id,p_school_id:schoolId,p_actor_id:user.id,p_entries:body.entries}));
      return {saved:true};
    }
    const exam=checked(await db.from('assessments').select('*').eq('id',session.assessment_id).eq('school_id',schoolId).maybeSingle());
    requireValue(exam,'Exam not found.',404);
    const subject=subjectList(exam).find(subject=>subject.id===session.subject_id||subject.name===session.course_name);
    const learners=await loadExamRoster(db,exam,schoolId);
    const rows=await examAttendanceRows(db,exam.id);
    const marks=checked(await db.from('mark_entries').select('id').eq('assessment_id',exam.id).eq('subject_id',subject?.id||'').limit(1));
    const attendanceOwnerId=checked(await db.rpc('school_exam_attendance_owner',{p_session_id:session.id}));
    const canMarkAttendance=attendanceOwnerId===user.id;
    const published=exam.published_timetable?.some((entry:DbRow)=>entry.id===session.id&&entry.exam_date===session.exam_date&&entry.start_time===session.start_time&&entry.end_time===session.end_time&&entry.room===session.room);
    const reason=exam.is_locked||exam.is_published||exam.status==='published'?'Results are published. Attendance is read-only.':marks.length?'Attendance is locked because marks entry has started.':!canMarkAttendance?'Only the attendance owner can record attendance. You can view the saved attendance here.':!published?'Publish the latest timetable before recording attendance.':Date.parse(`${session.exam_date}T${session.start_time}+05:30`)>Date.now()?'Attendance opens when the exam session starts (IST).':'';
    const classes=checked(await db.from('school_classes').select('id,grade,section').eq('school_id',schoolId).in('id',exam.target_classes.class_ids));
    const attendanceLearners=learners.map(learner=>{const schoolClass=classes.find(item=>item.id===learner.school_class_id);return {...learner,grade:schoolClass?.grade||'',section:schoolClass?.section||''};});
    return {exam,session,canMarkAttendance,attendanceOwnerId,learners:attendanceLearners,attendance:rows.filter(row=>row.session_id===session.id),readOnly:!!reason,reason};
  }
  throw new SchoolCurriculumError(403,'Only school administrators can enter or upload exam marks.');
}

async function loadExamRoster(db: SupabaseClient, exam: DbRow, schoolId: string) {
    requireValue(exam.target_classes?.class_ids?.length, 'Assign classes before entering marks.');
    // Exhaust pages so publication cannot mistake a truncated roster for a complete one.
    const rows: DbRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const page = checked(await db.from('zoho_recruiter_learners').select('id,user_id,name,email,roll_number,admission_number,school_class_id')
        .eq('school_id', schoolId).in('school_class_id', exam.target_classes.class_ids)
        .or('is_deleted.is.null,is_deleted.eq.false').order('id').range(offset, offset + 499));
      rows.push(...page);
      if (page.length < 500) return rows;
    }
  }

async function writeExamMarks(db: SupabaseClient, user: DbRow, exam: DbRow, schoolId: string, entries: DbRow[]) {
  requireMarksOpen(exam);
  requireValue(Array.isArray(entries) && entries.length > 0 && entries.length <= 2000, 'Enter marks for at least one learner.');
  requireValue(new Set(entries.map(entry => entry.learner_id)).size === entries.length, 'A learner can have only one mark per subject.');
      const learners = await loadExamRoster(db, exam, schoolId);
      const subject = subjectList(exam).find(s => s.id === entries[0].subject_id);
      requireValue(subject, 'Subject not found in this exam.');
      const sessions=(exam.published_timetable||[]).filter((entry:DbRow)=>entry.subject_id===subject.id||entry.course_name===subject.name).map((entry:DbRow)=>entry.id);
      const attendance=subjectAttendance(sessions,learners.map(learner=>learner.id),await examAttendanceRows(db,exam.id));
      const existing = checked(await db.from('mark_entries').select('id,moderated_by,is_locked').eq('assessment_id', exam.id).eq('subject_id', subject.id));
      requireValue(!existing.some((m: DbRow) => m.moderated_by || m.is_locked), 'Moderated or locked marks cannot be overwritten.');
      const rows = entries.map((entry: DbRow) => {
        const learner = learners.find(l => l.id === entry.learner_id);
        requireValue(learner?.user_id && entry.assessment_id === exam.id && entry.subject_id === subject.id, 'Every learner must belong to the exam classes and subject.');
        const recorded=attendance.find(row=>row.learner_id===learner.id);
        if(!recorded?.status)throw new SchoolCurriculumError(409,'Ask the invigilator to record attendance before entering marks.');
        entry={...entry,is_absent:recorded.status==='absent',is_exempt:recorded.status==='exempt'};
        requireValue(!(entry.is_absent && entry.is_exempt), 'A learner cannot be both absent and exempt.');
        const marks = entry.is_absent || entry.is_exempt ? null : entry.marks_obtained;
        requireValue(marks === null || (typeof marks === 'number' && Number.isFinite(marks) && marks >= 0 && marks <= subject.totalMarks), 'Marks must be within the subject total.');
        return { ...pick(entry, ['remarks','is_absent','is_exempt']), assessment_id: exam.id, subject_id: subject.id, learner_id: learner.user_id, learner_record_id: learner.id, marks_obtained: marks, total_marks: subject.totalMarks, entered_by: user.id, entered_at: new Date().toISOString(), is_locked: false };
      });
      const saved = checked(await db.from('mark_entries').upsert(rows, { onConflict: 'assessment_id,learner_id,subject_id' }).select());
      return saved.map((entry: DbRow) => ({ ...entry, learner_id: entry.learner_record_id }));
}

export async function schoolExamAction(db: SupabaseClient, user: DbRow, body: DbRow) {
  const { schoolId, isAdmin } = await resolveCurriculumSchool(db, user);
  if (body.action.startsWith('school-teacher-')) return teacherExamAction(db,user,schoolId,body);
  requireValue(isAdmin, 'School administrator access required.', 403);
  requireValue(!body.schoolId || body.schoolId === schoolId, 'School access denied.', 403);
  requireValue(!body.collegeId, 'Use school exams for a school organization.');
  const operation = body.action.slice('school-'.length);
  const now = () => new Date().toISOString();
  async function assessment(id: string, write = false) {
    requireValue(typeof id === 'string' && id, 'Exam is required.');
    const row = checked(await db.from('assessments').select('*').eq('id', id).eq('school_id', schoolId).maybeSingle());
    requireValue(row, 'Exam not found in your school.', 404);
    if (write) requireValue(row.status !== 'published' && !row.is_locked, 'Published results are locked.', 409);
    return row;
  }
  async function session(id: string, write = false) {
    const row = checked(await db.from('exam_timetable').select('*').eq('id', id).maybeSingle());
    requireValue(row, 'Exam session not found.', 404);
    await assessment(row.assessment_id, write);
    return row;
  }
  const roster = (exam: DbRow) => loadExamRoster(db, exam, schoolId);
  async function validateTargets(target: DbRow, year: string) {
    requireValue(target?.class_ids?.length && target.grade, 'Select classes for this exam.');
    const rows = checked(await db.from('school_classes').select('id,grade,section,academic_year')
      .eq('school_id', schoolId).in('id', target.class_ids));
    requireValue(rows.length === new Set(target.class_ids).size && rows.every((c: DbRow) =>
      c.grade === target.grade && c.academic_year.replace(/\s/g, '') === year.replace(/\s/g, '') &&
      (!target.sections || target.sections.includes(c.section))), 'Exam classes must match your school, grade, section and academic year.');
  }
  async function markRows(examId: string, subjectId?: string) {
    const rows: DbRow[] = [];
    for (let offset = 0; ; offset += 500) {
      let query = db.from('mark_entries').select('*,mark_moderation_log(*)').eq('assessment_id', examId);
      if (subjectId) query = query.eq('subject_id', subjectId);
      const page = checked(await query.order('id').range(offset, offset + 499));
      rows.push(...page);
      if (page.length < 500) return rows;
    }
  }
  async function timetableReady(exam: DbRow) {
    const sessions = checked(await db.from('exam_timetable').select('*').eq('assessment_id', exam.id));
    requireValue(subjectList(exam).length && subjectList(exam).every(s => sessions.some((t: DbRow) =>
      t.subject_id === s.id || t.course_name === s.name)), 'Schedule every subject before continuing.');
    return sessions;
  }
  async function assignmentsReady(exam: DbRow) {
    const sessions = await timetableReady(exam);
    const duties = checked(await db.from('invigilator_assignments').select('exam_timetable_id').in('exam_timetable_id', sessions.map((s: DbRow) => s.id)));
    requireValue(sessions.every((s: DbRow) => duties.some((d: DbRow) => d.exam_timetable_id === s.id)), 'Assign an invigilator to every exam session.');
  }

  switch (operation) {
    case 'create-type': return schoolCurriculumAction(db,user,{action:'createAssessmentType',name:body.name});
    case 'types': return checked(await db.from('assessment_types').select('*').eq('institution_id', schoolId).eq('institution_type', 'school').eq('is_active', true).order('name'));
    case 'subjects': return checked(await db.from('curriculum_subjects').select('*').or(`school_id.is.null,school_id.eq.${schoolId}`).eq('is_active', true).order('display_order'));
    case 'classes': {
      let query = db.from('school_classes').select('*').eq('school_id', schoolId).eq('account_status', 'active');
      if (body.academicYear) query = query.eq('academic_year', body.academicYear);
      return checked(await query.order('grade'));
    }
    case 'educators': return checked(await db.from('school_educators').select('id,user_id,first_name,last_name,email,account_status,school_educator_class_assignments(subject,is_primary,school_classes!inner(grade,section,academic_year,school_id))').eq('school_id', schoolId).eq('account_status', 'active').order('first_name'));
    case 'rooms': return checked(await db.from('exam_rooms').select('*').eq('school_id', schoolId).eq('status', 'active').order('room_name'));
    case 'list': return checked(await db.from('assessments').select('*').eq('school_id', schoolId).order('created_at', { ascending: false }));
    case 'create': {
      const value = body.assessment;
      requireValue(value && value.assessment_code?.trim() && value.type && value.academic_year, 'Enter an exam name, type and academic year.');
      requireValue(value.start_date && value.end_date >= value.start_date, 'Enter a valid exam date range.');
      const subjects = subjectList(value);
      requireValue(subjects.length && new Set(subjects.map(s => s.id)).size === subjects.length && subjects.every(s =>
        s.id && s.name && Number.isFinite(s.totalMarks) && s.totalMarks > 0 && Number.isFinite(s.passingMarks) && s.passingMarks >= 0 && s.passingMarks <= s.totalMarks && s.duration >= 30 && s.duration <= 300), 'Configure valid subjects, marks and durations.');
      await validateTargets(value.target_classes, value.academic_year);
      const available = checked(await db.from('curriculum_subjects').select('id').or(`school_id.is.null,school_id.eq.${schoolId}`).eq('is_active', true).in('id', subjects.map(s => s.id)));
      requireValue(available.length === subjects.length, 'Select subjects from your school configuration.');
      const fields = pick(value, ['assessment_code','type','academic_year','semester','course_name','course_code','duration_minutes','total_marks','pass_marks','instructions','syllabus_coverage','target_classes','start_date','end_date']);
      return checked(await db.from('assessments').insert({ ...fields, school_id: schoolId, created_by: user.id, status: 'draft', is_published: false, is_locked: false }).select().single());
    }
    case 'update': {
      const exam = await assessment(body.id, true);
      const updates = pick(body.updates || {}, ['assessment_code','instructions','status']);
      requireValue(updates.status !== 'published', 'Use Publish Results to validate and lock results.');
      if (updates.status === 'scheduled') await timetableReady(exam);
      if (updates.status === 'marks_pending') requireMarksOpen(exam);
      if (['ongoing', 'marks_pending', 'moderation', 'completed'].includes(updates.status)) await assignmentsReady(exam);
      return checked(await db.from('assessments').update({ ...updates, updated_at: now() }).eq('id', exam.id).select().single());
    }
    case 'delete': {
      const exam = await assessment(body.id, true);
      requireValue(exam.status === 'draft', 'Only draft exams can be deleted.');
      checked(await db.from('assessments').delete().eq('id', exam.id)); return null;
    }
    case 'timetable':
      await assessment(body.assessmentId);
      return checked(await db.from('exam_timetable').select('*').eq('assessment_id', body.assessmentId).order('exam_date'));
    case 'create-session': {
      const entry = body.entry || {};
      const exam = await assessment(entry.assessment_id, true);
      const subject = subjectList(exam).find(s => s.id === entry.subject_id);
      requireValue(subject, 'Choose a subject belonging to this exam.');
      // Older exam JSON used timestamp IDs; timetable.subject_id is a UUID FK.
      // Keep the historical marks key, but resolve the curriculum FK for scheduling.
      let curriculumSubjectId = subject.id;
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(curriculumSubjectId)) {
        const configured = checked(await db.from('curriculum_subjects').select('id')
          .or(`school_id.is.null,school_id.eq.${schoolId}`).eq('name', subject.name).eq('is_active', true).limit(1).maybeSingle());
        requireValue(configured, 'Configure this legacy exam subject in your school settings before scheduling.');
        curriculumSubjectId = configured.id;
      }
      requireValue(entry.exam_date >= exam.start_date && entry.exam_date <= exam.end_date && /^\d{2}:\d{2}(:\d{2})?$/.test(entry.start_time) && /^\d{2}:\d{2}(:\d{2})?$/.test(entry.end_time) && entry.start_time < entry.end_time, 'Choose a valid exam date and time range.');
      requireValue(typeof entry.room === 'string' && entry.room.trim(), 'Choose an exam room.');
      const existing = checked(await db.from('exam_timetable').select('*').eq('assessment_id', exam.id));
      requireValue(!existing.some((t: DbRow) => t.subject_id === entry.subject_id || t.course_name === subject.name), 'This subject is already scheduled.');
      requireValue(!existing.some((t: DbRow) => t.exam_date === entry.exam_date && t.start_time < entry.end_time && t.end_time > entry.start_time), 'Exam sessions for these learners overlap.');
      return checked(await db.from('exam_timetable').insert({ ...pick(entry, ['course_code','exam_date','start_time','end_time','room','batch_section']), assessment_id: exam.id, school_id: schoolId, class_id: exam.target_classes.class_ids[0], subject_id: curriculumSubjectId, course_name: subject.name, duration_minutes: Math.round((Date.parse(`2000-01-01T${entry.end_time}`) - Date.parse(`2000-01-01T${entry.start_time}`)) / 60000), status: 'scheduled' }).select().single());
    }
    case 'delete-session': {
      const entry = await session(body.id, true);
      const marks = checked(await db.from('mark_entries').select('id').eq('assessment_id', entry.assessment_id).limit(1));
      requireValue(!marks.length, 'Sessions cannot be removed after marks entry begins.');
      checked(await db.from('exam_timetable').delete().eq('id', entry.id)); return null;
    }
    case 'assignments': {
      requireValue(body.examTimetableId, 'Exam session is required.');
      await session(body.examTimetableId);
      return checked(await db.from('invigilator_assignments').select('*').eq('exam_timetable_id', body.examTimetableId).order('created_at').order('id'));
    }
    case 'save-invigilation': {
      const exam = await assessment(body.assessmentId, true);
      requireValue(Array.isArray(body.entries) && body.entries.length <= 1000, 'Provide the invigilation assignments.');
      checked(await db.rpc('save_school_exam_invigilation', {p_assessment_id: exam.id, p_school_id: schoolId, p_actor_id: user.id, p_entries: body.entries}));
      return {saved: true};
    }
    case 'assign': {
      const value = body.assignment || {};
      const entry = await session(value.exam_timetable_id, true);
      const educator = checked(await db.from('school_educators').select('id,user_id,first_name,last_name').eq('school_id', schoolId).eq('user_id', value.invigilator_id).eq('account_status', 'active').maybeSingle());
      requireValue(educator, 'Select an active educator from your school.');
      const duplicate=checked(await db.from('invigilator_assignments').select('id').eq('exam_timetable_id',entry.id).eq('invigilator_id',educator.user_id).limit(1));
      requireValue(!duplicate.length,'This teacher is already assigned to this exam session.');
      const conflicts = checked(await db.from('invigilator_assignments').select('id').eq('invigilator_id', educator.user_id).neq('exam_timetable_id',entry.id).eq('duty_date', entry.exam_date).lt('duty_start_time', entry.end_time).gt('duty_end_time', entry.start_time));
      requireValue(!conflicts.length, 'This educator already has an overlapping exam duty.');
      return checked(await db.from('invigilator_assignments').insert({ exam_timetable_id: entry.id, invigilator_id: educator.user_id, invigilator_name: `${educator.first_name} ${educator.last_name}`.trim(), duty_date: entry.exam_date, duty_start_time: entry.start_time, duty_end_time: entry.end_time, assigned_by: user.id }).select().single());
    }
    case 'set-attendance-owner': {
      const entry=await session(body.sessionId,true);
      checked(await db.rpc('set_school_exam_attendance_owner',{p_session_id:entry.id,p_school_id:schoolId,p_actor_id:user.id,p_assignment_id:body.assignmentId}));
      return {saved:true};
    }
    case 'unassign': {
      const duty = checked(await db.from('invigilator_assignments').select('*').eq('id', body.id).maybeSingle());
      requireValue(duty, 'Assignment not found.', 404);
      await session(duty.exam_timetable_id, true);
      checked(await db.from('invigilator_assignments').delete().eq('id', duty.id)); return null;
    }
    case 'subject-attendance': {
      const exam=await assessment(body.assessmentId);
      const subject=subjectList(exam).find(subject=>subject.id===body.subjectId);
      requireValue(subject,'Subject not found in this exam.');
      const learners=await roster(exam);
      const sessions=(exam.published_timetable||[]).filter((entry:DbRow)=>entry.subject_id===subject.id||entry.course_name===subject.name).map((entry:DbRow)=>entry.id);
      return {learners,attendance:subjectAttendance(sessions,learners.map(learner=>learner.id),await examAttendanceRows(db,exam.id))};
    }
    case 'marks': {
      const exam = await assessment(body.assessmentId);
      const entries = await markRows(exam.id, body.subjectId);
      const learners = exam.target_classes?.class_ids?.length ? await roster(exam) : checked(await db.from('zoho_recruiter_learners').select('id,user_id,name,roll_number,admission_number').eq('school_id', schoolId).in('user_id', entries.map((entry: DbRow) => entry.learner_id)));
      return entries.map((entry: DbRow) => {
        const learner = learners.find(l => l.id === entry.learner_record_id || l.user_id === entry.learner_id);
        return { ...entry, learner_id: learner?.id || entry.learner_record_id || entry.learner_id, learners: learner };
      });
    }
    case 'classwise': {
      const exam = await assessment(body.assessmentId);
      const learners = await roster(exam);
      const classes = checked(await db.from('school_classes').select('id,name,grade,section')
        .eq('school_id', schoolId).in('id', exam.target_classes.class_ids).order('section'));
      const entries = await markRows(exam.id);
      return classes.map((classInfo: DbRow) => {
        const members = learners.filter(learner => learner.school_class_id === classInfo.id);
        const marks = entries.flatMap(entry => {
          const learner = members.find(member => member.id === entry.learner_record_id || member.user_id === entry.learner_id);
          return learner ? [{ ...entry, learner_id: learner.id }] : [];
        });
        return { class_id: classInfo.id, class_name: classInfo.name, grade: classInfo.grade,
          section: classInfo.section || '', total_learners: members.length,
          learner_ids: members.map(learner => learner.id), mark_entries: marks };
      });
    }
    case 'save-marks': {
      const entries = body.markEntries;
      requireValue(Array.isArray(entries) && entries.length > 0 && entries.length <= 2000, 'Enter marks for at least one learner (maximum 2000 per save).');
      const exam = await assessment(entries[0].assessment_id, true);
      await assignmentsReady(exam);
      return writeExamMarks(db, user, exam, schoolId, entries);

    }
    case 'moderate': {
      const mark = checked(await db.from('mark_entries').select('*').eq('id', body.markEntryId).maybeSingle());
      requireValue(mark, 'Mark entry not found.', 404);
      await assessment(mark.assessment_id, true);
      const value = body.moderationData || {};
      requireValue(!mark.is_locked && !mark.is_absent && !mark.is_exempt && mark.marks_obtained != null, 'This mark cannot be moderated.');
      requireValue(typeof value.marks_obtained === 'number' && Number.isFinite(value.marks_obtained) && value.marks_obtained >= 0 && value.marks_obtained <= Number(mark.total_marks) && value.moderation_reason?.trim(), 'Enter valid marks and a moderation reason.');
      requireValue(['correction','revaluation','grace_marks','normalization','appeal'].includes(value.moderation_type), 'Select a valid moderation type.');
      // The RPC records the audit log and updates the mark in one transaction.
      return checked(await db.rpc('moderate_school_exam_mark', { p_mark_id: mark.id, p_school_id: schoolId, p_actor_id: user.id, p_marks: value.marks_obtained, p_reason: value.moderation_reason, p_type: value.moderation_type }));
    }
    case 'approve': {
      await assessment(body.assessmentId, true);
      return checked(await db.from('mark_moderation_log').update({ approval_status: 'approved', approved_by: user.id, approved_at: now() }).eq('assessment_id', body.assessmentId).eq('subject_id', body.subjectId).select());
    }
    case 'publish-timetable': {
      await assessment(body.assessmentId, true);
      return checked(await db.rpc('publish_school_exam_timetable', {p_assessment_id:body.assessmentId,p_school_id:schoolId,p_actor_id:user.id}));
    }
    case 'publish': {
      await assessment(body.assessmentId);
      // Completeness checks and locking share the same database transaction.
      return checked(await db.rpc('publish_school_exam', { p_assessment_id: body.assessmentId, p_school_id: schoolId, p_actor_id: user.id }));
    }
    default: throw new SchoolCurriculumError(400, 'Unknown school exam action.');
  }
}
