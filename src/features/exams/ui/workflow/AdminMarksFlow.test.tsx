import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
const attendanceMock=vi.hoisted(()=>vi.fn(async()=>({learners:[{id:'learner',email:'learner@example.test'}],attendance:[{learner_id:'learner',status:'present'}]})));
vi.mock('@/features/assessment/api/examsService',()=>({examsService:{getSubjectAttendance:attendanceMock}}));
import InvigilationStep from './InvigilationStep';
import MarksEntryStep from './MarksEntryStep';
import type {UIExam} from '../../model/useExams';
const exam:UIExam={id:'exam',name:'Mid-term',type:'term_exam',grade:'10',academicYear:'2026-2027',startDate:'2026-12-01',endDate:'2026-12-01',status:'scheduled',createdBy:'admin',createdAt:'',timetablePublishedAt:'2026-12-01',publishedTimetable:[{id:'session',exam_date:'2026-12-01',start_time:'09:00:00',end_time:'10:00:00',room:'101',course_name:'Mathematics'} as never],subjects:[{id:'math',name:'Mathematics',totalMarks:50,passingMarks:20,duration:60}],timetable:[{id:'session',subjectId:'math',subjectName:'Mathematics',date:'2026-12-01',startTime:'09:00',endTime:'10:00',room:'101'}],invigilation:[{id:'duty',timetableEntryId:'session',teacherId:'teacher',teacherName:'Teacher',room:'101',date:'2026-12-01',startTime:'09:00',endTime:'10:00'}],marks:[{subjectId:'math',subjectName:'Mathematics',totalMarks:50,learnerMarks:[{learnerId:'learner',learnerName:'Learner One',rollNumber:'1',marks:30,isAbsent:false,isExempt:false}]}]};
afterEach(()=>{cleanup();vi.restoreAllMocks();});
it('keeps invigilation but removes marks-entry teacher assignment controls',()=>{
 render(<InvigilationStep exam={exam} updateExam={vi.fn()} setActiveStep={vi.fn()} createInvigilationAssignment={vi.fn()} deleteInvigilationAssignment={vi.fn()} teachers={[]}/>);
 expect(screen.queryByText('Assign teachers for marks entry')).not.toBeInTheDocument();
 expect(screen.queryByLabelText('Teacher who enters marks')).not.toBeInTheDocument();
 expect(screen.getByRole('button',{name:/Next: Enter Marks/})).toBeEnabled();
});
it('lets the admin save marks and proceed without a subject submission step',async()=>{
 const save=vi.fn(async()=>{});const load=vi.fn(async()=>[{id:'learner',name:'Learner One',roll_number:'1'}]);
 render(<MarksEntryStep exam={exam} setActiveStep={vi.fn()} loadlearners={load} saveMarks={save} updateExam={vi.fn()}/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Save Marks'})).toBeEnabled());
 expect(screen.queryByRole('button',{name:'Submit subject'})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Save Marks'}));
 await waitFor(()=>expect(save).toHaveBeenCalledWith('exam','math',expect.any(Array)));
 expect(screen.getByRole('button',{name:'Next: Moderation'})).toBeEnabled();
});

it('inherits absent attendance, removes the checkbox and disables marks for absent learners',async()=>{
 attendanceMock.mockResolvedValueOnce({learners:[{id:'learner',email:'learner@example.test'}],attendance:[{learner_id:'learner',status:'absent'}]});
 const load=vi.fn(async()=>[{id:'learner',name:'Learner One',roll_number:'1'}]);
 render(<MarksEntryStep exam={exam} setActiveStep={vi.fn()} loadlearners={load} saveMarks={vi.fn()} updateExam={vi.fn()}/>);
 await waitFor(()=>expect(screen.getByRole('columnheader',{name:'Attendance'})).toBeInTheDocument());
 expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
 expect(screen.getByRole('spinbutton')).toBeDisabled();
 expect(screen.getByRole('spinbutton')).toHaveValue(null);
 expect(screen.getByRole('row',{name:/Learner One/})).toHaveTextContent('Absent');
});
it('blocks marks saving and upload until the invigilator records attendance',async()=>{
 attendanceMock.mockResolvedValueOnce({learners:[{id:'learner',email:'learner@example.test'}],attendance:[]});
 render(<MarksEntryStep exam={exam} setActiveStep={vi.fn()} loadlearners={vi.fn(async()=>[{id:'learner',name:'Learner One'}])} saveMarks={vi.fn()} updateExam={vi.fn()}/>);
 await screen.findByText('Not recorded');
 expect(screen.getByRole('button',{name:'Save Marks'})).toBeDisabled();
 expect(screen.getByRole('button',{name:'Bulk Upload'})).toBeDisabled();
 expect(screen.getByRole('spinbutton')).toBeDisabled();
});

it('ignores uploaded attendance text and keeps the invigilator attendance unchanged',async()=>{
 attendanceMock.mockResolvedValueOnce({learners:[{id:'learner',email:'learner@example.test'}],attendance:[{learner_id:'learner',status:'absent'}]});
 render(<MarksEntryStep exam={exam} setActiveStep={vi.fn()} loadlearners={vi.fn(async()=>[{id:'learner',name:'Learner One'}])} saveMarks={vi.fn()} updateExam={vi.fn()}/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Bulk Upload'})).toBeEnabled());
 let fileInput:HTMLInputElement|undefined;
 vi.spyOn(HTMLInputElement.prototype,'click').mockImplementation(function(this:HTMLInputElement){fileInput=this;});
 fireEvent.click(screen.getByRole('button',{name:'Bulk Upload'}));
 fireEvent.change(fileInput!,{target:{files:[new File(['Email,Attendance,Marks\nlearner@example.test,Present,'],'marks.csv',{type:'text/csv'})]}});
 await screen.findByText(/Bulk upload successful/);
 expect(screen.getByRole('row',{name:/Learner One/})).toHaveTextContent('Absent');
 expect(screen.getByRole('spinbutton')).toBeDisabled();
});

it('lets the administrator select one assigned invigilator as attendance owner',async()=>{
 const choose=vi.fn(async()=>{});const second={...exam.invigilation[0],id:'second',teacherId:'other',teacherName:'Second Teacher'};
 render(<InvigilationStep exam={{...exam,invigilation:[{...exam.invigilation[0],isAttendanceOwner:true},second]}} updateExam={vi.fn()} setActiveStep={vi.fn()} createInvigilationAssignment={vi.fn()} deleteInvigilationAssignment={vi.fn()} teachers={[]} saveInvigilation={choose}/>);
 const owner = screen.getByRole('combobox', {name: 'Second Teacher: attendance access'});
 fireEvent.change(owner, {target: {value: 'assign'}});
 expect(screen.getByRole('dialog', {name: 'Assign attendance responsibility?'})).toBeInTheDocument();
 expect(choose).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button', {name: 'Confirm assignment'}));
 expect(owner).toHaveValue('owner');
 expect(choose).not.toHaveBeenCalled();
 expect(screen.getByRole('button', {name: 'Next: Enter Marks'})).toBeDisabled();
 fireEvent.click(screen.getByRole('button', {name: 'Save changes'}));
 await waitFor(() => expect(choose).toHaveBeenCalledWith('exam', expect.arrayContaining([expect.objectContaining({id: 'second', isAttendanceOwner: true})])));
});
it('keeps failed invigilation saves as an editable draft', async () => {
 const save = vi.fn().mockRejectedValue(new Error('Teacher has an overlapping duty.'));
 const second = {...exam.invigilation[0], id: 'second', teacherId: 'other', teacherName: 'Second Teacher'};
 render(<InvigilationStep exam={{...exam, invigilation: [{...exam.invigilation[0], isAttendanceOwner: true}, second]}} updateExam={vi.fn()} setActiveStep={vi.fn()} createInvigilationAssignment={vi.fn()} deleteInvigilationAssignment={vi.fn()} teachers={[]} saveInvigilation={save}/>);
 fireEvent.change(screen.getByRole('combobox', {name: 'Second Teacher: attendance access'}), {target: {value: 'assign'}});
 fireEvent.click(screen.getByRole('button', {name: 'Confirm assignment'}));
 fireEvent.click(screen.getByRole('button', {name: 'Save changes'}));
 await screen.findByText('Teacher has an overlapping duty.');
 expect(screen.getByRole('combobox', {name: 'Second Teacher: attendance access'})).toHaveValue('owner');
 fireEvent.click(screen.getByRole('button', {name: 'Discard changes'}));
 expect(screen.getByRole('combobox', {name: 'Second Teacher: attendance access'})).not.toHaveValue('owner');
 expect(screen.getByRole('button', {name: 'Save changes'})).toBeDisabled();
});
