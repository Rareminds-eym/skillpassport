import {describe,expect,it} from 'vitest';
import {subjectAttendance} from '../school-exam-attendance';
describe('attendance inherited by subject marks',()=>{
 it('keeps unknown attendance unrecorded rather than assuming presence',()=>{
  expect(subjectAttendance(['s'],['learner'],[])).toEqual([{learner_id:'learner',status:null}]);
 });
 it('requires attendance for every session of the subject',()=>{
  expect(subjectAttendance(['s','s2'],['learner'],[{session_id:'s',learner_id:'learner',status:'present'}])[0].status).toBeNull();
 });
 it('uses recorded absence even if another session was attended',()=>{
  expect(subjectAttendance(['s','s2'],['learner'],[{session_id:'s',learner_id:'learner',status:'absent'},{session_id:'s2',learner_id:'learner',status:'present'}])[0].status).toBe('absent');
 });
 it('does not inherit another learners attendance',()=>{
  expect(subjectAttendance(['s'],['learner'],[{session_id:'s',learner_id:'other',status:'present'}])[0].status).toBeNull();
 });
 it('inherits an exemption and a recorded presence',()=>{
  expect(subjectAttendance(['s'],['a','b'],[{session_id:'s',learner_id:'a',status:'exempt'},{session_id:'s',learner_id:'b',status:'present'}])).toEqual([{learner_id:'a',status:'exempt'},{learner_id:'b',status:'present'}]);
 });
});
