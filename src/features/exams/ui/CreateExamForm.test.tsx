import '@testing-library/jest-dom/vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import CreateExamForm from './CreateExamForm';
import type {UIExam} from '../model/useExams';
const props={onSave:vi.fn(async()=>{}),onCancel:vi.fn(),assessmentTypes:[{value:'term_exam',label:'Term Exam'}],onCreateAssessmentType:vi.fn(),subjects:[{id:'math',name:'Mathematics'}],grades:['10'],academicYears:['2026-2027'],getSections:()=>['A']};
afterEach(cleanup);
it('removes a subject selection error after adding a subject, without an empty banner',()=>{
 render(<CreateExamForm {...props}/>);fireEvent.click(screen.getByRole('button',{name:'Add Subject'}));expect(screen.getByRole('alert')).toHaveTextContent('Please select a subject');
 const option=screen.getByRole('option',{name:'Mathematics'});fireEvent.change(option.closest('select')!,{target:{value:'Mathematics'}});fireEvent.click(screen.getByRole('button',{name:'Add Subject'}));expect(screen.queryByRole('alert')).not.toBeInTheDocument();expect(screen.getByText('Mathematics')).toBeInTheDocument();
});
it('shows a useful fallback when saving fails with an empty error message',async()=>{
 const exam={id:'exam',name:'Term exam',type:'term_exam',grade:'10',academicYear:'2026-2027',startDate:'2026-12-02',endDate:'2026-12-23',subjects:[{id:'math',name:'Mathematics',totalMarks:100,passingMarks:35,duration:60}],timetable:[],invigilation:[],marks:[],status:'draft',createdBy:'admin',createdAt:''} as UIExam;
 render(<CreateExamForm {...props} editExam={exam} onSave={vi.fn().mockRejectedValue(new Error(''))}/>);fireEvent.click(screen.getByRole('button',{name:'Update Exam'}));await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Failed to save exam. Please retry.'));expect(within(screen.getByRole('alert')).getAllByRole('listitem').every(item=>item.textContent?.trim())).toBe(true);
});
