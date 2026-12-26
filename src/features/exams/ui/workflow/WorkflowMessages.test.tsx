import '@testing-library/jest-dom/vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import TimetableStep from './TimetableStep';
import ModerationStep from './ModerationStep';
import type {UIExam} from '../../model/useExams';
const exam:UIExam={id:'exam',name:'Term exam',type:'term_exam',grade:'10',academicYear:'2026-2027',startDate:'2026-12-01',endDate:'2026-12-31',status:'draft',createdBy:'admin',createdAt:'',subjects:[{id:'math',name:'Mathematics',totalMarks:100,passingMarks:35,duration:60}],timetable:[],invigilation:[],marks:[]};
const timetableProps={exam,loadData:vi.fn(async()=>{}),updateExam:vi.fn(),setActiveStep:vi.fn(),createTimetableEntry:vi.fn(),deleteTimetableEntry:vi.fn(),allSchoolRooms:[],rooms:[],getClassRoom:vi.fn(async()=>null)};
afterEach(()=>{cleanup();vi.restoreAllMocks();});
it('highlights that a scheduled draft still needs publication',()=>{
 const scheduled:UIExam={...exam,timetable:[{id:'session',subjectId:'math',subjectName:'Mathematics',date:'2026-12-07',startTime:'09:00',endTime:'10:00',room:'A1'}]};
 render(<TimetableStep {...timetableProps} exam={scheduled}/>);
 expect(screen.getByRole('status')).toHaveTextContent('Action required: publish timetable');
 expect(screen.getByRole('status')).toHaveTextContent('educators can record exam attendance');
 expect(screen.getByRole('button',{name:'Publish Timetable'})).toBeEnabled();
});
it('explains why publishing is unavailable before scheduling every subject',()=>{
 render(<TimetableStep {...timetableProps}/>);
 expect(screen.getByRole('status')).toHaveTextContent('Schedule every subject to enable publishing.');
 expect(screen.getByRole('button',{name:'Publish Timetable'})).toBeDisabled();
});
it('confirms publication and restores the action indicator after editing the schedule',()=>{
 const scheduled:UIExam={...exam,timetablePublishedAt:'2026-12-01T00:00:00Z',timetable:[{id:'session',subjectId:'math',subjectName:'Mathematics',date:'2026-12-07',startTime:'09:00',endTime:'10:00',room:'A1'}],publishedTimetable:[{id:'session',assessment_id:'exam',course_name:'Mathematics',course_code:'MATH',exam_date:'2026-12-07',start_time:'09:00:00',end_time:'10:00:00',duration_minutes:60,room:'A1',invigilators:[],status:'scheduled'}]};
 const {rerender}=render(<TimetableStep {...timetableProps} exam={scheduled}/>);
 expect(screen.getByRole('status')).toHaveTextContent('Timetable published');
 expect(screen.queryByRole('button',{name:'Publish Changes'})).not.toBeInTheDocument();
 rerender(<TimetableStep {...timetableProps} exam={{...scheduled,timetable:scheduled.timetable.map(entry=>({...entry,room:'A2'}))}}/>);
 expect(screen.getByRole('status')).toHaveTextContent('Action required: publish timetable changes');
 expect(screen.getByRole('status')).toHaveTextContent('Learners still see the last published schedule.');
 expect(screen.getByRole('button',{name:'Publish Changes'})).toBeEnabled();
});

it('shows missing timetable fields inline without opening a native alert',()=>{
 const alert=vi.spyOn(window,'alert').mockImplementation(()=>{});render(<TimetableStep {...timetableProps}/>);fireEvent.click(screen.getByRole('button',{name:'Add Entry'}));expect(screen.getByRole('alert')).toHaveTextContent('Please complete: Subject, Date, Start time, End time, Room.');expect(screen.getByLabelText('Date *')).toHaveAttribute('aria-invalid','true');expect(alert).not.toHaveBeenCalled();expect(timetableProps.createTimetableEntry).not.toHaveBeenCalled();
});
it('preserves timetable inputs and displays the actual save error inline',async()=>{
 render(<TimetableStep {...timetableProps} createTimetableEntry={vi.fn().mockRejectedValue(new Error('Room is already booked'))}/>);
 fireEvent.change(screen.getByLabelText('Subject *'),{target:{value:'math'}});fireEvent.change(screen.getByLabelText('Date *'),{target:{value:'2026-12-07'}});fireEvent.change(screen.getByLabelText('Start Time *'),{target:{value:'09:00'}});fireEvent.change(screen.getByLabelText('End Time *'),{target:{value:'10:00'}});fireEvent.change(screen.getByLabelText('Room *'),{target:{value:'__MANUAL__'}});fireEvent.change(screen.getByPlaceholderText('Enter room name...'),{target:{value:'A1'}});fireEvent.click(screen.getByRole('button',{name:'Add Entry'}));await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Room is already booked'));expect(screen.getByLabelText('Date *')).toHaveValue('2026-12-07');expect(screen.getByPlaceholderText('Enter room name...')).toHaveValue('A1');
});
it('uses an in-app moderation confirmation and only saves after Continue',async()=>{
 const confirm=vi.spyOn(window,'confirm').mockReturnValue(true);const moderate=vi.fn(async()=>{});
 const withMarks:UIExam={...exam,status:'moderation',marks:[{subjectId:'math',subjectName:'Mathematics',totalMarks:100,learnerMarks:[{learnerId:'learner',learnerName:'Test Learner',rollNumber:'1',marks:40,originalMarks:40,isAbsent:false,isExempt:false,markEntryId:'mark'}]}]};
 render(<ModerationStep exam={withMarks} setActiveStep={vi.fn()} moderateMarks={moderate} approveSubjectModeration={vi.fn()} loadData={vi.fn(async()=>{})} currentUserId="admin"/>);
 fireEvent.click(screen.getByRole('button',{name:'Moderate'}));fireEvent.change(screen.getByDisplayValue('40'),{target:{value:'50'}});fireEvent.change(screen.getByPlaceholderText('Required for changes'),{target:{value:'Answer script rechecked'}});fireEvent.click(screen.getByRole('button',{name:'Save Moderation'}));
 await waitFor(()=>expect(screen.getByRole('dialog',{name:'Confirm mark changes'})).toBeInTheDocument());expect(moderate).not.toHaveBeenCalled();expect(confirm).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Continue and save'}));await waitFor(()=>expect(moderate).toHaveBeenCalledTimes(1));expect(moderate).toHaveBeenCalledWith('mark',expect.objectContaining({marks_obtained:50,moderation_reason:'Answer script rechecked'}));
});

it('preserves a zero original score when reopening an already moderated mark',()=>{
 const withMarks:UIExam={...exam,status:'moderation',marks:[{subjectId:'math',subjectName:'Mathematics',totalMarks:100,learnerMarks:[{learnerId:'learner',learnerName:'Test Learner',rollNumber:'1',marks:5,originalMarks:0,isAbsent:false,isExempt:false,markEntryId:'mark'}]}]};
 render(<ModerationStep exam={withMarks} setActiveStep={vi.fn()} moderateMarks={vi.fn()} approveSubjectModeration={vi.fn()} loadData={vi.fn(async()=>{})} currentUserId="admin"/>);
 fireEvent.click(screen.getByRole('button',{name:'Moderate'}));
 const row=within(screen.getByRole('dialog',{name:'Moderate Marks - Mathematics'})).getByRole('row',{name:/Test Learner/});
 expect(within(row).getAllByRole('cell')[2]).toHaveTextContent(/^0$/);
});
