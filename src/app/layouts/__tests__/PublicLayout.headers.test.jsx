import { Suspense } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@testing-library/jest-dom/vitest';

const state = vi.hoisted(() => ({
  authenticated: false, role: null, user: { email: 'synthetic@example.invalid' },
  subscription: { subscriptionData: null, loading: false }, banner: false, assessment: false,
  dismiss: vi.fn(), dismissAssessment: vi.fn(), remaining: vi.fn(), loaded: [],
}));
vi.mock('@/shared/model/authStore', () => ({
  useIsAuthenticated: () => state.authenticated, useUserRole: () => ({ role: state.role }), useUser: () => state.user,
}));
vi.mock('@/features/subscription/model/useSubscriptionQuery', () => ({ useSubscriptionQuery: () => state.subscription }));
vi.mock('@/features/promotional/model/promotionalStore', () => ({
  useCurrentPromotional: () => ({ event: null, showBanner: state.banner, dismissBanner: state.dismiss, getTimeRemaining: state.remaining }),
  useAssessmentPromotional: () => ({ showBanner: state.assessment, dismissBanner: state.dismissAssessment, getTimeRemaining: state.remaining }),
}));
vi.mock('@/shared/ui', () => ({
  Header: ({ hasBanner }) => <header data-testid="public-header" data-banner={String(hasBanner)}>Public header</header>,
  Footer: () => <footer>Existing footer</footer>,
}));
vi.mock('@/shared/ui/marketing/PromotionalBanner', () => ({
  default: ({ isOpen, onClose }) => isOpen ? <button onClick={onClose}>Dismiss promotion</button> : null,
}));
vi.mock('@/shared/ui/marketing/AssessmentPromotionalBanner', () => ({
  default: ({ isOpen, onClose }) => isOpen ? <button onClick={onClose}>Dismiss assessment</button> : null,
}));
vi.mock('@/features/subscription/ui/SubscriptionPurchaseHeader', () => ({
  default: ({ userEmail, hasBanner }) => <header data-testid="purchase-header" data-banner={String(hasBanner)}>{userEmail}</header>,
}));
vi.mock('@/widgets/learner-dashboard/ui/Header', () => {
  state.loaded.push('learner');
  return { default: ({ activeTab, setActiveTab }) => <header data-testid="learner-header"><span>{activeTab}</span><button onClick={() => setActiveTab('synthetic-tab')}>Change tab</button></header> };
});
vi.mock('@/features/educator/ui/Header', () => {
  state.loaded.push('educator');
  return { default: ({ showMobileMenu, onMenuToggle }) => <header data-testid="educator-header"><button aria-expanded={showMobileMenu} onClick={onMenuToggle}>Toggle menu</button></header> };
});
vi.mock('@/features/admin/ui/Header', () => {
  state.loaded.push('admin');
  return { default: ({ showMobileMenu, onMenuToggle }) => <header data-testid="admin-header"><button aria-expanded={showMobileMenu} onClick={onMenuToggle}>Toggle menu</button></header> };
});
vi.mock('@/features/recruiter-pipeline/ui/Header', () => {
  state.loaded.push('recruiter');
  return { default: ({ showMobileMenu, onMenuToggle }) => <header data-testid="recruiter-header"><button aria-expanded={showMobileMenu} onClick={onMenuToggle}>Toggle menu</button></header> };
});
import PublicLayout from '../PublicLayout';

const mount = (path = '/') => render(<MemoryRouter initialEntries={[path]}>
  <Suspense fallback={<p>Existing route loading boundary</p>}>
    <Routes><Route element={<PublicLayout />}><Route path="*" element={<p>Existing route content</p>} /></Route></Routes>
  </Suspense>
</MemoryRouter>);
beforeEach(() => {
  state.authenticated = false; state.role = null;
  state.subscription = { subscriptionData: null, loading: false };
  state.banner = false; state.assessment = false;
  state.dismiss.mockClear(); state.dismissAssessment.mockClear();
});

it('renders public navigation and content without importing role headers', () => {
  mount();
  expect(screen.getByTestId('public-header')).toBeInTheDocument();
  expect(screen.getByText('Existing route content')).toBeInTheDocument();
  expect(screen.getByText('Existing footer')).toBeInTheDocument();
  expect(state.loaded).toEqual([]);
});

it.each([null, { status: 'expired' }, { status: 'cancelled' }])('uses the purchase header without an active subscription (%j)', subscriptionData => {
  state.authenticated = true; state.role = 'educator'; state.subscription.subscriptionData = subscriptionData;
  mount('/subscription/plans');
  expect(screen.getByTestId('purchase-header')).toHaveTextContent(state.user.email);
  expect(screen.queryByTestId('educator-header')).not.toBeInTheDocument();
});

it('keeps the purchase header while subscription verification is loading', () => {
  state.authenticated = true; state.role = 'educator';
  state.subscription = { subscriptionData: { status: 'active' }, loading: true };
  mount('/subscription/plans');
  expect(screen.getByTestId('purchase-header')).toBeInTheDocument();
});

it.each([
  ['learner', 'learner'], ['educator', 'educator'], ['school_educator', 'educator'],
  ['college_educator', 'educator'], ['admin', 'admin'], ['school_admin', 'admin'],
  ['college_admin', 'admin'], ['university_admin', 'admin'], ['recruiter', 'recruiter'],
])('renders the existing %s subscription header through lazy loading', async (role, header) => {
  state.authenticated = true; state.role = role;
  state.subscription.subscriptionData = { status: 'active' };
  mount('/subscription/plans');
  expect(await screen.findByTestId(`${header}-header`)).toBeInTheDocument();
  expect(screen.queryByTestId('purchase-header')).not.toBeInTheDocument();
  expect(screen.queryByTestId('public-header')).not.toBeInTheDocument();
  expect(screen.getByText('Existing route content')).toBeInTheDocument();
  expect(screen.getByText('Existing footer')).toBeInTheDocument();
  if (header === 'learner') {
    fireEvent.click(screen.getByRole('button', { name: 'Change tab' }));
    expect(screen.getByText('synthetic-tab')).toBeInTheDocument();
  } else {
    const toggle = screen.getByRole('button', { name: 'Toggle menu' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }
});

it('retains role navigation for a paused subscription', async () => {
  state.authenticated = true; state.role = 'learner'; state.subscription.subscriptionData = { status: 'paused' };
  mount('/subscription/manage');
  expect(await screen.findByTestId('learner-header')).toBeInTheDocument();
});

it.each([null, 'unrecognized-synthetic-role'])('retains public navigation for an unsupported role (%s)', role => {
  state.authenticated = true; state.role = role; state.subscription.subscriptionData = { status: 'active' };
  mount('/subscription/plans');
  expect(screen.getByTestId('public-header')).toBeInTheDocument();
});

it('retains public navigation away from subscription pages for authenticated users', () => {
  state.authenticated = true; state.role = 'educator'; state.subscription.subscriptionData = { status: 'active' };
  mount('/about');
  expect(screen.getByTestId('public-header')).toBeInTheDocument();
});

it('gives assessment promotion precedence for guests and preserves dismissal', () => {
  state.assessment = true; state.banner = true; mount();
  expect(screen.getByTestId('public-header')).toHaveAttribute('data-banner', 'true');
  expect(screen.queryByRole('button', { name: 'Dismiss promotion' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss assessment' }));
  expect(state.dismissAssessment).toHaveBeenCalledOnce();
});

it('hides assessment promotion for authenticated users while preserving the ordinary promotion', () => {
  state.authenticated = true; state.assessment = true; state.banner = true; mount();
  expect(screen.queryByRole('button', { name: 'Dismiss assessment' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss promotion' }));
  expect(state.dismiss).toHaveBeenCalledOnce();
});
