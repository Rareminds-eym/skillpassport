import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({navigate: vi.fn(), read: vi.fn(), close: vi.fn(), mode:'assignment' as 'assignment'|'duty'|'mentee'|'intervention'}));
vi.mock('react-router-dom', () => ({useNavigate: () => mocks.navigate}));
vi.mock('@/features/notifications', async () => ({
  assignmentNotificationTarget: (await import('@/features/notifications/model/assignmentNotificationTarget')).assignmentNotificationTarget,
  useNotifications: () => {
    const item = mocks.mode === 'duty'
      ? {id:'notice',type:'exam_duty_assigned',title:'Assignment sent',message:'Duty assigned.',read:false,created_at:new Date().toISOString()}
      : mocks.mode === 'mentee'
        ? {id:'notice',type:'mentee_assigned',title:'New Mentee Assigned',message:'john has been assigned to you as a mentee.',read:false,created_at:new Date().toISOString(),action_url:'/educator/my-mentees'}
        : mocks.mode === 'intervention'
          ? {id:'notice',type:'intervention_assigned',title:'New Intervention Note Assigned',message:'An intervention note was created for john.',read:false,created_at:new Date().toISOString(),action_url:'/educator/my-mentees'}
          : {id:'notice',type:'assignment_allocation_complete',title:'Assignment sent',message:'Planning assigned to 2 learners.',read:false,created_at:new Date().toISOString(),metadata:{course_id:'11111111-1111-4111-8111-111111111111'}};
    return {items:[item],unreadCount:1,loading:false,markRead:mocks.read,markAllRead:vi.fn()};
  },
}));
import NotificationPanel from '../NotificationPanel';
afterEach(() => {cleanup(); vi.clearAllMocks(); mocks.mode='assignment';});
it('includes allocation summaries in Assignments and opens the course assignment panel', () => {
  window.history.replaceState({}, '', '/educator/dashboard');
  render(<NotificationPanel isOpen onClose={mocks.close} educatorEmail="teacher@example.test"/>);
  fireEvent.click(screen.getByRole('button',{name:/Assignments/}));
  expect(screen.getByText('Assignment sent')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Open assignment'}));
  expect(mocks.navigate).toHaveBeenCalledWith('/educator/courses/11111111-1111-4111-8111-111111111111/learn?panel=assignments');
  expect(mocks.read).toHaveBeenCalledWith('notice');
  expect(mocks.close).toHaveBeenCalledOnce();
});

it('opens assigned invigilation duties from the exam notification',()=>{
 mocks.mode='duty';
 render(<NotificationPanel isOpen onClose={mocks.close} educatorEmail="teacher@example.test"/>);
 fireEvent.click(screen.getByRole('button',{name:'View exam duty'}));
 expect(mocks.navigate).toHaveBeenCalledWith('/educator/mark-attendance?tab=exams');
 expect(mocks.read).toHaveBeenCalledWith('notice');expect(mocks.close).toHaveBeenCalledOnce();
});

it('includes mentee_assigned in Learners filter and navigates to My Mentees',()=>{
 mocks.mode='mentee';
 render(<NotificationPanel isOpen onClose={mocks.close} educatorEmail="teacher@example.test"/>);
 fireEvent.click(screen.getByRole('button',{name:/Learners/}));
 expect(screen.getByText('New Mentee Assigned')).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'View My Mentees'}));
  expect(mocks.navigate).toHaveBeenCalledWith('/educator/my-mentees');
  expect(mocks.read).toHaveBeenCalledWith('notice');
  expect(mocks.close).toHaveBeenCalledOnce();
});

it('includes intervention_assigned in Learners filter and navigates to My Mentees',()=>{
 mocks.mode='intervention';
 render(<NotificationPanel isOpen onClose={mocks.close} educatorEmail="teacher@example.test"/>);
 fireEvent.click(screen.getByRole('button',{name:/Learners/}));
 expect(screen.getByText('New Intervention Note Assigned')).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'View Intervention Notes'}));
 expect(mocks.navigate).toHaveBeenCalledWith('/educator/my-mentees');
 expect(mocks.read).toHaveBeenCalledWith('notice');
 expect(mocks.close).toHaveBeenCalledOnce();
});
