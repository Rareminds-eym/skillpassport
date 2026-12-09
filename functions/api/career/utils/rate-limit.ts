// Early per-instance abuse throttle for the Career API.
// Authoritative distributed career.chat admission is enforced by the AI
// Worker's Durable Object at 5 requests per trailing minute. This local
// counter also includes invalid requests and must not be treated as global.

const RATE_LIMIT = 5;
const RATE_WINDOW = 60000; // 60 seconds in milliseconds

interface RateLimitData {
  count: number;
  resetAt: number;
}

export async function checkRateLimit(userId: string, _env?: unknown): Promise<boolean> {
  return checkRateLimitLocal(userId);
}

// In-memory rate limiting
const rateLimitCache = new Map<string, { count: number; resetAt: number }>();
const CLEANUP_INTERVAL = 300000;
let lastCleanup = Date.now();

function cleanupExpiredEntries() {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL) return;
  for (const [userId, limit] of rateLimitCache.entries()) {
    if (now > limit.resetAt + RATE_WINDOW) {
      rateLimitCache.delete(userId);
    }
  }
  lastCleanup = now;
}

function checkRateLimitLocal(userId: string): boolean {
  cleanupExpiredEntries();
  const now = Date.now();
  const userLimit = rateLimitCache.get(userId);
  if (!userLimit || now > userLimit.resetAt) {
    rateLimitCache.set(userId, { count: 1, resetAt: now + RATE_WINDOW });
    return true;
  }
  if (userLimit.count >= RATE_LIMIT) {
    return false;
  }
  userLimit.count++;
  return true;
}

export function getRateLimitInfo(userId: string): { remaining: number; resetAt: number } {
  const userLimit = rateLimitCache.get(userId);
  if (!userLimit) {
    return { remaining: RATE_LIMIT, resetAt: Date.now() + RATE_WINDOW };
  }
  return {
    remaining: Math.max(0, RATE_LIMIT - userLimit.count),
    resetAt: userLimit.resetAt,
  };
}
