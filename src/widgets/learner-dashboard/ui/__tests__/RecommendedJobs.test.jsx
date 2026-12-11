import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { render as renderUI, screen, fireEvent } from '@testing-library/react';
const f = vi.hoisted(() => ({ result: {}, refresh: vi.fn() }));
vi.mock('@/features/opportunities', () => ({
  useAIJobMatching: () => ({ ...f.result, refreshMatches: f.refresh }),
}));
vi.mock('@/shared/model/authStore', () => ({ useUser: () => ({ id: 'actor', orgId: 'org' }) }));
vi.mock('@/features/subscription/ui/shared/FeatureGate', () => ({
  FeatureGate: ({ children }) => children,
}));
import RecommendedJobs from '../RecommendedJobs';
const render = element => renderUI(<MemoryRouter>{element}</MemoryRouter>);
const props = {
  learnerProfile: { id: 'fixture-learner' },
  onSelectJob: vi.fn(),
  onApply: vi.fn(),
};
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  f.result = { matchedJobs: [], loading: false, error: null };
});
it('shows source errors before stale profile guidance', () => {
  f.result = { matchedJobs: [], loading: false, error: 'Career context unavailable', readiness: { state: 'needs_profile' } };
  render(<RecommendedJobs {...props} sidebar />);
  expect(screen.getByRole('alert').textContent).toContain('Career context unavailable');
  expect(screen.queryByRole('link', { name: 'Add a skill' })).toBeNull();
});
it('shows an explicit AI empty state instead of leaving the sidebar blank', () => {
  render(<RecommendedJobs {...props} sidebar />);
  expect(
    screen.getByRole('heading', { name: 'AI job recommendations' }),
  ).toBeTruthy();
  expect(screen.getByText(/No matching jobs found/)).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: 'Refresh recommendations' }),
  );
  expect(f.refresh).toHaveBeenCalledOnce();
});
it.each(['needs_profile', 'limited_context'])('shows actionable %s without a retry loop or job cards', state => {
  f.result.readiness = { state };
  render(<RecommendedJobs {...props} sidebar />);
  expect(screen.getByRole('status')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Add a skill' }).getAttribute('href')).toBe('/learner/dashboard?edit=skills');
  expect(screen.queryByRole('button', { name: 'Retry suggestions' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Refresh suggestions' }).disabled).toBe(true);
  expect(screen.queryByRole('article')).toBeNull();
});
it('shows the actionable matching failure and a retry without generic jobs', () => {
  f.result.error =
    'AI job recommendations are being prepared. Please retry shortly.';
  render(<RecommendedJobs {...props} />);
  expect(screen.getByText(f.result.error)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry suggestions' }));
  expect(f.refresh).toHaveBeenCalledOnce();
  expect(screen.queryByText('Recent opportunities')).toBeNull();
});
it('renders verified AI suggestions with working job details', () => {
  const job = {
    id: 'job-1',
    title: 'Software engineer',
    company_name: 'Example',
    location: 'Remote',
  };
  f.result.matchedJobs = [
    { opportunity: job, match_reason: 'Ranked against your profile' },
  ];
  render(<RecommendedJobs {...props} />);
  expect(
    screen.getByRole('heading', { name: 'AI recommended for you' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Details for Software engineer' }));
  expect(props.onSelectJob).toHaveBeenCalledWith(job);
});

it('consolidates the repeated ranking disclaimer without displaying invented match percentages', () => {
  f.result.matchedJobs = ['Engineer', 'Designer', 'Analyst'].map((title, i) => ({
    opportunity: { id: String(i), title, company_name: 'Example Company', location: 'Bengaluru' },
    match_score: 95,
    match_reason: 'Ranked against your profile; this is not a hiring probability.',
  }));
  render(<RecommendedJobs {...props} sidebar />);
  expect(screen.getAllByText(/Profile-based suggestions, not hiring guarantees/)).toHaveLength(1);
  expect(screen.queryByText(/Ranked against your profile/)).toBeNull();
  expect(screen.queryByText(/95%/)).toBeNull();
  expect(screen.getAllByRole('article')).toHaveLength(3);
});

it('keeps a specific match explanation and real role metadata visible', () => {
  f.result.matchedJobs = [{ opportunity: { id: 'job', title: 'Engineer', company_name: 'Example', employment_type: 'Internship', mode: 'Remote' }, match_reason: 'Ranked against your profile because your approved Python learning matches this role.' }];
  render(<RecommendedJobs {...props} sidebar />);
  expect(screen.getByText(/because your approved Python learning/)).toBeTruthy();
  expect(screen.getByText('Why this role')).toBeTruthy();
  expect(screen.getByText('Internship')).toBeTruthy();
  expect(screen.getByText('Remote')).toBeTruthy();
});

it('shows actual eligible learning criteria when supplied', () => {
  f.result.matchedJobs = [{ opportunity: { id: 'job', title: 'Engineer' }, key_matching_skills: ['Python · Level 2'] }];
  render(<RecommendedJobs {...props} />);
  expect(screen.getByText('Relevant learning')).toBeTruthy();
  expect(screen.getByText('Python · Level 2')).toBeTruthy();
});

it('preserves apply behavior and blocks already submitted applications', () => {
  const job = { id: 'job', title: 'Engineer' };
  f.result.matchedJobs = [{ opportunity: job }];
  const view = render(<RecommendedJobs {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Apply Now' }));
  expect(props.onApply).toHaveBeenCalledWith(job);
  view.rerender(<RecommendedJobs {...props} appliedJobs={new Set(['job'])} />);
  const submitted = screen.getByRole('button', { name: 'Application Submitted' });
  expect(submitted.disabled).toBe(true);
  fireEvent.click(submitted);
  expect(props.onApply).toHaveBeenCalledTimes(1);
});

it('hides and restores recommendations using the learner-specific preference', () => {
  f.result.matchedJobs = [{ opportunity: { id: 'job', title: 'Engineer' } }];
  const change = vi.fn();
  render(<RecommendedJobs {...props} sidebar onResultsChange={change} />);
  fireEvent.click(screen.getByRole('button', { name: 'Hide suggestions' }));
  expect(localStorage.getItem('recommendations_dismissed:actor:org:fixture-learner')).toBe('true');
  expect(change).toHaveBeenLastCalledWith([]);
  fireEvent.click(screen.getByRole('button', { name: 'Show suggested opportunities' }));
  expect(localStorage.getItem('recommendations_dismissed:actor:org:fixture-learner')).toBeNull();
  expect(change).toHaveBeenLastCalledWith(['job']);
});

it('keeps a usable loading state and prevents repeated refresh requests', () => {
  f.result.loading = true;
  render(<RecommendedJobs {...props} sidebar />);
  expect(screen.getByRole('status').textContent).toContain('Finding AI recommendations');
  const refresh = screen.getByRole('button', { name: 'Refresh suggestions' });
  expect(refresh.disabled).toBe(true);
  fireEvent.click(refresh);
  expect(f.refresh).not.toHaveBeenCalled();
});

it('describes durable baseline preparation after bounded polling ends', () => {
  f.result = { matchedJobs: [], loading: false, error: 'Recommendations are taking longer than expected.', indexingInBackground:true, envelope: {state:'index_building',indexing:{pending:20}} };
  render(<RecommendedJobs {...props} sidebar />);
  expect(screen.getByRole('status').textContent).toContain('background');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Check progress'}));
  expect(f.refresh).toHaveBeenCalledTimes(1);
});

it('keeps genuine service errors visible during baseline preparation', () => {
  f.result = { matchedJobs: [], loading: false, error: 'Service unavailable', indexingInBackground:false, envelope: {state:'index_building',indexing:{pending:20}} };
  render(<RecommendedJobs {...props} sidebar />);
  expect(screen.getByRole('alert').textContent).toContain('Service unavailable');
});

it('does not imply the whole catalog was searched when new jobs are unindexed', () => {
  f.result = { matchedJobs: [], loading: false, error: null, envelope: {state:'no_matches',indexing:{pending:20}} };
  render(<RecommendedJobs {...props} sidebar />);
  expect(screen.getByText(/jobs indexed so far/)).toBeTruthy();
  expect(screen.queryByText(/No matching jobs found for your current profile/)).toBeNull();
});

it('keeps verified cards and describes terminal indexing failures without claiming active work', () => {
  f.result = { matchedJobs: [{ opportunity: { id: 'job', title: 'Engineer' } }], loading: false, error: null,
    envelope: { state: 'ready', indexing: { pending: 8, failed: 8 } } };
  render(<RecommendedJobs {...props} sidebar />);
  expect(screen.getByRole('status').textContent).toContain('could not be prepared');
  expect(screen.queryByText(/still being prepared/)).toBeNull();
  expect(screen.getByRole('article')).toBeTruthy();
});

it('does not claim failed indexing is still running when there are no matches', () => {
  f.result = { matchedJobs: [], loading: false, error: null,
    envelope: { state: 'no_matches', indexing: { pending: 8, failed: 8 } } };
  render(<RecommendedJobs {...props} sidebar />);
  expect(screen.getByText(/Some jobs could not be prepared/)).toBeTruthy();
  expect(screen.queryByText(/still being prepared/)).toBeNull();
  expect(screen.getByText(/jobs indexed so far/)).toBeTruthy();
});
