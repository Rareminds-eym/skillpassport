import {expect,it} from 'vitest';
import * as Papa from 'papaparse';
import {downloadAttendanceCsv,parseAttendanceCsv} from './attendanceCsv';
const learners=[{id:'a',name:'Shah, Aarav',email:'aarav@example.test',roll_number:'1'},{id:'b',name:'Diya "Patel"',email:'diya@example.test',roll_number:'1'}];
it('round trips quoted names and duplicate roll numbers by email without exposing UUID columns',()=>{
 const csv=downloadAttendanceCsv(learners,{a:'present',b:'absent'});
 expect(parseAttendanceCsv(csv,learners)).toEqual({a:'present',b:'absent'});
 expect(Papa.parse<string[]>(csv).data[0]).toEqual(['Roll','Learner','Email','Attendance (P=Present, A=Absent)']);
 expect(parseAttendanceCsv(csv.replace('aarav@example.test',' AARAV@example.test '),learners).a).toBe('present');
});
it('rejects unknown emails, duplicate rows, ambiguous roster emails and invalid statuses',()=>{
 const csv=downloadAttendanceCsv(learners,{a:'present',b:'absent'});
 expect(()=>parseAttendanceCsv(csv,[learners[0]])).toThrow('email does not match');
 expect(()=>parseAttendanceCsv(downloadAttendanceCsv([learners[0],learners[0]],{a:'present'}),learners)).toThrow('duplicate learner');
 expect(()=>parseAttendanceCsv(csv,[learners[0],{...learners[1],email:learners[0].email}])).toThrow('same email');
 expect(()=>parseAttendanceCsv(downloadAttendanceCsv(learners,{a:'present'}),learners)).toThrow('P (present) or A (absent)');
});
it('rejects empty or malformed templates and escapes spreadsheet formulas',()=>{
 expect(()=>parseAttendanceCsv('Learner,Attendance\nA,present',learners)).toThrow('Missing CSV columns');
 expect(()=>parseAttendanceCsv(downloadAttendanceCsv([],{}),[])).toThrow('no learners');
 const csv=downloadAttendanceCsv([{id:'a',name:'=1+1',email:'aarav@example.test'}],{a:'present'});
 expect(Papa.parse<string[]>(csv).data[1][1]).toBe("'=1+1");
});

it('accepts existing full-word attendance files and lowercase codes',()=>{
 expect(parseAttendanceCsv('Roll,Learner,Email,Attendance\n1,A,aarav@example.test,p\n2,B,diya@example.test,absent',learners)).toEqual({a:'present',b:'absent'});
});

it('rejects exempt attendance codes',()=>{
 for(const status of ['E','exempt'])expect(()=>parseAttendanceCsv('Roll,Learner,Email,Attendance\n1,A,aarav@example.test,'+status,learners)).toThrow('P (present) or A (absent)');
});
