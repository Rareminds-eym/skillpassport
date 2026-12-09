import { createAuthClient } from "@rareminds-eym/auth-client";

// The auth-client validates that requests come from the configured origin
// For local development, we accept both localhost and 127.0.0.1
const getAuthOrigin = () => {
  if (typeof window === "undefined") return undefined;
  
  // Always use the actual window.location.origin
  // The SSO worker's ALLOWED_ORIGINS includes both localhost and 127.0.0.1 variants
  return window.location.origin;
};

export const authClient = createAuthClient({
  namespace: "skillpassport-auth",
  // Origin matches the current page's origin (localhost:3000, 127.0.0.1:8788, etc.)
  // The SSO worker validates against its ALLOWED_ORIGINS list
  origin: getAuthOrigin(),
  // The auth-client needs to know where to send requests
  // In production this is inferred from origin, but in dev we need to be explicit
  // The Pages Functions proxy will forward /api/auth/* to the SSO worker
  endpoint: typeof window !== "undefined" ? `${window.location.origin}/api/auth` : undefined,
  csrf: { name: "X-RM-CSRF", value: "1" },
});
