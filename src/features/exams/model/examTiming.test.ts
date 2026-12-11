import {describe,it,expect} from 'vitest';
import {examHasEnded,timetableHasUnpublishedChanges} from './workflow';
import type {UIExam} from './useExams';
const value={timetablePublishedAt:'2026-12-01T00:00:00Z',publishedTimetable:[{exam_date:'2026-12-02',end_time:'10:00:00'},{exam_date:'2026-12-03',end_time:'11:00:00'}]} as UIExam;
describe('school exam marks timing',()=>{
 it('keeps unpublished timetables locked',()=>expect(examHasEnded({...value,timetablePublishedAt:null},Date.parse('2027-01-01'))).toBe(false));
 it('keeps empty timetables locked',()=>expect(examHasEnded({...value,publishedTimetable:[]},Date.parse('2027-01-01'))).toBe(false));
 it('waits for the last subject, using IST rather than browser timezone',()=>{
  expect(examHasEnded(value,Date.parse('2026-12-03T05:29:59Z'))).toBe(false);
  expect(examHasEnded(value,Date.parse('2026-12-03T05:30:00Z'))).toBe(true);
 });
});

it('detects pending timetable changes independently of the last published version',()=>{
 const current={...value,timetable:[{id:'one',subjectId:'math',subjectName:'Mathematics',date:'2026-12-02',startTime:'09:00',endTime:'10:00',room:'A1'}],publishedTimetable:[{exam_date:'2026-12-02',start_time:'09:00:00',end_time:'10:00:00',course_name:'Mathematics',room:'A1'}]} as UIExam;
 expect(timetableHasUnpublishedChanges(current)).toBe(false);
 current.timetable[0].room='A2';
 expect(timetableHasUnpublishedChanges(current)).toBe(true);
});
