import { AlertCircle, BookOpen, Clock, Lock } from 'lucide-react';
import { Link } from 'react-router-dom';
import './RecommendationProfilePrompt.css';

function RecommendationState({ title, message, tone = 'neutral', role = 'status', children }) {
  const Icon = tone === 'plan' ? Lock : tone === 'error' ? AlertCircle : tone === 'processing' ? Clock : BookOpen;
  return <section className={`recommendation-state recommendation-state--${tone}`} role={role}>
    <span className="recommendation-state__icon" aria-hidden="true"><Icon size={20} strokeWidth={1.75} /></span>
    <div className="recommendation-state__copy">
      <h3>{title}</h3>
      {message && <p>{message}</p>}
    </div>
    {children && <div className="recommendation-state__actions">{children}</div>}
  </section>;
}

export function RecommendationReadinessGate({ readiness, error, errorDetails, processing, onRetry, children }) {
  const subscriptionRequired = errorDetails?.code === 'SUBSCRIPTION_REQUIRED';
  const matchingDenied = errorDetails?.code === 'FEATURE_ACCESS_DENIED';
  const needsSupport = ['SUBSCRIPTION_SETUP_REQUIRED', 'SUBSCRIPTION_REVIEW_REQUIRED'].includes(errorDetails?.code);
  const action = matchingDenied || subscriptionRequired
    ? { to: '/subscription/plans', label: 'View eligible plans' }
    : needsSupport ? { to: '/contact', label: 'Contact support' }
    : errorDetails?.code === 'EMAIL_NOT_VERIFIED'
      ? { to: '/verify-email', label: 'Verify email' }
      : errorDetails?.code === 'PASSWORD_CHANGE_REQUIRED'
        ? { to: '/reset-password?setup=educator', label: 'Change password' }
        : errorDetails?.status === 401 ? { to: '/login', label: 'Sign in' } : null;
  const denied = errorDetails?.status === 401 || errorDetails?.status === 403;
  if (error) return <RecommendationState
    tone={matchingDenied || subscriptionRequired ? 'plan' : 'error'}
    role={matchingDenied || subscriptionRequired ? 'status' : 'alert'}
    title={matchingDenied ? 'Personalized matching is not included in your plan.' : subscriptionRequired ? 'Choose a plan for personalized matching.' : 'Job recommendations could not be loaded.'}
    message={errorDetails?.message}>
    {action && <Link className="recommendation-state__action recommendation-state__action--primary" to={action.to}>{action.label}</Link>}
    {(matchingDenied || subscriptionRequired) && <Link className="recommendation-state__action" to="/learner/opportunities">Browse all opportunities</Link>}
    {!denied && !needsSupport && onRetry && <button type="button" className="recommendation-state__action recommendation-state__action--primary" onClick={onRetry}>Retry recommendations</button>}
  </RecommendationState>;
  if (processing) return <RecommendationState tone="processing" title="Preparing job recommendations…" message="Your matches will appear here when they are ready." />;
  return readiness?.state === 'needs_profile' || readiness?.state === 'limited_context'
    ? <RecommendationProfilePrompt readiness={readiness} />
    : children;
}

export default function RecommendationProfilePrompt({ readiness }) {
  const limited = readiness?.state === 'limited_context';
  return <RecommendationState
    title={limited ? 'Add more career details for personalized matches.' : 'Add career context to get personalized job recommendations.'}
    message="A skill, a specific study field or a described project can help. Work experience is optional.">
    <Link to="/learner/dashboard?edit=skills" className="recommendation-state__action recommendation-state__action--primary">Add a skill</Link>
    <Link to="/learner/settings" state={{ activeTab: 'profile', activeSubTab: 'institution' }} className="recommendation-state__action">Review education</Link>
  </RecommendationState>;
}
