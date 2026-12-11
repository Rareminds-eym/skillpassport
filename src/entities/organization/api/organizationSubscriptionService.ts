import { apiGet } from '@/shared/api/apiClient';
import { getLogger } from '@/shared/config/logging';

const logger = getLogger('organizationSubscription');

export interface OrganizationSubscription {
  id: string;
  organizationId: string;
  organizationType: 'school' | 'college' | 'university';
  subscriptionPlanId: string;
  planName?: string;
  planCode?: string;
  purchasedBy: string;
  totalSeats: number;
  assignedSeats: number;
  availableSeats: number;
  targetMemberType: 'educator' | 'learner' | 'both';
  status: 'active' | 'paused' | 'cancelled' | 'expired' | 'grace_period';
  startDate: string;
  endDate: string;
  autoRenew: boolean;
  pricePerSeat: number;
  totalAmount: number;
  discountPercentage: number;
  finalAmount: number;
  razorpaySubscriptionId?: string;
  razorpayOrderId?: string;
  createdAt: string;
  updatedAt: string;
  cancelledAt?: string;
  cancellationReason?: string;
}

export interface OrgSubscriptionPurchaseRequest {
  organizationId: string;
  organizationType: 'school' | 'college' | 'university';
  planId: string;
  seatCount: number;
  targetMemberType: 'educator' | 'learner' | 'both';
  billingCycle: 'monthly' | 'annual';
  autoRenew: boolean;
  paymentMethod: string;
}

export interface PricingBreakdown {
  basePrice: number;
  seatCount: number;
  subtotal: number;
  discountPercentage: number;
  discountAmount: number;
  taxAmount: number;
  finalAmount: number;
  pricePerSeat: number;
}

export interface RenewalOptions {
  seatCount?: number;
  autoRenew?: boolean;
  billingCycle?: 'monthly' | 'annual';
}

export function calculateVolumeDiscount(seatCount: number): number {
  if (seatCount >= 500) return 30;
  if (seatCount >= 100) return 20;
  if (seatCount >= 50) return 10;
  return 0;
}

export function calculateBulkPricing(basePricePerSeat: number, seatCount: number): PricingBreakdown {
  const subtotal = basePricePerSeat * seatCount;
  const discountPercentage = calculateVolumeDiscount(seatCount);
  const discountAmount = (subtotal * discountPercentage) / 100;
  const afterDiscount = subtotal - discountAmount;
  const taxAmount = afterDiscount * 0.18;
  const finalAmount = afterDiscount + taxAmount;
  return { basePrice: basePricePerSeat, seatCount, subtotal, discountPercentage, discountAmount, taxAmount, finalAmount, pricePerSeat: finalAmount / seatCount };
}

export class OrganizationSubscriptionService {
  async getOrganizationSubscriptions(organizationId: string, organizationType: 'school' | 'college' | 'university'): Promise<OrganizationSubscription[]> {
    try {
      const result = await apiGet<any[]>(`/organization?action=getSubscriptions&orgId=${encodeURIComponent(organizationId)}&orgType=${organizationType}`);
      return (result?.data || []).map(this.mapToOrganizationSubscription);
    } catch (error) {
      logger.error('Error fetching organization subscriptions', error as Error);
      throw error;
    }
  }

  async getSubscriptionById(subscriptionId: string): Promise<OrganizationSubscription | null> {
    try {
      const result = await apiGet<any>(`/organization?action=getSubscriptions&subId=${encodeURIComponent(subscriptionId)}`);
      return result?.data ? this.mapToOrganizationSubscription(result.data) : null;
    } catch (error) {
      logger.error('Error fetching subscription', error as Error);
      return null;
    }
  }

  private mapToOrganizationSubscription(data: any): OrganizationSubscription {
    return {
      id: data.id,
      organizationId: data.organization_id,
      organizationType: data.organization_type,
      subscriptionPlanId: data.plan_id,
      planName: data.plan_name ?? 'Standard Plan',
      planCode: data.plan_code,
      purchasedBy: data.user_id,
      totalSeats: data.seat_count || 0,
      assignedSeats: data.assigned_seats || 0,
      availableSeats: (data.seat_count || 0) - (data.assigned_seats || 0),
      targetMemberType: data.target_member_type || 'both',
      status: data.status,
      startDate: data.subscription_start_date,
      endDate: data.subscription_end_date,
      autoRenew: data.auto_renew ?? false,
      pricePerSeat: parseFloat(data.price_per_seat ?? '0'),
      totalAmount: parseFloat(data.total_amount ?? data.plan_amount ?? '0'),
      discountPercentage: data.discount_percentage || 0,
      finalAmount: parseFloat(data.final_amount ?? data.plan_amount ?? '0'),
      razorpaySubscriptionId: data.razorpay_subscription_id,
      razorpayOrderId: data.razorpay_order_id,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
      cancelledAt: data.cancelled_at,
      cancellationReason: data.cancellation_reason,
    };
  }
}

export const organizationSubscriptionService = new OrganizationSubscriptionService();
