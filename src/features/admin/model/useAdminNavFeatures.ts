import { useQuery } from '@tanstack/react-query';

import { useUser } from '@/shared/model/authStore';
import { apiGet } from '@/shared/api/apiClient';

/**
 * One row of the admin-dashboard nav feature catalog (synced from sso-worker's
 * public.feature_keys — see functions/api/admin-nav-features.ts). Maps a
 * nav item's path to its catalog feature key. (Hybrid subset gating was
 * removed with the hybrid activation flow; nav access is governed by the
 * endpoint's organization-subscription check.)
 */
export interface AdminNavFeature {
  key: string;
  role: string;
  nav_group: string | null;
  nav_label: string;
  nav_path: string;
  display_order: number;
}

const STALE_TIME = 30 * 60 * 1000; // 30 minutes — this catalog changes rarely

/**
 * Fetches the admin-dashboard nav feature catalog for the given role.
 *
 * Used by layouts to show the verifying state while the catalog loads;
 * nothing about which keys exist is hardcoded in the frontend.
 */
export function useAdminNavFeatures(role: string | null | undefined) {
  const user = useUser();
  const query = useQuery<{ featureKeys: AdminNavFeature[] }>({
    queryKey: ['admin-nav-features', user?.id, user?.orgId, role],
    queryFn: async () => {
      const response: any = await apiGet(`/admin-nav-features?role=${encodeURIComponent(role as string)}`);
      return response.data;
    },
    enabled: !!user && ['college_admin', 'school_admin', 'university_admin'].includes(role || ''),
    staleTime: 60_000,
    gcTime: STALE_TIME,
    refetchOnWindowFocus: true,
  });

  return {
    navFeatures: query.data?.featureKeys || [],
    ready: !!query.data && !query.isError,
    loading: query.isLoading,
    error: query.error,
  };
}
