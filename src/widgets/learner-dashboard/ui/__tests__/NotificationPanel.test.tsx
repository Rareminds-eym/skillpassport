import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
const f=vi.hoisted(()=>({navigate:vi.fn(),read:vi.fn(),close:vi.fn(),items:[] as any[]}));
vi.mock('react-router-dom',()=>({useNavigate:()=>f.navigate}));
vi.mock('@/shared/model/authStore',()=>({useUser:()=>({id:'owner'})}));
vi.mock('@/features/notifications',async()=>({assignmentNotificationTarget:(await import('@/features/notifications/model/assignmentNotificationTarget')).assignmentNotificationTarget,useNewNotificationToast:(await import('@/features/notifications/model/useNewNotificationToast')).useNewNotificationToast,useNotifications:()=>({items:f.items,markRead:f.read,markAllRead:vi.fn(),remove:vi.fn(),loadMore:vi.fn(),unreadCount:1,hasMore:false,loading:false,error:null})}));
import NotificationPanel from '../NotificationPanel';
beforeEach(()=>{vi.clearAllMocks();f.items=[{id:'alert',type:'new_opportunity',title:'Matching opening',message:'Your evaluated learning qualifies',read:false,created_at:new Date().toISOString(),opportunity_id:'11111111-1111-4111-8111-111111111111',learning_requirements_version:2}];});
afterEach(cleanup);
it('opens the job identified by typed notification references',()=>{
 render(<NotificationPanel isOpen onClose={f.close}/>);fireEvent.click(screen.getByText('Matching opening'));
 expect(f.navigate).toHaveBeenCalledWith('/learner/opportunities',{state:{selectedOpportunityId:f.items[0].opportunity_id}});expect(f.read).toHaveBeenCalledWith('alert');expect(f.close).toHaveBeenCalledOnce();
});
it('keeps old notifications without a job reference usable',()=>{
 delete f.items[0].opportunity_id;render(<NotificationPanel isOpen onClose={f.close}/>);fireEvent.click(screen.getByText('Matching opening'));
 expect(f.navigate).toHaveBeenCalledWith('/learner/opportunities',undefined);
});
it('does not change unrelated notification destinations',()=>{
 f.items[0].type='interview_scheduled';render(<NotificationPanel isOpen onClose={f.close}/>);fireEvent.click(screen.getByText('Matching opening'));
 expect(f.navigate).toHaveBeenCalledWith('/learner/applications');
});

it('opens an evaluated assignment result from its notification',()=>{
 window.history.replaceState({},'', '/learner/dashboard');
 const id='11111111-1111-4111-8111-111111111111';
 f.items=[{...f.items[0],type:'assignment_evaluated',title:'Your results are ready',metadata:{course_id:id,result_id:id}}];
 render(<NotificationPanel isOpen onClose={f.close}/>);
 fireEvent.click(screen.getByText('Your results are ready'));
 expect(f.navigate).toHaveBeenCalledWith(`/learner/courses/${id}/learn?panel=assignments&result_id=${id}`);
 expect(f.read).toHaveBeenCalledWith('alert');
});

it('opens the Exams tab and marks a published timetable notification as read',()=>{
 f.items=[{...f.items[0],type:'exam_timetable_published',title:'Exam timetable published'}];
 render(<NotificationPanel isOpen onClose={f.close}/>);fireEvent.click(screen.getByText('Exam timetable published'));
 expect(f.navigate).toHaveBeenCalledWith('/learner/my-class?tab=exams');
 expect(f.read).toHaveBeenCalledWith('alert');expect(f.close).toHaveBeenCalledOnce();
});

it('opens Results from the exam result notification',()=>{
 f.items=[{...f.items[0],type:'exam_results_published',title:'Your exam results are ready'}];
 render(<NotificationPanel isOpen onClose={f.close}/>);fireEvent.click(screen.getByText('Your exam results are ready'));
 expect(f.navigate).toHaveBeenCalledWith('/learner/my-class?tab=results');
 expect(f.read).toHaveBeenCalledWith('alert');expect(f.close).toHaveBeenCalledOnce();
});

it('opens the Mentor tab when a mentor_assigned notification is clicked',()=>{
 f.items=[{...f.items[0],type:'mentor_assigned',title:'Faculty Mentor Assigned',message:'You have been assigned to Seema Kr as your mentor.',action_url:'/learner/my-class?tab=mentor'}];
 render(<NotificationPanel isOpen onClose={f.close}/>);
 fireEvent.click(screen.getByRole('button',{name:/Courses/i}));
 fireEvent.click(screen.getByText('Faculty Mentor Assigned'));
 expect(f.navigate).toHaveBeenCalledWith('/learner/my-class?tab=mentor');
 expect(f.read).toHaveBeenCalledWith('alert');
 expect(f.close).toHaveBeenCalledOnce();
});

it('navigates to digital portfolio when profile approval/rejection notifications are clicked',()=>{
 f.items=[
  {id:'n-app',type:'certificate_approved',title:'Certificate Approved',message:'Your certificate "AWS Cloud" has been approved',read:false,created_at:new Date().toISOString()},
  {id:'n-rej',type:'technical_skill_rejected',title:'Technical Skill Rejected',message:'Your technical skill "React" was rejected',read:false,created_at:new Date().toISOString()},
 ];
 render(<NotificationPanel isOpen onClose={f.close}/>);
 fireEvent.click(screen.getByText('Certificate Approved'));
 expect(f.navigate).toHaveBeenCalledWith('/learner/digital-portfolio');
 expect(f.read).toHaveBeenCalledWith('n-app');
 expect(f.close).toHaveBeenCalledOnce();
});
