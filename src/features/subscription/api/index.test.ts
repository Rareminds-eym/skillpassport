// @vitest-environment node
import { expect, it, vi } from 'vitest';

// Isolate the API barrel from unrelated application initialization and requests.
vi.mock('./entitlementService', () => ({}));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { fetch: vi.fn() } }));
vi.mock('@/shared/api/httpClient', () => ({ DEFAULT_TIMEOUT: 30000 }));

import * as subscriptionApi from './index';
import { loadRazorpayScript } from './razorpayService';

it('exports browser checkout functions from the API barrel', () => {
  expect(subscriptionApi.loadRazorpayScript).toBe(loadRazorpayScript);
});
