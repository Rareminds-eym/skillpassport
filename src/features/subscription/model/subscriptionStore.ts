import { addOnCostSummary } from '../lib/subscriptionPresentation';
import { useAuthStore } from '@/shared/model/authStore';
import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import addOnPaymentService from '../api/addOnPaymentService';
import { entitlementService } from '../api/entitlementService';
import { clearFeatureAccessCache } from './useFeatureGate';

// ============================================================================
// Types
// ============================================================================

export const WARNING_TYPES = {
  EXPIRING_SOON: 'expiring_soon' as const,
  GRACE_PERIOD: 'grace_period' as const,
  PAUSED: 'paused' as const
} as const;

export const ACCESS_REASONS = {
  ACTIVE: 'active',
  PAUSED: 'paused',
  GRACE_PERIOD: 'grace_period',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled',
  NO_SUBSCRIPTION: 'no_subscription',
} as const;

export interface Entitlement {
  id: string;
  feature_key: string;
  status: 'active' | 'grace_period' | 'cancelled' | 'expired';
  end_date?: string;
  [key: string]: any;
}

export interface SubscriptionCost {
  monthly: number | null;
  annual: number | null;
}

// ============================================================================
// Store State Interface
// ============================================================================

interface SubscriptionState {
  entitlementsUserId: string | null;
  userEntitlements: Entitlement[];
  activeEntitlements: Entitlement[];
  totalAddOnCost: SubscriptionCost;
  isLoadingEntitlements: boolean;
  entitlementsError: Error | null;

  isPurchasing: boolean;
  isCancelling: boolean;
  purchaseError: string | null;

  _fetchEntitlementsPromise: Promise<void> | null;

  fetchUserEntitlements: (userId?: string) => Promise<void>;
  setEntitlementsData: (data: Partial<SubscriptionState>) => void;
  setPurchaseState: (state: { isPurchasing?: boolean; isCancelling?: boolean; purchaseError?: string | null }) => void;
  clearAccessCache: () => void;
  clearPurchaseError: () => void;
  hasAddOnAccessSync: (featureKey: string) => boolean;
}

// ============================================================================
// Store
// ============================================================================

export const useSubscriptionStore = create<SubscriptionState>()(
  immer((set, get) => ({
    entitlementsUserId: null,
    userEntitlements: [],
    activeEntitlements: [],
    totalAddOnCost: { monthly: null, annual: null },
    isLoadingEntitlements: false,
    entitlementsError: null,

    isPurchasing: false,
    isCancelling: false,
    purchaseError: null,

    _fetchEntitlementsPromise: null,

    fetchUserEntitlements: async (explicitUserId?: string) => {
      const userId = explicitUserId || useAuthStore.getState().user?.id;
      if (!userId) return;

      if (userId !== useAuthStore.getState().user?.id) throw new Error('Entitlement account scope differs.');
      if (get().entitlementsUserId !== userId) set(s => {
        s.entitlementsUserId = userId; s.userEntitlements = []; s.activeEntitlements = [];
        s.totalAddOnCost = { monthly: null, annual: null }; s._fetchEntitlementsPromise = null;
      });
      if (get()._fetchEntitlementsPromise) {
        return get()._fetchEntitlementsPromise;
      }

      const fetchPromise = (async () => {
        set((s) => { s.isLoadingEntitlements = true; s.entitlementsError = null; });
        try {
          const result = await entitlementService.getUserEntitlements(userId);
          if (get().entitlementsUserId !== userId || useAuthStore.getState().user?.id !== userId) return;

          if (result.success && result.data) {
            const entitlements = result.data;
            const now = new Date();
            set((s) => {
              s.userEntitlements = entitlements as any;
              s.totalAddOnCost = addOnCostSummary(entitlements);
              s.activeEntitlements = (entitlements as any[]).filter((ent) => {
                if (ent.status === 'active' || ent.status === 'grace_period') return true;
                if (ent.status === 'cancelled' && ent.end_date && new Date(ent.end_date) >= now) return true;
                return false;
              });
              s.isLoadingEntitlements = false;
            });
          } else {
            set((s) => {
              s.isLoadingEntitlements = false;
              s.entitlementsError = new Error(result.error || 'Failed to fetch entitlements');
            });
          }
        } catch (err) {
          if (get().entitlementsUserId !== userId) return;
          set((s) => {
            s.isLoadingEntitlements = false;
            s.entitlementsError = err instanceof Error ? err : new Error(String(err));
          });
        } finally {
          if (get().entitlementsUserId === userId) set((s) => { s._fetchEntitlementsPromise = null; });
        }
      })();

      set((s) => { s._fetchEntitlementsPromise = fetchPromise; });

      return fetchPromise;
    },

    setEntitlementsData: (data) => {
      set((state) => {
        if (data.userEntitlements) {
          state.userEntitlements = data.userEntitlements;
          state.totalAddOnCost = addOnCostSummary(data.userEntitlements);
          const now = new Date();
          state.activeEntitlements = data.userEntitlements.filter((ent) => {
            if (ent.status === 'active' || ent.status === 'grace_period') return true;
            if (ent.status === 'cancelled' && ent.end_date && new Date(ent.end_date) >= now) return true;
            return false;
          });
        }
        if (data.totalAddOnCost) state.totalAddOnCost = data.totalAddOnCost;
        if (data.isLoadingEntitlements !== undefined) state.isLoadingEntitlements = data.isLoadingEntitlements;
        if (data.entitlementsError !== undefined) state.entitlementsError = data.entitlementsError;
      });
    },

    setPurchaseState: (purchaseState) => {
      set((state) => {
        if (purchaseState.isPurchasing !== undefined) state.isPurchasing = purchaseState.isPurchasing;
        if (purchaseState.isCancelling !== undefined) state.isCancelling = purchaseState.isCancelling;
        if (purchaseState.purchaseError !== undefined) state.purchaseError = purchaseState.purchaseError;
      });
    },

    clearAccessCache: () => {
      clearFeatureAccessCache();
      set((state) => {
        state.entitlementsUserId = null;
        state.userEntitlements = [];
        state.totalAddOnCost = { monthly: null, annual: null };
        state.activeEntitlements = [];
        state._fetchEntitlementsPromise = null;
      });
    },

    clearPurchaseError: () => {
      set((state) => { state.purchaseError = null; });
    },

    hasAddOnAccessSync: (featureKey) => {
      const { activeEntitlements } = get();
      const user = useAuthStore.getState().user;
      return !!user && activeEntitlements.some((ent) => ent.feature_key === featureKey
        && (!ent.grant_tenant_id || ent.grant_tenant_id === user.id || ent.grant_tenant_id === user.orgId)
        && (!ent.end_date || new Date(ent.end_date).getTime() >= Date.now()));
    },
  }))
);

// ============================================================================
// Convenience Hooks
// ============================================================================

export const useUserEntitlements = () => {
  const entitlementsUserId = useSubscriptionStore(s => s.entitlementsUserId);
  const userEntitlements = useSubscriptionStore((s) => s.userEntitlements);
  const activeEntitlements = useSubscriptionStore((s) => s.activeEntitlements);
  const totalAddOnCost = useSubscriptionStore((s) => s.totalAddOnCost);
  const isLoadingEntitlements = useSubscriptionStore((s) => s.isLoadingEntitlements);
  const entitlementsError = useSubscriptionStore((s) => s.entitlementsError);
  const hasAddOnAccessSync = useSubscriptionStore((s) => s.hasAddOnAccessSync);
  const fetchUserEntitlements = useSubscriptionStore((s) => s.fetchUserEntitlements);

  return { entitlementsUserId, userEntitlements, activeEntitlements, totalAddOnCost, isLoadingEntitlements, entitlementsError, hasAddOnAccessSync, fetchUserEntitlements };
};

export const useSubscriptionPurchase = () => {
  const isPurchasing = useSubscriptionStore((s) => s.isPurchasing);
  const isCancelling = useSubscriptionStore((s) => s.isCancelling);
  const purchaseError = useSubscriptionStore((s) => s.purchaseError);
  const clearPurchaseError = useSubscriptionStore((s) => s.clearPurchaseError);
  const setPurchaseState = useSubscriptionStore((s) => s.setPurchaseState);

  const purchaseAddOn = async (featureKey: string, billingPeriod: string = 'monthly') => {
    const user = useAuthStore.getState().user;
    if (!user) throw new Error('Not authenticated');
    setPurchaseState({ isPurchasing: true, purchaseError: null });
    try {
      const result = await addOnPaymentService.createAddOnOrder({
        featureKey,
        userId: user.id,
        billingPeriod,
        userEmail: user.email || '',
        userName: user.user_metadata?.name || user.email || '',
      });
      setPurchaseState({ isPurchasing: false });
      return result;
    } catch (err: any) {
      setPurchaseState({ isPurchasing: false, purchaseError: err.message });
      throw err;
    }
  };

  const purchaseBundle = async (bundleId: string, billingPeriod: string = 'monthly') => {
    const user = useAuthStore.getState().user;
    if (!user) throw new Error('Not authenticated');
    setPurchaseState({ isPurchasing: true, purchaseError: null });
    try {
      const result = await addOnPaymentService.createBundleOrder({
        bundleId,
        userId: user.id,
        billingPeriod,
        userEmail: user.email || '',
        userName: user.user_metadata?.name || user.email || '',
      });
      setPurchaseState({ isPurchasing: false });
      return result;
    } catch (err: any) {
      setPurchaseState({ isPurchasing: false, purchaseError: err.message });
      throw err;
    }
  };

  return { isPurchasing, isCancelling, purchaseError, clearPurchaseError, purchaseAddOn, purchaseBundle };
};

// Combined hook – single import for components that need entitlements + purchase
export const useSubscription = () => {
  const entitlements = useUserEntitlements();
  const purchase = useSubscriptionPurchase();

  return {
    ...entitlements,
    ...purchase,
    refreshAccess: async () => {
      clearFeatureAccessCache();
      await useSubscriptionStore.getState().fetchUserEntitlements();
    },
    cancelAddOn: async (entitlementId: string) => {
      const result = await entitlementService.cancelAddOn(entitlementId);
      if (!result.success) throw new Error(result.error || 'Unable to cancel add-on.');
      await useSubscriptionStore.getState().fetchUserEntitlements();
      return result;
    },
  };
};


