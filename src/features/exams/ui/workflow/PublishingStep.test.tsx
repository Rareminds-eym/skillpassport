import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const prefs=vi.hoisted(()=>({fetch:vi.fn()}));
vi.mock('@/shared/api/apiClient',()=>({apiPost:prefs.fetch}));
beforeEach(()=>{prefs.fetch.mockResolvedValue({data:[{id:'4',enabled:true}]});});
import PublishingStep from './PublishingStep';
import type { UIExam } from '../../model/useExams';

const exam: UIExam = {
  id: 'exam', name: 'Term exam', type: 'term_exam', grade: '10', academicYear: '2026-2027',
  startDate: '2026-12-01', endDate: '2026-12-10', status: 'marks_pending', createdBy: 'admin', createdAt: '',
  subjects: [{ id: 'math', name: 'Mathematics', totalMarks: 50, passingMarks: 20, duration: 60 }],
  timetable: [{ id: 'session', subjectId: 'math', subjectName: 'Mathematics', date: '2026-12-01', startTime: '09:00', endTime: '10:00' }],
  invigilation: [{ id: 'duty', timetableEntryId: 'session', teacherId: 'teacher', teacherName: 'Teacher', room: 'A1', date: '2026-12-01', startTime: '09:00', endTime: '10:00' }],
  marks: [{ subjectId: 'math', subjectName: 'Mathematics', totalMarks: 50, learnerMarks: [
    { learnerId: 'learner', learnerName: 'Learner', rollNumber: '1', marks: 0, isAbsent: false, isExempt: false },
  ] }],
};
afterEach(() => vi.restoreAllMocks());
function confirmDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Publish Results' }));
  return within(screen.getByRole('dialog'));
}
describe('publishing results', () => {
  it('requires explicit review confirmation', async () => {
    render(<PublishingStep exam={exam} setActiveStep={vi.fn()} updateExam={vi.fn()} />);
    const dialog = confirmDialog();
    expect(dialog.getByRole('button', { name: 'Publish Results' })).toBeDisabled();
    fireEvent.click(dialog.getByRole('checkbox'));
    await waitFor(()=>expect(dialog.getByRole('button', { name: 'Publish Results' })).toBeEnabled());
  });
  it('keeps the confirmation open and does not show results after a failed save', async () => {
    const next = vi.fn();
    const update = vi.fn().mockRejectedValue(new Error('Publication unavailable'));
    render(<PublishingStep exam={exam} setActiveStep={next} updateExam={update} />);
    const dialog = confirmDialog(); fireEvent.click(dialog.getByRole('checkbox'));
    await waitFor(()=>expect(dialog.getByRole('button', {name:'Publish Results'})).toBeEnabled());
    fireEvent.click(dialog.getByRole('button', { name: 'Publish Results' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Publication unavailable'));
    expect(next).not.toHaveBeenCalled(); expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
  it('waits for the server before opening results', async () => {
    let finish!: () => void; const next = vi.fn();
    const update = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    render(<PublishingStep exam={exam} setActiveStep={next} updateExam={update} />);
    const dialog = confirmDialog(); fireEvent.click(dialog.getByRole('checkbox'));
    await waitFor(()=>expect(dialog.getByRole('button', {name:'Publish Results'})).toBeEnabled());
    fireEvent.click(dialog.getByRole('button', { name: 'Publish Results' }));
    expect(next).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(next).toHaveBeenCalledWith('results');
  });
});

it('warns when result notifications are disabled independently of exam notifications',async()=>{
 prefs.fetch.mockResolvedValueOnce({data:[{id:'3',enabled:true},{id:'4',enabled:false}]});
 render(<PublishingStep exam={exam} setActiveStep={vi.fn()} updateExam={vi.fn()}/>);
 const dialog=confirmDialog();
 await waitFor(()=>expect(dialog.getByRole('status')).toHaveTextContent('Result Publishing is turned off'));
 expect(dialog.getByRole('status')).toHaveTextContent('no notifications will be sent');
 fireEvent.click(dialog.getByRole('checkbox'));
 expect(dialog.getByRole('button',{name:'Publish Results'})).toBeEnabled();
});
it('keeps result notifications enabled when only exam notifications are disabled',async()=>{
 prefs.fetch.mockResolvedValueOnce({data:[{id:'3',enabled:false},{id:'4',enabled:true}]});
 render(<PublishingStep exam={exam} setActiveStep={vi.fn()} updateExam={vi.fn()}/>);
 const dialog=confirmDialog();
 await waitFor(()=>expect(dialog.getByRole('status')).toHaveTextContent('Result Publishing is enabled'));
});
