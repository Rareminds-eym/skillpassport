// @vitest-environment node
import { expect, it, vi } from 'vitest';

// Isolate the API barrel from unrelated application initialization and requests.
vi.mock('./subscriptionService', () => ({}));
vi.mock('./paymentVerificationService', () => ({}));
vi.mock('./organizationService', () => ({}));
vi.mock('./licensePoolService', () => ({}));
vi.mock('./entitlementService', () => ({}));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { fetch: vi.fn() } }));
vi.mock('@/shared/api/httpClient', () => ({ DEFAULT_TIMEOUT: 30000 }));

import * as subscriptionApi from './index';
import { verifyPayment } from './paymentsApiService';
import { loadRazorpayScript, verifyPayment as checkoutVerifyPayment } from './razorpayService';

it('exports the canonical payment verifier alongside browser checkout functions', () => {
  expect(subscriptionApi.verifyPayment).toBe(verifyPayment);
  expect(subscriptionApi.verifyPayment).not.toBe(checkoutVerifyPayment);
  expect(subscriptionApi.loadRazorpayScript).toBe(loadRazorpayScript);
});
