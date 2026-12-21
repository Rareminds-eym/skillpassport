import {resultGrade} from './learnerResults';
import {describe,it,expect} from 'vitest';
import {filterResultSubjects,groupResultReports,reportAverage,resultOutcome,resultPercentage,type SchoolLearnerResult} from './learnerResults';
const row:SchoolLearnerResult={id:'math',assessment_id:'exam',assessment_code:'Term exam',type:'term_exam',exam_date:'2026-11-20',subject_name:'Mathematics',marks_obtained:0,total_marks:100,percentage:0,is_pass:false,is_absent:false,is_exempt:false,is_moderated:false};
describe('published learner result presentation',()=>{
 it('keeps real zero marks distinct from absent, exempt and missing marks',()=>{
  expect(resultPercentage(row)).toBe(0);expect(resultOutcome(row)).toBe('fail');
  for(const value of [{...row,is_absent:true},{...row,is_exempt:true},{...row,marks_obtained:undefined}])expect(resultPercentage(value)).toBeNull();
  expect(resultOutcome({...row,is_absent:true,is_pass:true})).toBe('absent');expect(resultOutcome({...row,is_exempt:true})).toBe('exempt');expect(resultOutcome({...row,marks_obtained:null})).toBe('pending');
 });
 it('uses the final reviewed score and excludes non-scored rows from the average',()=>{
  const rows=[{...row,marks_obtained:82},{...row,marks_obtained:75},{...row,marks_obtained:38,original_marks:35,is_moderated:true,percentage:35},{...row,is_absent:true},{...row,is_exempt:true}];
  expect(reportAverage(rows)).toBe(65);expect(reportAverage([{...row,is_absent:true}])).toBeNull();
 });
 it('does not invent pass thresholds from percentages',()=>{
  expect(resultOutcome({...row,marks_obtained:38,is_pass:true})).toBe('pass');expect(resultOutcome({...row,marks_obtained:80,is_pass:false})).toBe('fail');
 });
 it('groups by exam identity and sorts newest reports without changing source rows',()=>{
  const rows=[row,{...row,id:'english',subject_name:'English'},{...row,assessment_id:'new',exam_date:'2026-12-01'}];const copy=[...rows];const groups=groupResultReports(rows);expect(groups[0].id).toBe('new');expect(groups[1].subjects.map(value=>value.subject_name)).toEqual(['English','Mathematics']);expect(rows).toEqual(copy);
 });
 it('combines subject search and outcome filters',()=>{
  const rows=[row,{...row,id:'eng',subject_name:'English',is_pass:true}];expect(filterResultSubjects(rows,' MATH ','fail')).toEqual([row]);expect(filterResultSubjects(rows,'math','pass')).toEqual([]);
 });
});

it('uses the same grade bands as the admin chart based on final marks',()=>{
 for(const [marks,grade] of [[90,'A+'],[89.9,'A'],[80,'A'],[70,'B+'],[60,'B'],[50,'C'],[35,'D']] as const)expect(resultGrade({...row,marks_obtained:marks,total_marks:100,is_pass:true})).toBe(grade);
 expect(resultGrade({...row,marks_obtained:25,total_marks:50,is_pass:true})).toBe('C');
 expect(resultGrade({...row,marks_obtained:80,is_pass:false})).toBe('F');
 expect(resultGrade({...row,marks_obtained:5,original_marks:0,is_pass:true})).toBe('D');
 for(const result of [{...row,is_absent:true},{...row,is_exempt:true},{...row,marks_obtained:null},{...row,is_pass:null}])expect(resultGrade(result)).toBeNull();
});
