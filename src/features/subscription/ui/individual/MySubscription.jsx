import {
  AlertCircle,
  ArrowLeft,
  BarChart3,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  Clock,
  CreditCard,
  Download,
  HelpCircle,
  LayoutDashboard,
  Mail,
  Receipt,
  RefreshCw,
  Shield,
  Sparkles,
  TrendingUp,
  X as XIcon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { ssoClient } from '@/shared/api/ssoClient';
import { useQuery } from '@tanstack/react-query';
import { getRouteForRole } from '@/features/auth/lib/roleBasedRouter';
import { featureName as humanFeatureName, formatManagementPrice, managementBillingLabel, managementPaymentLabel, handleTabKeyDown } from '../../lib/subscriptionPresentation';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useLearnerDataByEmail } from '@/entities/learner';
import { calculateDaysRemaining, calculateProgressPercentage, formatDate, getSubscriptionStatusChecks } from '../../lib/subscriptionHelpers';
import MemberSubscriptionView from '../organization/MemberSubscriptionView';
import SubscriptionDashboard from './SubscriptionDashboard';

import { useSubscriptionManagement } from '../../model/useSubscriptionManagement';
import SubscriptionOwnerActions, { SubscriptionOwnerUsage } from './SubscriptionOwnerActions';
import { getPaymentReceiptPresignedUrl } from '@/shared/api';
import { apiGet } from '@/shared/api/apiClient';
import { ROUTES } from '@/shared/config/constants';
import { getLogger } from '@/shared/config/logging';
import { useAuthLoading, useUser, useUserRole } from '@/shared/model/authStore';
import { downloadFileFromUrl, generateReceiptFilename } from '@/shared/utils/downloadHelpers';
import { openZohoChat } from '@/shared/utils/zohoChat';

const logger = getLogger('my-subscription');

function SubscriptionSelector({ management, onSelect, disabled = false }) {
  if (management.subscriptions.length < 2) return null;
  return <label className="block mb-6 text-sm font-semibold text-slate-700">Your subscriptions
    <select disabled={disabled} value={management.selectedId || ''} onChange={event => (onSelect || management.selectSubscription)(event.target.value)} className="block w-full mt-2 rounded-xl border border-slate-300 bg-white p-3">
      {management.subscriptions.map(item => <option key={item.id} value={item.id}>{item.planName || item.plan || 'Subscription'} · {item.status} · {item.startDate ? formatDate(item.startDate) : 'Purchase date unavailable'}</option>)}
    </select>
  </label>;
}

/**
 * Returns Tailwind class names and display label for a billing history status badge.
 * @param {string} status - Transaction status ('paid', 'failed', 'refunded', or any other value)
 * @returns {{ badgeClass: string, iconClass: string, label: string }}
 */
function getStatusBadgeConfig(status) {
  const configs = {
    paid:     { badgeClass: 'bg-gradient-to-r from-emerald-500 to-emerald-600 text-white', iconClass: 'fill-white', label: 'Paid' },
    failed:   { badgeClass: 'bg-gradient-to-r from-red-500 to-red-600 text-white',     iconClass: 'fill-white', label: 'Failed' },
    refunded: { badgeClass: 'bg-gradient-to-r from-amber-500 to-amber-600 text-white',  iconClass: 'fill-white', label: 'Refunded' },
  };
  return configs[status] ?? { badgeClass: 'bg-slate-200 text-slate-700', iconClass: 'fill-slate-600', label: 'Pending' };
}

/**
 * Get the settings path based on current URL path (more reliable than role)
 */
function getSettingsPathFromUrl(pathname) {
  if (pathname.startsWith('/learner')) return '/learner/settings';
  if (pathname.startsWith('/recruitment')) return '/recruitment/settings';
  if (pathname.startsWith('/educator')) return '/educator/settings';
  if (pathname.startsWith('/college-admin')) return '/college-admin/settings';
  if (pathname.startsWith('/school-admin')) return '/school-admin/settings';
  if (pathname.startsWith('/university-admin')) return '/university-admin/settings';
  return null;
}

/**
 * Get the dashboard path based on current URL path
 */
function getDashboardPathFromUrl(pathname) {
  if (pathname.startsWith('/learner')) return '/learner/dashboard';
  if (pathname.startsWith('/recruitment')) return '/recruitment/overview';
  if (pathname.startsWith('/educator')) return '/educator/dashboard';
  if (pathname.startsWith('/college-admin')) return '/college-admin/dashboard';
  if (pathname.startsWith('/school-admin')) return '/school-admin/dashboard';
  if (pathname.startsWith('/university-admin')) return '/university-admin/dashboard';
  if (pathname.startsWith('/admin')) return '/';
  return '/learner/dashboard'; // fallback
}

/**
 * Get the user type for subscription plans based on current URL path (more reliable than role)
 */
function getUserTypeFromUrl(pathname) {
  if (pathname.startsWith('/learner')) return 'learner';
  if (pathname.startsWith('/recruitment')) return 'recruiter';
  if (pathname.startsWith('/educator')) return 'educator';
  if (pathname.startsWith('/college-admin')) return 'college_admin';
  if (pathname.startsWith('/school-admin')) return 'school_admin';
  if (pathname.startsWith('/university-admin')) return 'university_admin';
  return null;
}


function MySubscription() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const user = useUser();
  const { role } = useUserRole();
  const authLoading = useAuthLoading();

  // Get learner data with phone number
  const { learnerData, error: learnerError, loading: learnerLoading } = useLearnerDataByEmail(user?.email);

  const management = useSubscriptionManagement();
  const { subscriptionData, loading: subscriptionLoading, refreshSubscription, modern, owner, error: subscriptionError } = management;

  // Role-prefixed routes retain their context; shared routes use the canonical role router.
  const routePath = location.pathname.startsWith('/subscription/') ? getRouteForRole(role) : location.pathname;
  const settingsPath = useMemo(() => getSettingsPathFromUrl(routePath), [routePath]);
  const dashboardPath = location.pathname.startsWith('/subscription/') ? getRouteForRole(role) : getDashboardPathFromUrl(location.pathname);
  const userType = useMemo(() => getUserTypeFromUrl(routePath), [routePath]);

  const isOrganizationLearner = Boolean(subscriptionData?.isOrganizationLicense);

  // Tab state - 'subscription' or 'addons'
  const [activeTab, setActiveTab] = useState(searchParams.get('tab') || 'subscription');
  const [verificationResendState, setVerificationResendState] = useState('idle');

  const [showingAllFeatures, setShowingAllFeatures] = useState(false);
  const [showBillingHistory, setShowBillingHistory] = useState(false);
  const [isDownloadingInvoice, setIsDownloadingInvoice] = useState(false);
  const autoRenewEnabled = subscriptionData?.autoRenew === true;
  const renewalKnown = typeof subscriptionData?.autoRenew === 'boolean';
  const isCancelled = subscriptionData?.status === 'cancelled';
  const ownerAccess = modern && owner.status === 'ready' ? owner.current?.access : null;
  const reactivatable = modern && owner.status === 'ready' && owner.current?.state?.status === 'cancelled'
    && (owner.discovery?.items ?? []).find(item => item.id === owner.current?.state?.id)?.lifecycleOperations?.includes('reactivate') === true;
  const dashboardAvailable = modern ? ['full', 'restricted', 'read_only'].includes(ownerAccess) : management.hasAccess;
  const renewalNotApplicable = subscriptionData?.billingCycle === 'free' || (modern && owner.status === 'ready' && owner.current?.state.validity === 'perpetual');

  const selectSubscription = id => {
    setShowingAllFeatures(false);
    management.selectSubscription(id);
  };

  // Calculate days remaining and progress - optimized
  const daysRemaining = useMemo(() =>
    calculateDaysRemaining(subscriptionData?.endDate),
    [subscriptionData?.endDate]
  );

  const progressPercentage = useMemo(() =>
    calculateProgressPercentage(subscriptionData?.startDate, subscriptionData?.endDate),
    [subscriptionData?.startDate, subscriptionData?.endDate]
  );

  const handleUpgradePlan = () => {
    if (!userType) return;
    navigate(`/subscription/plans?type=${encodeURIComponent(userType)}&mode=upgrade&subscriptionId=${encodeURIComponent(subscriptionData.id)}`);
  };

  const handleRenewSubscription = () => {
    if (modern) navigate(`/subscription/plans?type=${encodeURIComponent(userType)}&mode=renew&subscriptionId=${encodeURIComponent(subscriptionData.id)}`);
    else navigate(ROUTES.CONTACT);
  };

  const handleDownloadInvoice = async (invoiceData = null) => {
    if (!subscriptionData && !invoiceData) {
      toast.error('Subscription details are not available. Please try again.');
      return;
    }

    // Validate invoiceData structure when passed
    if (
      invoiceData &&
      (typeof invoiceData !== 'object' || Array.isArray(invoiceData))
    ) {
      toast.error('Invalid invoice details. Please try again.');
      return;
    }

    const isValidReceiptDownloadUrl = (url) => {
      if (!url || typeof url !== 'string') return false;

      try {
        const parsedUrl = new URL(url);
        const isLocalhost = parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1';
        return Boolean(parsedUrl.hostname) && (parsedUrl.protocol === 'https:' || (isLocalhost && parsedUrl.protocol === 'http:'));
      } catch {
        return false;
      }
    };

    setIsDownloadingInvoice(true);

    let successfulDownload = false;
    let errorOccurred = false;
    let errorMessage = '';

    try {
      // Receipts exist only when a receipt_url was stored (legacy R2 uploads).
      // Gen2 purchases generate no receipt files and invoicing is disabled until
      // finance provides the SAC code, so anything else is honestly unavailable.
      const receiptUrl = (typeof invoiceData?.receiptUrl === 'string' && invoiceData.receiptUrl.trim())
        || (!invoiceData && typeof subscriptionData?.receiptUrl === 'string' && subscriptionData.receiptUrl.trim())
        || '';
      if (!receiptUrl) {
        errorOccurred = true;
        errorMessage = 'Receipt not available. Payment information not found.';
      } else {
        // receipt_url is the R2 key, so request an authenticated download URL.
        const receiptDownloadUrl = await getPaymentReceiptPresignedUrl(receiptUrl, 3600);
        if (!isValidReceiptDownloadUrl(receiptDownloadUrl)) {
          errorOccurred = true;
          errorMessage = 'Failed to generate download link. Please try again.';
        } else {
          try {
            await downloadFileFromUrl(receiptDownloadUrl, generateReceiptFilename());
            successfulDownload = true;
          } catch (downloadError) {
            logger.error('Download failed', downloadError);
            errorOccurred = true;
            errorMessage = 'Failed to download receipt. Please try again.';
          }
        }
      }
    } catch (error) {
      logger.error('Receipt download failed', error);
      errorOccurred = true;
      const msg = error?.message || 'Failed to download receipt';
      if (msg.includes('not found')) {
        errorMessage = 'Receipt not found. It may still be generating. Please try again in a moment.';
      } else {
        errorMessage = `Failed to download receipt: ${msg}`;
      }
    } finally {
      setIsDownloadingInvoice(false);

      // Show appropriate toast message after cleanup
      if (successfulDownload) {
        toast.success('Receipt downloading!');
      } else if (errorOccurred && errorMessage) {
        toast.error(errorMessage);
      }
    }
  };



  /**
   * Helper to safely extract phone number from learner data
   */
  const getLearnerPhoneNumber = (learnerData) => {
    if (!learnerData) return '';

    return (
      learnerData.phone ||
      learnerData.alternatePhone ||
      learnerData.profile?.phone ||
      learnerData.profile?.mob ||
      learnerData.profile?.contact_number ||
      ''
    );
  };

  const handleContactSupport = () => {
    try {
      // Get phone number - safe even if learnerData is loading or errored
      const phoneNumber = learnerLoading || learnerError ? '' : getLearnerPhoneNumber(learnerData);

      // Get user name - try multiple sources with safe fallbacks
      const userName = user?.user_metadata?.full_name ||
                       user?.user_metadata?.name ||
                       learnerData?.name ||
                       'User';

      // Check if user is a learner (from URL path)
      const isLearner = location.pathname.startsWith('/learner');

      // Open Zoho SalesIQ chat with best available context
      // Don't block user from opening support chat even if learner data failed
      openZohoChat({
        userId: user?.id,
        userName: userName,
        userEmail: user?.email,
        userPhone: phoneNumber,
        userRole: role,
        userRoles: user?.roles,
        subscriptionId: subscriptionData?.id,
        subscriptionPlan: subscriptionData?.planName || subscriptionData?.plan_type || currentPlan?.name || 'Unknown',
        subscriptionStatus: subscriptionData?.status || 'Unknown',
        subscriptionStartDate: subscriptionData?.startDate,
        subscriptionEndDate: subscriptionData?.endDate,
        billingCycle: subscriptionData?.billingCycle,
        organizationId: subscriptionData?.organizationId || user?.orgId,
        organizationType: subscriptionData?.organizationType || subscriptionData?.entityType,
        pageSource: 'My Subscription Page',
        pagePath: location.pathname,
        additionalInfo: {
          'Days Remaining': daysRemaining || 0,
          'Plan Price': subscriptionData?.planPrice || currentPlan?.price || 'N/A',
          'Auto Renew': autoRenewEnabled ? 'Enabled' : 'Disabled',
          'Payment Status': subscriptionData?.paymentStatus || 'N/A',
          'Is Organization License': subscriptionData?.isOrganizationLicense ? 'Yes' : 'No',
          'License Assignment ID': subscriptionData?.licenseAssignmentId || 'N/A',
          'User Type': userType
        }
      }, {
        // Enable auto-close on scroll for learners only
        autoCloseOnScroll: isLearner,
        scrollThreshold: 100 // Close after scrolling 100px
      });
    } catch (error) {
      // Defensive catch for data preparation errors before calling openZohoChat
      // (openZohoChat has its own internal error handling and never throws)
      // This protects against errors in: getLearnerPhoneNumber, string operations, object access, etc.
      logger.error('Failed to prepare support chat context', error instanceof Error ? error : new Error(String(error)));
    }
  };

  // Use URL-based paths (already computed from location.pathname)
  const getDashboardUrl = useCallback(() => dashboardPath, [dashboardPath]);
  const getSettingsUrl = useCallback(() => settingsPath, [settingsPath]);

  // Fetch billing history from database (with caching)
  const { data: billingHistory = [], isFetching: loadingBillingHistory, isSuccess: billingHistoryFetched,
    error: billingHistoryError, refetch: fetchBillingHistory } = useQuery({
    queryKey: ['subscription-billing-history', user?.id || user?.sub],
    enabled: Boolean(user?.id || user?.sub),
    retry: false,
    queryFn: async () => {
      const result = await apiGet('/subscriptions/payments');
      if (!result.success || !Array.isArray(result.data)) throw new Error(result.error || 'Unable to load billing history.');
      const history = result.data
        .map(tx => {
          const meta = tx.metadata || {};
          const plan = meta.plan || {};
          const planName = plan.name ?? '';
          const billingCycle = plan.billing_cycle ?? '';
          const description = planName
            ? (billingCycle ? `${planName} — ${billingCycle}` : planName)
            : (() => {
                const typeMap = {
                  upgrade: 'Plan Upgrade',
                  subscription: 'Subscription',
                  addon: 'Add-on Purchase',
                  bulk_purchase: 'Bulk Purchase',
                  refund: 'Refund',
                };
                const mappedType = typeMap[tx.transaction_type?.toLowerCase()];
                if (!mappedType && tx.transaction_type) {
                  logger.warn('Unmapped transaction type displayed as raw value', { type: tx.transaction_type });
                }
                  const rawType = typeof tx.transaction_type === 'string'
                    ? tx.transaction_type.slice(0, 50)
                    : null;
                  return mappedType || rawType || 'Purchase';
              })();
          const statusMap = {
            completed: 'paid',
            failed: 'failed',
            refunded: 'refunded',
            pending: 'pending',
          };
          return {
            id: tx.id,
            date: tx.created_at,
            amount: tx.amount,
            status: statusMap[tx.status?.toLowerCase()] || tx.status || 'pending',
            description,
            planName,
            billingCycle,
            razorpay_payment_id: tx.razorpay_payment_id,
            receiptUrl: tx.receipt_url || null,
          };
        });

      return history;
    },
  });

  // Modern executions carry no payment_status field; derive it from the latest billing row.
  const latestPaymentStatus = subscriptionData?.paymentStatus || billingHistory[0]?.status || null;
  const historyErrorShown = useRef(null);
  useEffect(() => {
    const message = management.historyError?.message || billingHistoryError?.message || null;
    if (message && historyErrorShown.current !== message) { historyErrorShown.current = message; toast.error(message); }
    if (!message) historyErrorShown.current = null;
  }, [management.historyError?.message, billingHistoryError?.message]);

  // Display the purchased terms, including plans retired from the current catalog.
  const currentPlan = useMemo(() => subscriptionData ? ({
    id: subscriptionData.planId || subscriptionData.plan,
    name: subscriptionData.planName,
    price: subscriptionData.planPrice,
    features: subscriptionData.features || [],
  }) : null, [subscriptionData]);
  const allFeatures = currentPlan?.features || [];
  const displayFeatures = showingAllFeatures ? allFeatures : allFeatures.slice(0, 4);
  const totalFeaturesCount = allFeatures.length;
  const hiddenCount = Math.max(0, totalFeaturesCount - displayFeatures.length);
  const hasMoreFeatures = hiddenCount > 0;
  const loadingMoreFeatures = false;
  const handleToggleFeatures = () => setShowingAllFeatures(value => !value);

  // Memoize status checks for better performance using optimized helper
  // Must be called before any conditional returns (Rules of Hooks)
  const statusChecks = useMemo(() =>
    getSubscriptionStatusChecks(subscriptionData, daysRemaining),
    [subscriptionData, daysRemaining]
  );

  const { isExpiringSoon, isExpired, isActive, isPaused } = statusChecks;

  // Fetch dynamic usage statistics

  // Skeleton loader component - Editorial luxury style
  const SkeletonLoader = () => (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-50">
      <div className="bg-white border-b-2 border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className="h-8 w-64 bg-slate-200 rounded-2xl animate-pulse mb-2"></div>
          <div className="h-4 w-48 bg-slate-100 rounded-2xl animate-pulse"></div>
        </div>
      </div>
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white rounded-3xl border-2 border-slate-200 p-6 shadow-lg">
              <div className="h-6 w-32 bg-slate-200 rounded-2xl animate-pulse mb-4"></div>
              <div className="h-8 w-48 bg-slate-200 rounded-2xl animate-pulse"></div>
            </div>
          </div>
          <div className="space-y-6">
            <div className="bg-white rounded-3xl border-2 border-slate-200 p-6 shadow-lg">
              <div className="h-6 w-32 bg-slate-200 rounded-2xl animate-pulse"></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  // Loading state
  if (authLoading || subscriptionLoading) {
    return <SkeletonLoader />;
  }

  // No subscription found - Editorial luxury style
  if (!subscriptionData) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-50 flex flex-col">
        {/* Back to Home for no subscription state */}
        <div className="bg-white border-b-2 border-slate-200">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-4">
            <button
              type="button"
              disabled={!settingsPath} onClick={() => navigate(getSettingsUrl())}
              className="inline-flex items-center gap-2 text-sm text-slate-600 hover:text-slate-900 transition-colors group font-medium"
            >
              <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
              Back to Settings
            </button>
          </div>
        </div>

        <div className="flex-1 flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-white rounded-3xl border-2 border-slate-200 p-8 text-center shadow-2xl">
            <div className="w-14 h-14 bg-gradient-to-br from-slate-100 to-slate-200 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg">
              <Shield className="w-7 h-7 text-slate-700" />
            </div>
            <h2 className="text-3xl font-light text-slate-900 mb-2" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>{subscriptionError ? 'Unable to load subscription' : 'No Active Subscription'}</h2>
            <p className="text-slate-600 text-sm mb-6 font-light leading-relaxed">
              {subscriptionError ? 'Your subscription could not be checked. Please try again.' : "You don't have an active subscription yet. Choose a plan to get started."}
            </p>
            <button
              type="button"
              onClick={() => {
                if (subscriptionError) { void refreshSubscription(); return; }
                // Use userType from URL path (already computed at top of component)
                navigate(`/subscription/plans?type=${userType}`);
              }}
              className="w-full bg-gradient-to-r from-slate-800 to-slate-900 text-white py-3 px-6 rounded-2xl text-sm font-semibold hover:from-slate-900 hover:to-black transition-all shadow-lg hover:shadow-xl hover:scale-105"
            >
              {subscriptionError ? 'Try again' : 'View Plans'}
            </button>
            {!subscriptionError && (
              <div className="mt-4">
                <button
                  type="button"
                  disabled={verificationResendState === 'sending'}
                  onClick={async () => {
                    setVerificationResendState('sending');
                    try { await ssoClient.requestVerification({}); setVerificationResendState('sent'); }
                    catch { setVerificationResendState('error'); }
                  }}
                  className="text-sm font-medium text-blue-700 hover:underline disabled:opacity-50"
                >
                  {verificationResendState === 'sending' ? 'Sending…' : 'Resend verification email'}
                </button>
                <p className="mt-1 text-xs text-slate-500">Free-plan access activates automatically after email verification.</p>
                {verificationResendState === 'sent' && <p className="mt-1 text-sm text-green-600">Verification email sent.</p>}
                {verificationResendState === 'error' && <p className="mt-1 text-sm text-red-600">Could not send the verification email. Please try again or contact support.</p>}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (isOrganizationLearner) {
    const orgName = subscriptionData?.organizationName;
    const orgEmail = subscriptionData?.organizationEmail;
    const orgPhone = subscriptionData?.organizationPhone;
    const planTitle = subscriptionData?.planName;
    const endDate = subscriptionData?.endDate;
    const startDate = subscriptionData?.startDate;

    return (
      <div className="min-h-screen bg-slate-50 py-8">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-6 flex items-center justify-between">
            <div>
              <h1 className="text-2xl font-bold text-gray-900">My Subscription</h1>
              <p className="text-gray-500 mt-1">Your active access{orgName ? ` provided by ${orgName}` : ''}</p>
            </div>
            <button
              onClick={() => navigate(dashboardPath)}
              className="px-4 py-2 bg-white border border-gray-200 rounded-xl text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors shadow-sm"
            >
              Back to Dashboard
            </button>
          </div>

          <SubscriptionSelector management={management} onSelect={selectSubscription} />
          <MemberSubscriptionView
            hasOrganizationSubscription={true}
            learnerName={user?.full_name}
            organization={{
              id: subscriptionData?.organizationId,
              name: orgName,
              email: orgEmail,
              phone: orgPhone,
              type: subscriptionData?.organizationType,
            }}
            subscription={{
              planName: planTitle,
              startDate: startDate,
              endDate: endDate,
              status: subscriptionData?.status || 'active',
              autoRenew: false,
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-50">
      {/* Header - Editorial Luxury Style */}
      <div className="bg-white border-b-2 border-slate-200 shadow-sm">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          {/* Back to Settings Button */}
          <button
            type="button"
            disabled={!settingsPath} onClick={() => navigate(getSettingsUrl())}
            className="inline-flex items-center gap-2 text-sm text-slate-600 hover:text-slate-900 mb-6 transition-colors group font-medium"
          >
            <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" />
            Back to Settings
          </button>

          <div className="flex items-start justify-between">
            <div className="flex-1">
              <h1 className="text-5xl font-light text-slate-900 mb-3 tracking-tight" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>My Subscription</h1>
              <div className="flex items-center gap-2 mb-3 flex-wrap">
                {user?.email && (
                  <span className="inline-flex items-center px-3 py-1.5 rounded-2xl text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                    <Mail className="w-3 h-3 mr-1.5" />
                    {user.email}
                  </span>
                )}
                {subscriptionData?.entityType && (
                  <span className="inline-flex items-center px-3 py-1.5 rounded-2xl text-xs font-semibold bg-purple-100 text-purple-700 capitalize border border-purple-200">
                    <Circle className="w-2 h-2 mr-1.5 fill-purple-600" />
                    {subscriptionData.entityType.replace('-', ' ')}
                  </span>
                )}
                {role && (
                  <span className="inline-flex items-center px-3 py-1.5 rounded-2xl text-xs font-semibold bg-amber-100 text-amber-700 capitalize border border-amber-200">
                    <Shield className="w-3 h-3 mr-1.5" />
                    {role}
                  </span>
                )}
              </div>
              <p className="text-lg text-slate-600 font-light">Manage your subscription and billing</p>
            </div>
            <div className="w-12 h-12 bg-gradient-to-br from-slate-700 to-slate-800 rounded-2xl flex items-center justify-center shadow-lg">
              <Shield className="w-6 h-6 text-white" />
            </div>
          </div>

          {/* Tab Navigation - Editorial Style */}
          <div role="tablist" aria-label="Subscription management" className="mt-8 inline-flex bg-white rounded-2xl p-1.5 shadow-lg border border-slate-200">
            <button
              type="button"
              role="tab" id="management-subscription-tab" aria-selected={activeTab === 'subscription'} aria-controls="management-panel" tabIndex={activeTab === 'subscription' ? 0 : -1} onKeyDown={handleTabKeyDown}
              onClick={() => setActiveTab('subscription')}
              className={`px-6 py-3 rounded-xl text-sm font-semibold transition-all flex items-center gap-2 ${activeTab === 'subscription'
                ? 'bg-gradient-to-br from-slate-800 to-slate-900 text-white shadow-lg'
                : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <Shield className="w-4 h-4" />
              Subscription
            </button>
            <button
              type="button"
              role="tab" id="management-addons-tab" aria-selected={activeTab === 'addons'} aria-controls="management-panel" tabIndex={activeTab === 'addons' ? 0 : -1} onKeyDown={handleTabKeyDown}
              onClick={() => setActiveTab('addons')}
              className={`px-6 py-3 rounded-xl text-sm font-semibold transition-all flex items-center gap-2 ${activeTab === 'addons'
                ? 'bg-gradient-to-br from-slate-800 to-slate-900 text-white shadow-lg'
                : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <Sparkles className="w-4 h-4" />
              Add-Ons
            </button>
          </div>
        </div>
      </div>

      <div id="management-panel" role="tabpanel" aria-labelledby={`management-${activeTab}-tab`} className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <SubscriptionSelector management={management} onSelect={selectSubscription} />
        {management.historyError && <p role="alert" className="mb-4 text-sm text-red-700">Some purchases couldn't be loaded. <button onClick={refreshSubscription} className="underline">Try again</button></p>}
        {/* Add-Ons Tab Content */}
        {activeTab === 'addons' ? (
          <SubscriptionDashboard subscriptionData={subscriptionData} />
        ) : (
          <>
            {isCancelled && <div role="status" className="mb-8 p-6 rounded-3xl border-2 border-amber-200 bg-amber-50 text-amber-900">
              <h3 className="text-xl font-semibold mb-2">Subscription cancelled</h3>
              <p>{ownerAccess === 'read_only' ? 'You can view your existing information with read-only subscription access.'
                : ownerAccess === 'suspended' ? 'Dashboard access is unavailable for this cancelled subscription.'
                  : 'Review your subscription access before continuing.'} {reactivatable
                    ? 'You can reactivate before your paid period ends — use “Manage your plan” on this page.'
                    : 'Contact support to review restoration options.'}</p>
            </div>}
            {/* Alert Banner - Editorial Luxury Style */}
            {!isCancelled && (isExpiringSoon || isExpired || isPaused) && (
              <div className={`mb-8 p-6 rounded-3xl border-2 flex items-start gap-4 shadow-lg ${isExpired
                ? 'bg-gradient-to-br from-red-50 to-red-100 border-red-200'
                : isPaused
                  ? 'bg-gradient-to-br from-amber-50 to-amber-100 border-amber-200'
                  : 'bg-gradient-to-br from-slate-50 to-slate-100 border-slate-200'
                }`}>
                <div className={`w-12 h-12 rounded-2xl flex items-center justify-center flex-shrink-0 shadow-lg ${isExpired ? 'bg-red-500' : isPaused ? 'bg-amber-500' : 'bg-slate-700'
                  }`}>
                  <AlertCircle className="w-6 h-6 text-white" />
                </div>
                <div className="flex-1">
                  <h3 className={`font-light text-2xl mb-2 ${isPaused ? 'text-amber-900' : isExpired ? 'text-red-900' : 'text-slate-900'
                    }`} style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>
                    {isExpired ? 'Subscription Expired' : isPaused ? 'Subscription Paused' : 'Subscription Expiring Soon'}
                  </h3>
                  <p className={`text-sm font-light leading-relaxed ${isPaused ? 'text-amber-700' : isExpired ? 'text-red-700' : 'text-slate-600'
                    }`}>
                    {isExpired
                      ? 'Your subscription has expired. Renew now to continue accessing premium features.'
                      : isPaused
                        ? 'Your subscription is currently paused. Resume it to continue accessing premium features.'
                        : `Your subscription will expire in ${daysRemaining} day${daysRemaining !== 1 ? 's' : ''}. Renew to avoid interruption.`
                    }
                  </p>
                  <button
                    type="button"
                    onClick={handleRenewSubscription}
                    className={`mt-4 px-6 py-3 rounded-2xl text-sm font-semibold transition-all inline-flex items-center gap-2 shadow-lg hover:shadow-xl hover:scale-105 ${isPaused
                      ? 'bg-gradient-to-r from-amber-600 to-amber-700 text-white hover:from-amber-700 hover:to-amber-800'
                      : isExpired
                        ? 'bg-gradient-to-r from-red-600 to-red-700 text-white hover:from-red-700 hover:to-red-800'
                        : 'bg-gradient-to-r from-slate-800 to-slate-900 text-white hover:from-slate-900 hover:to-black'
                      }`}
                  >
                    {isPaused ? 'View renewal options' : 'Renew Now'}
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Left Column - Plan Information */}
              <div className="lg:col-span-2 space-y-6">
                {/* Usage Statistics - Editorial Luxury */}
                <div className="bg-white rounded-3xl border-2 border-slate-200 shadow-lg hover:shadow-xl transition-shadow">
                  <div className="px-6 py-5 border-b border-slate-100">
                    <h3 className="text-lg font-light text-slate-900 flex items-center gap-2" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>
                      <div className="w-8 h-8 rounded-2xl bg-gradient-to-br from-slate-700 to-slate-800 flex items-center justify-center shadow-lg">
                        <BarChart3 className="w-4 h-4 text-white" />
                      </div>
                      Usage Statistics
                    </h3>
                    <p className="text-sm text-slate-500 mt-1">See how many of your plan credits you have left.</p>
                  </div>
                  <div className="p-6">
                    {modern ? <SubscriptionOwnerUsage owner={owner} /> : (
                      <div className="text-center py-8 text-slate-500">
                        <p className="text-sm font-medium">Unable to load usage statistics</p>
                      </div>
                    )}
                  </div>
                </div>

                {/* Current Plan Card - Editorial Luxury */}
                <div className="bg-white rounded-3xl border-2 border-slate-200 hover:border-slate-300 transition-all shadow-lg hover:shadow-xl">
                  {/* Plan Header */}
                  <div className="px-6 py-5 border-b border-slate-100">
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-3">
                          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider shadow-sm ${isActive
                            ? 'bg-gradient-to-r from-emerald-500 to-emerald-600 text-white'
                            : isPaused
                              ? 'bg-gradient-to-r from-amber-500 to-amber-600 text-white'
                              : isExpired
                                ? 'bg-slate-200 text-slate-700'
                                : 'bg-slate-200 text-slate-700'
                            }`}>
                            <Circle className={`w-1.5 h-1.5 ${isActive ? 'fill-white animate-pulse' : isPaused ? 'fill-white' : 'fill-slate-600'
                              }`} />
                            {subscriptionData.status.charAt(0).toUpperCase() + subscriptionData.status.slice(1)}
                          </span>
                        </div>
                        <h2 className="text-3xl font-light text-slate-900 mb-2" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>
                          {subscriptionData?.planName || subscriptionData?.plan_type || currentPlan?.name || ''}
                        </h2>
                        <div className="flex items-baseline gap-1">
                          <span className="text-4xl font-light text-slate-900" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>
                            {formatManagementPrice(subscriptionData?.planPrice)}
                          </span>
                          <span className="text-sm text-slate-600 font-light">
                            {managementBillingLabel(subscriptionData.billingCycle)}
                          </span>
                        </div>
                      </div>
                      {isActive && daysRemaining !== null && (
                        <div className="flex flex-col items-end">
                          <span className="text-xs text-slate-500 mb-2 font-semibold uppercase tracking-wider">Remaining</span>
                          <div className={`flex items-center gap-2 px-4 py-2 rounded-2xl shadow-lg ${daysRemaining <= 7
                            ? 'bg-gradient-to-br from-red-500 to-red-600'
                            : daysRemaining <= 15
                              ? 'bg-gradient-to-br from-amber-500 to-amber-600'
                              : 'bg-gradient-to-br from-slate-700 to-slate-800'
                            }`}>
                            <Clock className="w-4 h-4 text-white" />
                            <span className="text-sm font-semibold text-white">
                              {daysRemaining} days
                            </span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Progress Bar */}
                    {isActive && progressPercentage > 0 && (
                      <div className="mt-5 pt-5 border-t border-slate-100">
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-xs text-slate-600 font-semibold uppercase tracking-wider">Subscription Period</span>
                          <span className="text-xs font-bold text-slate-900">{Math.round(progressPercentage)}%</span>
                        </div>
                        <div className="w-full bg-slate-100 rounded-full h-2 shadow-inner">
                          <div
                            className="bg-gradient-to-r from-slate-800 to-slate-900 h-2 rounded-full transition-all duration-500 shadow-sm"
                            style={{ width: `${progressPercentage}%` }}
                          ></div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Plan Features */}
                  <div className="px-6 py-5">
                    <div className="flex items-center justify-between mb-5">
                      <h3 className="text-lg font-light text-slate-900" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>Plan Features</h3>
                      {totalFeaturesCount > 0 && (
                        <span
                          className={`text-xs transition-all duration-300 font-semibold uppercase tracking-wider ${showingAllFeatures ? 'text-slate-700' : 'text-slate-500'
                            }`}
                        >
                          {showingAllFeatures
                            ? `All ${totalFeaturesCount} features`
                            : `${totalFeaturesCount} included`
                          }
                        </span>
                      )}
                    </div>

                    {/* Features List with smooth CSS transitions */}
                    <ul className="space-y-3">
                      {displayFeatures.map((feature, index) => {
                        // Features may be strings or objects with {name, feature_key}.
                        // String features arrive as "raw_key: value" — show the key in plain words.
                        const rawFeature = typeof feature === 'string'
                          ? feature
                          : (feature?.name || feature?.feature_key || '');
                        const featureName = typeof feature === 'string' && rawFeature.includes(':')
                          ? `${humanFeatureName(rawFeature.slice(0, rawFeature.indexOf(':')).trim())}:${rawFeature.slice(rawFeature.indexOf(':') + 1)}`
                          : rawFeature;
                        const featureKeyStr = typeof feature === 'string'
                          ? feature.slice(0, 20)
                          : (feature?.feature_key || feature?.name || String(index));
                        return (
                          <li
                            key={`feature-${featureKeyStr}-${index}`}
                            className="flex items-start gap-3 opacity-100 transform translate-y-0 transition-all duration-300 ease-out group"
                            style={{
                              transitionDelay: `${index * 30}ms`
                            }}
                          >
                            <div className="w-5 h-5 rounded-2xl bg-gradient-to-br from-emerald-400 to-emerald-500 flex items-center justify-center flex-shrink-0 mt-0.5 shadow-lg group-hover:scale-110 transition-transform">
                              <Check className="w-3 h-3 text-white" strokeWidth={3} />
                            </div>
                            <span className="text-sm text-slate-700 font-medium leading-relaxed">{featureName}</span>
                          </li>
                        );
                      })}
                    </ul>

                    {/* Show More/Less Toggle */}
                    {(hasMoreFeatures || showingAllFeatures) && (
                      <button
                        type="button"
                        onClick={handleToggleFeatures}
                        disabled={loadingMoreFeatures}
                        className={`mt-5 w-full flex items-center justify-center gap-2 py-3 px-4 text-sm font-semibold rounded-2xl transition-all duration-200 group ${loadingMoreFeatures
                          ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                          : 'bg-slate-50 text-slate-600 hover:text-slate-900 hover:bg-slate-100 active:scale-[0.98] border border-slate-200'
                          }`}
                      >
                        {loadingMoreFeatures ? (
                          <>
                            <div className="w-4 h-4 border-2 border-slate-300 border-t-slate-600 rounded-full animate-spin" />
                            <span>Loading...</span>
                          </>
                        ) : showingAllFeatures ? (
                          <>
                            <ChevronUp className="w-4 h-4 transition-transform duration-200 group-hover:-translate-y-0.5" />
                            Show less
                          </>
                        ) : (
                          <>
                            <ChevronDown className="w-4 h-4 transition-transform duration-200 group-hover:translate-y-0.5" />
                            {hiddenCount > 0
                              ? `Show ${hiddenCount} more feature${hiddenCount !== 1 ? 's' : ''}`
                              : 'Show all features'
                            }
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {/* Subscription Details - Editorial Luxury */}
                <div className="bg-white rounded-3xl border-2 border-slate-200 shadow-lg hover:shadow-xl transition-shadow">
                  <div className="px-6 py-5 border-b border-slate-100">
                    <h3 className="text-lg font-light text-slate-900 flex items-center gap-2" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>
                      <div className="w-8 h-8 rounded-2xl bg-gradient-to-br from-slate-700 to-slate-800 flex items-center justify-center shadow-lg">
                        <Calendar className="w-4 h-4 text-white" />
                      </div>
                      Subscription Details
                    </h3>
                  </div>
                  <div className="px-6 py-5">
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
                      <div>
                        <dt className="text-xs font-semibold text-slate-500 mb-2 uppercase tracking-wider">Start Date</dt>
                        <dd className="text-sm text-slate-900 font-medium">{formatDate(subscriptionData.startDate)}</dd>
                      </div>
                      <div>
                        <dt className="text-xs font-semibold text-slate-500 mb-2 uppercase tracking-wider">End Date</dt>
                        <dd className="text-sm text-slate-900 font-medium">{subscriptionData.endDate ? formatDate(subscriptionData.endDate) : 'No expiry'}</dd>
                      </div>
                      <div className="sm:col-span-2">
                        <dt className="text-xs font-semibold text-slate-500 mb-3 uppercase tracking-wider">Auto Renewal</dt>
                        <dd className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between p-4 bg-gradient-to-br from-slate-50 to-slate-100 rounded-2xl border border-slate-200">
                          <div className="flex min-w-0 flex-wrap items-center gap-3">
                            <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider shadow-sm ${autoRenewEnabled
                              ? 'bg-gradient-to-r from-emerald-500 to-emerald-600 text-white'
                              : 'bg-slate-200 text-slate-700'
                              }`}>
                              <Circle className={`w-1.5 h-1.5 ${autoRenewEnabled ? 'fill-white animate-pulse' : 'fill-slate-600'
                                }`} />
                              {renewalNotApplicable ? 'Not applicable' : !renewalKnown ? 'Not available' : autoRenewEnabled ? 'Enabled' : 'Disabled'}
                            </span>
                            <span className="text-xs text-slate-600 font-medium">
                              {renewalNotApplicable ? 'No recurring billing for this plan' : isCancelled ? 'Cancelled subscriptions do not renew' : !renewalKnown ? 'Contact support for renewal details' : autoRenewEnabled ? 'Subscription renews automatically' : 'Manual renewal required'}
                            </span>
                          </div>
                          <span className="text-xs text-slate-500">{renewalKnown ? 'Saved setting' : 'Unavailable'}</span>
                        </dd>
                      </div>
                      {subscriptionData.nextBillingDate && autoRenewEnabled && (
                        <div className="sm:col-span-2">
                          <dt className="text-xs font-semibold text-slate-500 mb-2 uppercase tracking-wider">Next Billing Date</dt>
                          <dd className="text-sm text-slate-900 font-medium">{formatDate(subscriptionData.nextBillingDate)}</dd>
                        </div>
                      )}
                    </dl>
                  </div>
                </div>

                {/* Billing History - Editorial Luxury */}
                <div className="bg-white rounded-3xl border-2 border-slate-200 shadow-lg hover:shadow-xl transition-shadow">
                  <button
                    type="button"
                    aria-expanded={showBillingHistory} aria-controls="billing-history-content"
                    onClick={() => setShowBillingHistory(value => !value)}
                    onMouseEnter={() => {
                      // Prefetch on hover for instant display
                      if (!billingHistoryFetched && !loadingBillingHistory) {
                        fetchBillingHistory();
                      }
                    }}
                    className="w-full px-6 py-5 border-b border-slate-100 flex items-center justify-between hover:bg-slate-50 transition-colors rounded-t-3xl"
                  >
                    <h3 className="text-lg font-light text-slate-900 flex items-center gap-2" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>
                      <div className="w-8 h-8 rounded-2xl bg-gradient-to-br from-slate-700 to-slate-800 flex items-center justify-center shadow-lg">
                        <Receipt className="w-4 h-4 text-white" />
                      </div>
                      Billing History
                    </h3>
                    {showBillingHistory ? (
                      <ChevronUp className="w-4 h-4 text-slate-600" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-600" />
                    )}
                  </button>
                  {showBillingHistory && (
                    <div id="billing-history-content" className="px-6 py-4">
                      {loadingBillingHistory ? (
                        <div className="flex items-center justify-center py-8">
                          <div className="w-6 h-6 border-2 border-slate-300 border-t-slate-900 rounded-full animate-spin"></div>
                        </div>
                      ) : billingHistoryError ? (
                        <div role="alert"><button type="button" onClick={() => void fetchBillingHistory()} className="mt-2 underline">Retry billing history</button></div>
                      ) : billingHistory.length === 0 ? (
                        <div className="text-center py-8">
                          <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center mx-auto mb-3">
                            <Receipt className="w-6 h-6 text-slate-400" />
                          </div>
                          <p className="text-sm text-slate-600 font-medium">No billing history found</p>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {billingHistory.map((invoice) => (
                            <div key={invoice.id} className="flex items-center justify-between py-3 border-b border-slate-100 last:border-0">
                              <div className="flex-1">
                                <p className="text-sm font-medium text-slate-900">{invoice.description}</p>
                                <p className="text-xs text-slate-500 mt-0.5">{formatDate(invoice.date)}</p>
                              </div>
                              <div className="flex items-center gap-3">
                                <span className="text-sm font-semibold text-slate-900">{formatManagementPrice(invoice.amount)}</span>
                                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold uppercase tracking-wider shadow-sm ${getStatusBadgeConfig(invoice.status).badgeClass}`}>
                                  <Circle className={`w-1.5 h-1.5 ${getStatusBadgeConfig(invoice.status).iconClass}`} />
                                  {getStatusBadgeConfig(invoice.status).label}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleDownloadInvoice(invoice)}
                                  className="p-2 hover:bg-slate-100 rounded-2xl transition-colors"
                                  title={invoice.receiptUrl ? 'Download Invoice' : 'Receipt unavailable for this transaction'}
                                  aria-label={`Download invoice for ${invoice.description}`}
                                  disabled={isDownloadingInvoice || !invoice.receiptUrl}
                                >
                                  <Download className="w-4 h-4 text-slate-600" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column - Actions & Payment */}
              <div className="lg:col-span-1 space-y-6">
                {/* Quick Actions - Editorial Luxury */}
                <div className="bg-white rounded-3xl border-2 border-slate-200 shadow-lg hover:shadow-xl transition-shadow">
                  <div className="px-5 py-4 border-b border-slate-100">
                    <h3 className="text-lg font-light text-slate-900" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>Quick Actions</h3>
                  </div>
                  <div className="p-4 space-y-3">
                    {!modern && <p className="px-1 text-sm text-slate-600">Your existing purchase keeps its original terms. For renewal or a plan change, contact support using the actions below.</p>}
                    {/* Go to Dashboard - Primary CTA */}
                    {dashboardAvailable && <button
                      type="button"
                      onClick={() => navigate(getDashboardUrl())}
                      className="w-full flex items-center justify-between px-4 py-3 bg-gradient-to-r from-slate-800 to-slate-900 text-white rounded-2xl text-sm font-semibold hover:from-slate-900 hover:to-black transition-all group shadow-lg hover:shadow-xl hover:scale-105"
                    >
                      <span className="flex items-center gap-2">
                        <LayoutDashboard className="w-4 h-4" />
                        {ownerAccess === 'read_only' ? 'View read-only dashboard' : 'Go to Dashboard'}
                      </span>
                      <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                    </button>}

                    {!isCancelled && <button
                      type="button"
                      disabled={!userType} onClick={handleUpgradePlan}
                      className="w-full flex items-center justify-between px-4 py-3 bg-gradient-to-r from-amber-500 to-amber-600 text-white rounded-2xl text-sm font-semibold hover:from-amber-600 hover:to-amber-700 transition-all group shadow-lg hover:shadow-xl hover:scale-105"
                    >
                      <span className="flex items-center gap-2">
                        <TrendingUp className="w-4 h-4" />
                        Upgrade Plan
                      </span>
                      <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                    </button>}

                    {!isCancelled && !renewalNotApplicable && <button
                      type="button"
                      onClick={handleRenewSubscription}
                      className="w-full flex items-center justify-between px-4 py-3 bg-slate-100 text-slate-900 rounded-2xl text-sm font-semibold hover:bg-slate-200 transition-all group border border-slate-200"
                    >
                      <span className="flex items-center gap-2">
                        <RefreshCw className="w-4 h-4" />
                        Renew Now
                      </span>
                      <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                    </button>}


                  </div>
                </div>
                {modern && <div className="bg-white rounded-3xl border-2 border-slate-200 p-5 shadow-lg"><h3 className="text-lg text-slate-900 mb-4">Manage your plan</h3><span id="owner-subscription-actions" /><SubscriptionOwnerActions key={subscriptionData.id} owner={owner} onRefresh={refreshSubscription} /></div>}
                {/* Payment Information - Editorial Luxury */}
                <div className="bg-white rounded-3xl border-2 border-slate-200 shadow-lg hover:shadow-xl transition-shadow">
                  <div className="px-5 py-4 border-b border-slate-100">
                    <h3 className="text-lg font-light text-slate-900 flex items-center gap-2" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>
                      <div className="w-8 h-8 rounded-2xl bg-gradient-to-br from-slate-700 to-slate-800 flex items-center justify-center shadow-lg">
                        <CreditCard className="w-4 h-4 text-white" />
                      </div>
                      Payment Information
                    </h3>
                  </div>
                  <div className="p-5">
                    <dl className="space-y-5">
                      <div>
                        <dt className="text-xs font-semibold text-slate-500 mb-2 uppercase tracking-wider">Payment Status</dt>
                        <dd>
                          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider shadow-sm ${(latestPaymentStatus === 'success' || latestPaymentStatus === 'paid')
                            ? 'bg-gradient-to-r from-emerald-500 to-emerald-600 text-white'
                            : 'bg-slate-200 text-slate-700'
                            }`}>
                            <Circle className={`w-1.5 h-1.5 ${(latestPaymentStatus === 'success' || latestPaymentStatus === 'paid') ? 'fill-white animate-pulse' : 'fill-slate-600'
                              }`} />
                            {managementPaymentLabel(latestPaymentStatus, subscriptionData.billingCycle, subscriptionData.planPrice)}
                          </span>
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-semibold text-slate-500 mb-2 uppercase tracking-wider">Plan Price</dt>
                        <dd className="flex items-baseline gap-1">
                          <span className="text-3xl font-light text-slate-900" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>
                            {formatManagementPrice(subscriptionData.planPrice)}
                          </span>
                          <span className="text-xs text-slate-600 font-medium">
                            {managementBillingLabel(subscriptionData.billingCycle)}
                          </span>
                        </dd>
                      </div>
                      <div className="pt-3 border-t border-slate-200">
                        <button
                          type="button"
                          onClick={() => handleDownloadInvoice(null)}
                          disabled={isDownloadingInvoice || !(subscriptionData.receiptUrl || subscriptionData.razorpayPaymentId || subscriptionData.razorpayOrderId || subscriptionData.razorpaySubscriptionId)}
                          className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-slate-100 text-slate-900 rounded-2xl text-sm font-semibold hover:bg-slate-200 transition-all disabled:opacity-50 disabled:cursor-not-allowed border border-slate-200"
                        >
                          {isDownloadingInvoice ? (
                            <>
                              <div className="w-4 h-4 border-2 border-slate-400 border-t-slate-900 rounded-full animate-spin" />
                              Downloading...
                            </>
                          ) : (
                            <>
                              <Download className="w-4 h-4" />
                              Download Invoice
                            </>
                          )}
                        </button>
                        {!(subscriptionData.receiptUrl || subscriptionData.razorpayPaymentId || subscriptionData.razorpayOrderId || subscriptionData.razorpaySubscriptionId) && (
                          <p className="text-xs text-slate-500 mt-2">A downloadable receipt will appear here once your invoice is ready.</p>
                        )}
                      </div>
                    </dl>
                  </div>
                </div>

                {/* Support Contact - Editorial Luxury */}
                <div className="bg-white rounded-3xl border-2 border-slate-200 shadow-lg hover:shadow-xl transition-shadow">
                  <div className="px-5 py-4 border-b border-slate-100">
                    <h3 className="text-lg font-light text-slate-900 flex items-center gap-2" style={{ fontFamily: 'Georgia, Cambria, "Times New Roman", serif' }}>
                      <div className="w-8 h-8 rounded-2xl bg-gradient-to-br from-slate-700 to-slate-800 flex items-center justify-center shadow-lg">
                        <HelpCircle className="w-4 h-4 text-white" />
                      </div>
                      Need Help?
                    </h3>
                  </div>
                  <div className="p-5 space-y-4">
                    <p className="text-sm text-slate-600 font-light leading-relaxed">
                      Have questions about your subscription or billing?
                    </p>
                    <button
                      type="button"
                      onClick={handleContactSupport}
                      className="w-full flex items-center justify-center gap-2 px-4 py-3 border-2 border-slate-300 text-slate-900 rounded-2xl text-sm font-semibold hover:bg-slate-50 transition-all hover:scale-105"
                    >
                      <Mail className="w-4 h-4" />
                      Contact Support
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

    </div>
  );
}

export default MySubscription;
