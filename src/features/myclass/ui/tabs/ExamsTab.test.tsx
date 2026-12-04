import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import ExamsTab from './ExamsTab';
afterEach(()=>{cleanup();vi.useRealTimers();});
it('shows published past sessions in their month by default',()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-04T08:00:00+05:30'));
 render(<ExamsTab groupedExams={[{assessment_id:'exam',assessment_code:'Term Exam',type:'term_exam',overall_total_marks:50,subjects:[{id:'session',assessment_id:'exam',assessment_code:'Term Exam',type:'term_exam',subject_name:'Mathematics',exam_date:'2026-12-02',start_time:'09:00:00',end_time:'10:00:00',duration_minutes:60,total_marks:50,room:'Room 101'}]}]}/>);
 expect(screen.getByRole('combobox',{name:'Exam status'})).toHaveValue('all');
 expect(screen.getAllByText('Mathematics').length).toBeGreaterThan(0);
 expect(screen.queryByText('No timetable published yet.')).not.toBeInTheDocument();
});
