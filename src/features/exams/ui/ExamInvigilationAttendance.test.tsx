import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
const mock=vi.hoisted(()=>({list:vi.fn()}));
vi.mock('../api/teacherExamService',()=>({teacherExamService:{list:mock.list}}));
vi.mock('./TeacherAttendanceDialog',()=>({default:({sessionId}:{sessionId:string})=><div role="dialog" aria-label="Exam attendance">Session: {sessionId}</div>}));
import ExamInvigilationAttendance from './ExamInvigilationAttendance';
afterEach(cleanup);
it('shows assigned exam sessions and opens attendance for the selected session',async()=>{
 mock.list.mockResolvedValue({duties:[{id:'d',exam_timetable:{id:'s',course_name:'Mathematics',exam_date:'2026-12-02',start_time:'17:53:00',end_time:'19:53:00',room:'Room 101',assessments:{assessment_code:'Mid-term'}}}],assignments:[]});
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><ExamInvigilationAttendance/></QueryClientProvider>);
 expect(await screen.findByText('Mathematics')).toBeInTheDocument();
 expect(screen.getByText('5:53 PM - 7:53 PM')).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'View / Mark attendance'}));
 expect(screen.getByRole('dialog',{name:'Exam attendance'})).toHaveTextContent('Session: s');
});
