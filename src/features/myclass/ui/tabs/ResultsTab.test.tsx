import '@testing-library/jest-dom/vitest';
import {cleanup,render,screen,within} from '@testing-library/react';
import {afterEach,it,expect} from 'vitest';
import ResultsTab from './ResultsTab';
import type {SchoolLearnerResult} from '../../model/learnerResults';
const math:SchoolLearnerResult={id:'math',assessment_id:'exam',assessment_code:'Term exam',type:'term_exam',exam_date:'2026-11-20',subject_name:'Mathematics',marks_obtained:0,total_marks:100,percentage:0,is_pass:false,is_absent:false,is_exempt:false,is_moderated:false};
afterEach(cleanup);
it('preserves zero, absent and exempt result meanings',()=>{
 render(<ResultsTab results={[math,{...math,id:'absent',subject_name:'English',is_absent:true},{...math,id:'exempt',subject_name:'Science',is_exempt:true}]}/>);
 const row=screen.getByRole('rowheader',{name:'Mathematics'}).closest('tr')!;expect(within(row).getByText('0')).toBeInTheDocument();expect(within(row).getByText('Fail')).toBeInTheDocument();expect(within(screen.getByRole('table')).getByText('Absent')).toBeInTheDocument();expect(within(screen.getByRole('table')).getByText('Exempt')).toBeInTheDocument();
});
it('shows all subjects and their average without search or outcome filters',()=>{
 render(<ResultsTab results={[math,{...math,id:'eng',subject_name:'English',marks_obtained:80,is_pass:true}]}/>);
 expect(screen.getByText('40.0%')).toBeInTheDocument();expect(screen.getByRole('rowheader',{name:'Mathematics'})).toBeInTheDocument();expect(screen.getByRole('rowheader',{name:'English'})).toBeInTheDocument();expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
});
it('shows a static asterisk and note without a review popup',()=>{
 render(<ResultsTab results={[{...math,marks_obtained:5,original_marks:0,is_moderated:true,moderation_reason:'Rechecked answer script'}]}/>);
 expect(screen.getByText('5')).toBeInTheDocument();expect(screen.getByLabelText('Moderated marks')).toHaveTextContent('*');expect(screen.getByText('Moderated marks.')).toBeInTheDocument();
 expect(screen.queryByRole('button',{name:/Review moderated marks/})).not.toBeInTheDocument();expect(screen.queryByRole('dialog')).not.toBeInTheDocument();expect(screen.queryByText(/Original marks/)).not.toBeInTheDocument();expect(screen.queryByText(/Select the marked score/)).not.toBeInTheDocument();
});
it('shows an empty state and does not invent an average for no results',()=>{
 render(<ResultsTab results={[]}/>);expect(screen.getByText('No results published yet')).toBeInTheDocument();expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('shows a grade from published marks even when no grade was stored',()=>{
 render(<ResultsTab results={[{...math,marks_obtained:50,is_pass:true,grade:undefined}]}/>);
 const row=screen.getByRole('rowheader',{name:'Mathematics'}).closest('tr')!;
 expect(within(row).getByText('C')).toBeInTheDocument();
});
