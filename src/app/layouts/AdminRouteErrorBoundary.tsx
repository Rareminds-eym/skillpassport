import React, { Component, ErrorInfo, ReactNode } from 'react';
import { useRouteError, useNavigate } from 'react-router-dom';
import { ExclamationTriangleIcon, ArrowPathIcon, HomeIcon } from '@heroicons/react/24/outline';
import { getLogger } from '@/shared/config/logging';

const logger = getLogger('admin-route-error-boundary');

interface ErrorFallbackProps {
  error: Error | null;
  onRetry: () => void;
  onGoDashboard?: () => void;
}

export const AdminErrorFallbackView: React.FC<ErrorFallbackProps> = ({
  error,
  onRetry,
  onGoDashboard,
}) => {
  const isDev = Boolean(import.meta.env.DEV);

  return (
    <div className="min-h-[50vh] flex items-center justify-center p-6">
      <div className="max-w-xl w-full bg-white rounded-2xl border border-red-100 shadow-sm p-8 text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-red-50 text-red-600 mb-4">
          <ExclamationTriangleIcon className="h-8 w-8" aria-hidden="true" />
        </div>

        <h2 className="text-xl font-bold text-gray-900 mb-2">
          Unable to Load This Section
        </h2>
        <p className="text-sm text-gray-600 mb-6 max-w-md mx-auto">
          An unexpected error occurred while loading this page. You can try refreshing the section or navigate back to the dashboard.
        </p>

        {/* Developer error details in development mode */}
        {error && (
          <details className="mb-6 text-left bg-gray-50 border border-gray-200 rounded-lg p-3 text-xs">
            <summary className="font-semibold text-gray-700 cursor-pointer select-none">
              Developer Error Details ({error.name || 'Error'})
            </summary>
            <div className="mt-2 text-red-700 font-mono whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
              <p className="font-bold">{error.message || String(error)}</p>
              {error.stack && (
                <pre className="mt-2 text-gray-600 text-[11px] leading-tight">
                  {error.stack}
                </pre>
              )}
            </div>
          </details>
        )}

        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition"
          >
            <ArrowPathIcon className="h-4 w-4" />
            Try Again
          </button>

          {onGoDashboard && (
            <button
              type="button"
              onClick={onGoDashboard}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 transition"
            >
              <HomeIcon className="h-4 w-4 text-gray-500" />
              Go to Dashboard
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

/**
 * Route-level error boundary wrapping page content inside AdminLayout.
 * Preserves the Header and Sidebar while displaying a clean fallback.
 */
export class AdminRouteErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    logger.error('Admin page encountered an unhandled error:', error, {
      componentStack: errorInfo.componentStack,
    });
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;

      return (
        <AdminErrorFallbackView
          error={this.state.error}
          onRetry={this.handleRetry}
          onGoDashboard={() => {
            window.location.href = '/college-admin/dashboard';
          }}
        />
      );
    }

    return this.props.children;
  }
}

/**
 * React Router errorElement fallback component.
 */
export const AdminRouteErrorElement: React.FC = () => {
  const routeError = useRouteError() as Error | null;
  const navigate = useNavigate();

  return (
    <AdminErrorFallbackView
      error={routeError instanceof Error ? routeError : new Error(String(routeError || 'Route Error'))}
      onRetry={() => window.location.reload()}
      onGoDashboard={() => navigate('/college-admin/dashboard')}
    />
  );
};

export default AdminRouteErrorBoundary;
