import { beforeEach, describe, expect, it, vi } from 'vitest';
import { schoolExamAction } from '../school-exams';
import type { SupabaseClient } from '@supabase/supabase-js';
vi.mock('../school-curriculum', () => ({
  resolveCurriculumSchool: vi.fn(async () => ({ schoolId: 'school', isAdmin: true })),
  schoolCurriculumAction: vi.fn(),
  SchoolCurriculumError: class extends Error { constructor(public status: number, message: string) { super(message); } },
}));
import { resolveCurriculumSchool, schoolCurriculumAction } from '../school-curriculum';

describe('school exam API boundary', () => {
  const user = { id: 'actor' };
  beforeEach(() => vi.clearAllMocks());
  it('creates a type through the shared school configuration using the authenticated actor', async () => {
    const db = {} as SupabaseClient;
    const type = { id: 'type', name: 'Unit Test', institution_id: 'school' };
    vi.mocked(schoolCurriculumAction).mockResolvedValueOnce(type);
    await expect(schoolExamAction(db, user, { action: 'school-create-type', name: 'Unit Test', userId: 'spoofed' })).resolves.toEqual(type);
    expect(schoolCurriculumAction).toHaveBeenCalledWith(db, user, { action: 'createAssessmentType', name: 'Unit Test' });
  });
  it('does not allow a teacher to create school assessment types', async () => {
    vi.mocked(resolveCurriculumSchool).mockResolvedValueOnce({ schoolId: 'school', isAdmin: false });
    await expect(schoolExamAction({} as SupabaseClient, user, { action: 'school-create-type', name: 'Unit Test' })).rejects.toThrow('administrator access');
    expect(schoolCurriculumAction).not.toHaveBeenCalled();
  });
  it('resolves legacy timestamp subject IDs to a curriculum UUID for scheduling', async () => {
    const insert = vi.fn();
    const curriculumId = '22222222-2222-4222-8222-222222222222';
    const exam = { id: 'exam', status: 'draft', start_date: '2026-12-01', end_date: '2026-12-10',
      target_classes: { class_ids: ['class'] }, syllabus_coverage: { subjects: [{ id: '1700000000000', name: 'Mathematics' }] } };
    const from = (table: string) => {
      let stored: unknown;
      const chain = {
        select: vi.fn(() => chain), eq: vi.fn(() => chain), or: vi.fn(() => chain), limit: vi.fn(() => chain),
        maybeSingle: async () => ({ data: table === 'assessments' ? exam : { id: curriculumId }, error: null }),
        insert: (row: unknown) => { insert(row); stored = row; return chain; },
        single: async () => ({ data: stored, error: null }),
        then: (resolve: (value: unknown) => void) => resolve({ data: [], error: null }),
      };
      return chain;
    };
    await schoolExamAction({ from } as unknown as SupabaseClient, user, { action: 'school-create-session', entry: {
      assessment_id: 'exam', subject_id: '1700000000000', course_code: '10-A-MAT',
      exam_date: '2026-12-03', start_time: '09:00:00', end_time: '10:00:00', room: 'A1',
    } });
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ subject_id: curriculumId, duration_minutes: 60 }));
  });
  it('rejects a school mismatch before accessing exam data', async () => {
    const from = vi.fn();
    await expect(schoolExamAction({ from } as unknown as SupabaseClient, user, { action: 'school-list', schoolId: 'other' })).rejects.toThrow('School access denied');
    expect(from).not.toHaveBeenCalled();
  });
  it('rejects educators for admin workflow actions', async () => {
    vi.mocked(resolveCurriculumSchool).mockResolvedValueOnce({ schoolId: 'school', isAdmin: false });
    await expect(schoolExamAction({} as SupabaseClient, user, { action: 'school-list' })).rejects.toThrow('administrator access');
  });
  it('does not allow cross-school exam IDs', async () => {
    const chain = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn(async () => ({ data: null, error: null })) };
    const rpc = vi.fn();
    const db = { from: vi.fn(() => chain), rpc } as unknown as SupabaseClient;
    await expect(schoolExamAction(db, user, { action: 'school-publish', assessmentId: 'foreign-exam' })).rejects.toThrow('not found in your school');
    expect(chain.eq).toHaveBeenCalledWith('school_id', 'school'); expect(rpc).not.toHaveBeenCalled();
  });
  it('uses the transaction RPC and authenticated actor to publish', async () => {
    const chain = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn(async () => ({ data: { id: 'exam', status: 'draft' }, error: null })) };
    const rpc = vi.fn(async () => ({ data: { status: 'published' }, error: null }));
    const result = await schoolExamAction({ from: () => chain, rpc } as unknown as SupabaseClient, user, { action: 'school-publish', assessmentId: 'exam', actorId: 'spoof' });
    expect(result.status).toBe('published');
    expect(rpc).toHaveBeenCalledWith('publish_school_exam', { p_assessment_id: 'exam', p_school_id: 'school', p_actor_id: 'actor' });
  });
  it('propagates publication failure without returning success', async () => {
    const chain = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: vi.fn(async () => ({ data: { id: 'exam' }, error: null })) };
    const error = new Error('Enter marks for every learner');
    const rpc = vi.fn(async () => ({ data: null, error }));
    await expect(schoolExamAction({ from: () => chain, rpc } as unknown as SupabaseClient, user, { action: 'school-publish', assessmentId: 'exam' })).rejects.toThrow(error);
  });
});

describe('assigned invigilator attendance boundary',()=>{
 const actor={id:'actor',roles:['school_educator']};
 function database(hasDuty=true){
  const rpc=vi.fn(async()=>({data:null,error:null}));
  const eq=vi.fn().mockReturnThis();
  const from=(table:string)=>{const chain={select:vi.fn().mockReturnThis(),eq,limit:vi.fn().mockReturnThis(),maybeSingle:vi.fn(async()=>({data:table==='school_educators'?{id:'teacher'}:table==='organization_members'?{id:'member'}:table==='exam_timetable'?{id:'session'}:hasDuty?{id:'duty'}:null,error:null}))};eq.mockImplementation(()=>chain);return chain;};
  return {rpc,eq,from};
 }
 it('rejects attendance writes by a teacher not assigned to the session',async()=>{
  const db=database(false);
  await expect(schoolExamAction(db as unknown as SupabaseClient,actor,{action:'school-teacher-save-attendance',sessionId:'session',entries:[]})).rejects.toThrow('assigned invigilator');
  expect(db.rpc).not.toHaveBeenCalled();
 });
 it('passes the authenticated actor and resolved school to the attendance transaction',async()=>{
  const db=database();const entries=[{learner_id:'learner',status:'absent'}];
  await schoolExamAction(db as unknown as SupabaseClient,actor,{action:'school-teacher-save-attendance',sessionId:'session',entries,actorId:'spoof'});
  expect(db.rpc).toHaveBeenCalledWith('save_school_exam_attendance',{p_session_id:'session',p_school_id:'school',p_actor_id:'actor',p_entries:entries});
  expect(db.eq).toHaveBeenCalledWith('school_id','school');
 });
});

it('rejects teacher marks entry after removing the assignment flow',async()=>{
 vi.mocked(resolveCurriculumSchool).mockResolvedValueOnce({schoolId:'school',isAdmin:false});
 const chain={select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),maybeSingle:async()=>({data:{id:'teacher'},error:null})};const rpc=vi.fn();
 await expect(schoolExamAction({from:()=>chain,rpc} as unknown as SupabaseClient,{id:'teacher',roles:['school_educator']},{action:'school-teacher-save-marks',assessmentId:'exam',subjectId:'math',markEntries:[]})).rejects.toThrow('Only school administrators');
 expect(rpc).not.toHaveBeenCalled();
});
it('returns invigilator attendance to the admin marks screen without creating mark entries',async()=>{
 const exam={id:'exam',target_classes:{class_ids:['class']},syllabus_coverage:{subjects:[{id:'math',name:'Mathematics'}]},published_timetable:[{id:'session',subject_id:'math'}]};
 const tables:string[]=[];const db={from:(table:string)=>{tables.push(table);const data=table==='zoho_recruiter_learners'?[{id:'learner',email:'learner@example.test'}]:table==='attendance_records'?[{session_id:'session',learner_id:'learner',status:'absent'}]:[];const q={select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),in:vi.fn().mockReturnThis(),or:vi.fn().mockReturnThis(),order:vi.fn().mockReturnThis(),range:vi.fn().mockReturnThis(),maybeSingle:async()=>({data:exam,error:null}),then:(resolve:(v:unknown)=>void)=>resolve({data,error:null})};return q;}} as unknown as SupabaseClient;
 const result=await schoolExamAction(db,{id:'admin'},{action:'school-subject-attendance',assessmentId:'exam',subjectId:'math'});
 expect(result.attendance).toEqual([{learner_id:'learner',status:'absent'}]);expect(tables).not.toContain('mark_entries');
});
it('does not expose the admin attendance roster operation to teachers',async()=>{
 vi.mocked(resolveCurriculumSchool).mockResolvedValueOnce({schoolId:'school',isAdmin:false});
 await expect(schoolExamAction({} as SupabaseClient,{id:'teacher',roles:['school_educator']},{action:'school-subject-attendance',assessmentId:'exam',subjectId:'math'})).rejects.toThrow('administrator');
});
