import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
const mock=vi.hoisted(()=>({attendance:vi.fn(),saveAttendance:vi.fn(),success:vi.fn()}));
vi.mock('react-hot-toast',()=>({default:{success:mock.success}}));
vi.mock('../api/teacherExamService',()=>({teacherExamService:mock}));
import TeacherAttendanceDialog from './TeacherAttendanceDialog';
afterEach(()=>{cleanup();vi.clearAllMocks();});
function show(readOnly=false){
 mock.attendance.mockResolvedValue({exam:{assessment_code:'Mid-term'},session:{course_name:'Mathematics'},learners:[{id:'a',name:'Learner A',email:'a@example.test',roll_number:'1'},{id:'b',name:'Learner B',email:'b@example.test',roll_number:'2'}],attendance:[],readOnly,reason:readOnly?'Attendance opens when the exam session starts (IST).':''});
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><TeacherAttendanceDialog sessionId="session" onClose={vi.fn()}/></QueryClientProvider>);
}
it('does not assume presence and prevents saving an incomplete attendance sheet',async()=>{
 show();const select=await screen.findByRole('combobox',{name:'Attendance for Learner A'});
 expect(select).toHaveValue('');fireEvent.click(screen.getByRole('button',{name:'Save attendance'}));
 expect(screen.getByRole('alert')).toHaveTextContent('Mark attendance for every learner');expect(mock.saveAttendance).not.toHaveBeenCalled();
});
it('saves attendance explicitly and preserves selections after a failed save',async()=>{
 mock.saveAttendance.mockRejectedValueOnce(new Error('Save unavailable'));show();
 const select=await screen.findByRole('combobox',{name:'Attendance for Learner B'});
 fireEvent.click(screen.getByRole('button',{name:'Mark all present'}));fireEvent.change(select,{target:{value:'absent'}});
 fireEvent.click(screen.getByRole('button',{name:'Save attendance'}));
 await waitFor(()=>expect(mock.saveAttendance).toHaveBeenCalledWith('session',[{learner_id:'a',status:'present'},{learner_id:'b',status:'absent'}]));
 expect(await screen.findByRole('alert')).toHaveTextContent('Save unavailable');expect(select).toHaveValue('absent');expect(mock.success).not.toHaveBeenCalled();
});
it('shows server attendance restrictions without exposing an editable sheet',async()=>{
 show(true);await screen.findByText('Learner A');expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'Upload CSV'})).not.toBeInTheDocument();
 expect(screen.queryByRole('button',{name:'Save attendance'})).not.toBeInTheDocument();
 expect(screen.getByRole('status')).toHaveTextContent('Attendance opens when the exam session starts');
});
it('loads CSV attendance for review without saving automatically',async()=>{
 show();await screen.findByRole('combobox',{name:'Attendance for Learner A'});
 const csv='Roll,Learner,Email,Attendance\n1,Learner A,a@example.test,present\n2,Learner B,b@example.test,absent';
 fireEvent.change(screen.getByLabelText('Upload attendance CSV'),{target:{files:[new File([csv],'attendance.csv',{type:'text/csv'})]}});
 expect(await screen.findByRole('status')).toHaveTextContent('2 attendance rows loaded');
 expect(screen.getByRole('combobox',{name:'Attendance for Learner B'})).toHaveValue('absent');
 expect(mock.saveAttendance).not.toHaveBeenCalled();
});
it('rejects unknown emails without changing attendance',async()=>{
 show();await screen.findByRole('combobox',{name:'Attendance for Learner A'});
 fireEvent.change(screen.getByLabelText('Upload attendance CSV'),{target:{files:[new File(['Roll,Learner,Email,Attendance\n1,Other Learner,other@example.test,present'],'wrong.csv')]}});
 expect(await screen.findByRole('alert')).toHaveTextContent('email does not match');
 expect(screen.getByRole('combobox',{name:'Attendance for Learner A'})).toHaveValue('');
});
it('distinguishes repeated rolls by section, sorts sections and updates progress',async()=>{
 mock.attendance.mockResolvedValue({exam:{assessment_code:'Mid-term'},session:{course_name:'Mathematics'},learners:[{id:'b',name:'Learner B',email:'b@example.test',roll_number:'1',grade:'10',section:'B'},{id:'a',name:'Learner A',email:'a@example.test',roll_number:'1',grade:'10',section:'A'}],attendance:[],readOnly:false,reason:''});
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><TeacherAttendanceDialog sessionId="session" onClose={vi.fn()}/></QueryClientProvider>);
 await screen.findByText('a@example.test');
 expect(screen.getByRole('columnheader',{name:'Class / Section'})).toBeInTheDocument();
 expect(screen.getAllByRole('row')[1]).toHaveTextContent('Learner A');
 expect(screen.getAllByRole('row')[1]).toHaveTextContent('10 A');
 expect(screen.getAllByRole('row')[2]).toHaveTextContent('10 B');
 expect(screen.getByText(/2 learners/)).toHaveTextContent('0 marked');
 fireEvent.change(screen.getByRole('combobox',{name:'Attendance for Learner A'}),{target:{value:'absent'}});
 expect(screen.getByText(/2 learners/)).toHaveTextContent('1 marked');
 expect(screen.getByText(/2 learners/)).toHaveTextContent('1 remaining');
});

it('renders published results as view-only even when a stale readOnly flag is false',async()=>{
 mock.attendance.mockResolvedValue({exam:{assessment_code:'Mid-term',status:'published',is_published:true},session:{course_name:'Mathematics'},learners:[{id:'a',name:'Learner A'}],attendance:[{learner_id:'a',status:'present'}],readOnly:false,reason:''});
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><TeacherAttendanceDialog sessionId="session" onClose={vi.fn()}/></QueryClientProvider>);
 await screen.findByText('Learner A');expect(screen.getByRole('status')).toHaveTextContent('Results are published');
 expect(screen.queryByRole('combobox')).not.toBeInTheDocument();expect(screen.getByText('Present')).toBeInTheDocument();
 for(const name of ['Upload CSV','Save attendance','Mark all present'])expect(screen.queryByRole('button',{name})).not.toBeInTheDocument();
 expect(mock.saveAttendance).not.toHaveBeenCalled();
});

it('shows the success toast only after attendance is saved successfully',async()=>{
 mock.saveAttendance.mockResolvedValueOnce({saved:true});show();
 await screen.findByRole('combobox',{name:'Attendance for Learner A'});
 fireEvent.click(screen.getByRole('button',{name:'Mark all present'}));
 expect(mock.success).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Save attendance'}));
 await waitFor(()=>expect(mock.success).toHaveBeenCalledWith('Attendance saved successfully.',{id:'exam-attendance-session'}));
 expect(mock.success).toHaveBeenCalledTimes(1);
});

it('shows view-only attendance to a non-owner even if the generic readOnly flag is false',async()=>{
 mock.attendance.mockResolvedValue({exam:{assessment_code:'Mid-term',status:'scheduled'},session:{course_name:'Mathematics'},learners:[{id:'a',name:'Learner A'}],attendance:[{learner_id:'a',status:'present'}],canMarkAttendance:false,readOnly:false,reason:'Only the attendance owner can record attendance. You can view the saved attendance here.'});
 render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><TeacherAttendanceDialog sessionId="session" onClose={vi.fn()}/></QueryClientProvider>);
 await screen.findByText('Learner A');expect(screen.getByText('Present')).toBeInTheDocument();expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
 for(const name of ['Upload CSV','Save attendance','Mark all present'])expect(screen.queryByRole('button',{name})).not.toBeInTheDocument();
});
