import {describe,it,expect} from 'vitest';
import {monthDates,shiftMonth,schoolDateKey,flattenExamCalendar,filterCalendarExams,calendarTimeLabel,type SchoolGroupedExam} from './examCalendar';
const grouped:SchoolGroupedExam[]=[{assessment_id:'exam-one',assessment_code:'Term exam',type:'term_exam',overall_total_marks:100,instructions:'Bring your ID',subjects:[{id:'math',assessment_id:'exam-one',assessment_code:'Term exam',type:'term_exam',subject_name:'Mathematics',exam_date:'2026-12-07',start_time:'14:00:00',end_time:'16:00:00',duration_minutes:120,total_marks:100,room:'A1'}]}];
describe('learner exam calendar',()=>{
 it('builds a Monday-first grid with correct neighbouring days',()=>{
  const dates=monthDates('2026-12');expect(dates).toHaveLength(35);expect(dates[0]).toBe('2026-11-30');expect(dates[1]).toBe('2026-12-01');expect(dates.at(-1)).toBe('2027-01-03');
 });
 it('handles leap days and six-week months',()=>{
  expect(monthDates('2024-02')).toContain('2024-02-29');expect(monthDates('2026-03')).toHaveLength(42);expect(shiftMonth('2026-12',1)).toBe('2027-01');expect(shiftMonth('2026-01',-1)).toBe('2025-12');
 });
 it('uses school time across midnight and formats noon correctly',()=>{
  expect(schoolDateKey(new Date('2026-12-01T20:00:00Z'))).toBe('2026-12-02');expect(calendarTimeLabel('00:05')).toBe('12:05 AM');expect(calendarTimeLabel('12:00')).toBe('12:00 PM');expect(calendarTimeLabel('14:00')).toBe('2:00 PM');
 });
 it('keeps event identities unique across exams and preserves source data',()=>{
  const input=[...grouped,{...grouped[0],assessment_id:'exam-two'}];const events=flattenExamCalendar(input);expect(new Set(events.map(exam=>exam.key)).size).toBe(2);expect(events[0].instructions).toBe('Bring your ID');expect(grouped[0].subjects[0]).not.toHaveProperty('key');
 });
 it('combines filters and uses actual session end for upcoming and ongoing',()=>{
  const events=flattenExamCalendar(grouped);const filters={search:' TERM ',type:'term_exam',subject:'Mathematics',status:'upcoming'};
  expect(filterCalendarExams(events,filters,Date.parse('2026-12-07T09:00:00Z'))).toHaveLength(1);
  expect(filterCalendarExams(events,{...filters,status:'ongoing'},Date.parse('2026-12-07T09:00:00Z'))).toHaveLength(1);
  expect(filterCalendarExams(events,filters,Date.parse('2026-12-07T10:31:00Z'))).toHaveLength(0);
  expect(filterCalendarExams(events,{...filters,subject:'English'},Date.parse('2026-12-07T09:00:00Z'))).toHaveLength(0);
  expect(filterCalendarExams(events,{...filters,status:'all'},Date.parse('2027-01-01'))).toHaveLength(1);
 });
});
