import { expect, it } from 'vitest';
import { applicationState, jobSalary, opportunityText } from '../presentation';
import { readOpportunitySearch, salaryFilterError } from '../filters';
import {isEligibleJob} from '../../../../../functions/lib/job-recommendations';
it('repairs only proven punctuation sequences and preserves other languages', () => {
  expect(opportunityText('Hero ΓÇô Bengaluru · தமிழ் · 日本語')).toBe(
    'Hero – Bengaluru · தமிழ் · 日本語',
  );
});
it('uses honest salary fallbacks including a zero amount', () => {
  expect(jobSalary({})).toBe('Salary not specified');
  expect(jobSalary({ salary_range_min: 0 })).toBe('₹0+');
});
it('keeps recorded external applications distinct from employer submission', () => {
  expect(
    applicationState(
      { application_link: 'https://example.test' },
      { isApplied: true },
    ).label,
  ).toBe('Application Recorded');
});
it.each([{is_active: false}, {status: 'closed'}, {deadline: '2020-01-01'}])('disables applications for an unavailable job: %j', job => {
  expect(applicationState(job)).toEqual({disabled: true, action: 'disabled', label: 'Applications closed'});
  expect(applicationState(job, {isApplied: true}).label).toBe('Application Submitted');
});
it('swaps Apply Now for Start Course when the policy-gated outcome is blocked, without disabling the button', () => {
  expect(applicationState({status: 'open', is_active: true, learning_eligibility: {canApply: false, outcome: 'blocked'}}))
    .toEqual({disabled: false, action: 'start_course', label: 'Start Course'});
});
it.each(['not_eligible', 'pending_evaluation'])('lets the learner apply when an open/advisory policy outcome is %s', outcome => {
  expect(applicationState({status: 'open', is_active: true, learning_eligibility: {canApply: true, outcome}}).disabled).toBe(false);
});
it('disables applying when the outcome is temporarily_unavailable, regardless of policy', () => {
  expect(applicationState({status: 'open', is_active: true, learning_eligibility: {canApply: false, outcome: 'temporarily_unavailable'}}))
    .toEqual({disabled: true, action: 'disabled', label: 'Learning evaluation unavailable'});
});
it.each([
  {deadline: null, closing_date: '2020-01-01'},
  {deadline: undefined, closing_date: '2020-01-01'},
  {deadline: '2099-01-01', closing_date: '2020-01-01'},
  {deadline: null},
])('does not reject a backend-eligible job because of legacy date metadata: %j', dates => {
  const job = {status: 'open', is_active: true, ...dates};
  expect(isEligibleJob(job)).toBe(true);
  expect(applicationState(job).disabled).toBe(false);
});
it('restores durable filters and rejects invalid URL pages and salary ranges', () => {
  const state = readOpportunitySearch(
    new URLSearchParams(
      'skills=React&skills=SQL&page=-4&tab=my-applications&salaryMin=100&salaryMax=10',
    ),
  );
  expect(state.filters.skills).toEqual(['React', 'SQL']);
  expect(state.page).toBe(1);
  expect(state.tab).toBe('my-applications');
  expect(state.filters.salaryMin).toBe('');
  expect(salaryFilterError('100', '10')).toContain('Maximum salary');
});
