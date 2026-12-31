/// <reference types="@cloudflare/workers-types" />
import type { VerifiedAuthUser as SSOAuthUser, VerifiedAuthContext } from "@rareminds-eym/auth-core";
import { createAuth } from "@rareminds-eym/auth-core";
import { can, type PermissionContextLike } from "@rareminds-eym/entitlements";
import { createSsoGateway } from "@rareminds-eym/sso-gateway";
import { APPROVED_ORIGINS } from "./app-origins";
import { requireAdminRequestFeature, requireInstitutionStaff, requireOwnInstitution } from './admin-gate';
import { ADMIN_ROLES } from "./roleCategories";
import { platformOrgId } from './platform-org';
import { getServiceClient } from "./supabase";
import type { PagesEnv } from "./types";
import { guardExternalTeachingRequest } from './external-teaching-access';

// NOTE: Do NOT cache the auth instance across requests.
// env.SSO_SERVICE is a request-scoped service binding — caching it in a
// module-level variable causes "Cannot perform I/O on behalf of a different
// request" errors in the Workers runtime on subsequent requests.

export function getAuthInstance(env: Record<string, unknown>): ReturnType<typeof createAuth> {
  const ssoRpcRaw = env.SSO_SERVICE;
  if (!ssoRpcRaw || typeof ssoRpcRaw !== "object") {
    throw new Error(
      "SSO_SERVICE must be a Service Binding to the SSO worker. Check wrangler.toml."
    );
  }

  try {
    return createAuth({
      sso: ssoRpcRaw as any,
      issuer: "sso-api",
      audience: "sso-client",
      approvedOrigins: [...APPROVED_ORIGINS],
      credentialedCors: {
        origins: [...APPROVED_ORIGINS],
      },
      csrf: { name: "X-RM-CSRF", value: "1" },
      cookieMaxAgeSeconds: 604800,
      ssoRequestTimeoutMs: 5000,
    });
  } catch (error) {
    throw new Error(
      `Failed to initialize auth-core: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

export function getSsoGatewayInstance(env: Record<string, unknown>): ReturnType<typeof createSsoGateway> {
  const ssoRpcRaw = env.SSO_SERVICE;
  if (!ssoRpcRaw || typeof ssoRpcRaw !== "object") {
    throw new Error(
      "SSO_SERVICE must be a Service Binding to the SSO worker. Check wrangler.toml."
    );
  }

  return createSsoGateway({
    sso: ssoRpcRaw as any,
    issuer: "sso-api",
    audience: "sso-client",
    basePath: "/api/auth",
    approvedOrigins: [...APPROVED_ORIGINS],
    csrf: { name: "X-RM-CSRF", value: "1" },
    cookieMaxAgeSeconds: 604800,
    ssoRequestTimeoutMs: 5000,
  });
}

/**
 * Checks email verification from the SSO JWT claim (authoritative source).
 * C2/C3 fix: No Supabase DB fallback, no frozen-object mutation, no PII logging.
 */
function requireVerifiedEmail(user: SSOAuthUser): Response | null {
  if (user.is_email_verified) return null;

  return new Response(
    JSON.stringify({
      error: "Email verification required",
      code: "EMAIL_NOT_VERIFIED",
      message: "Please verify your email address to access this feature",
    }),
    {
      status: 403,
      headers: {
        "Content-Type": "application/json",
        "X-Error-Code": "EMAIL_NOT_VERIFIED",
      },
    }
  );
}

export function withAuth(handler: (context: any) => Response | Promise<Response>) {
  return async (context: any) => {
    const env = context.env as Record<string, unknown>;
    const auth = getAuthInstance(env);

    const authenticate = auth.authenticate(async (_req: Request, authedContext: VerifiedAuthContext) => {
      context.data = context.data ?? {};
      context.data.user = authedContext.user;

      const blocked = requireVerifiedEmail(authedContext.user);
      if (blocked) return blocked;
      // Suspended, inactive or expired members keep their roles in refreshed tokens; deny them here.
      if (authedContext.user.membership_status !== 'active') {
        return Response.json({ error: 'Organization membership is not active', code: 'INACTIVE_MEMBERSHIP' }, { status: 403 });
      }
      if (authedContext.user.user_metadata?.must_change_password === true) {
        return Response.json({ error: 'Change your temporary password before accessing teaching data',
          code: 'PASSWORD_CHANGE_REQUIRED' }, { status: 403 });
      }
      const teachingDenied=await guardExternalTeachingRequest(authedContext.user,env,context.request);
      if(teachingDenied)return teachingDenied;

      // Async self-heal (eventual, no block) where SYNC_QUEUE consumer is absent.
      // Gated by heal-user flag (Flagship binding or env HEAL_MODE). Fail-soft never blocks request.
      // Heals users/learners/members/subscription when any is missing (full parity).
      try {
        const waitUntil = (context as any).waitUntil as ((p: Promise<any>) => void) | undefined;
        const healPromise = (async () => {
          const { isHealEnabled } = await import('./healConfig');
          if (!await isHealEnabled(env as Record<string, unknown>, 'heal-user')) {
            const { createLogger } = await import('./logger');
            createLogger('heal-user').info('heal_metric', { metric: 'heal_cache_miss_total', status: 'heal_disabled', flag: 'heal-user', userId: authedContext.user.sub } as any);
            return;
          }
          const { getServiceClient: getSvc } = await import('./supabase');
          const { ensureAppUserAndLearner } = await import('./heal-user');
          const svc = getSvc(env as any);
          const { data: u } = await (svc as any).from('users').select('id').eq('id', authedContext.user.sub).maybeSingle();
          const getSub2 = (await import('../shared/lib/subscription-access')).getServiceUserSubscription;
          const sub = await getSub2(env as any, authedContext.user.sub);
          // Membership projection parity: seat/organization endpoints authorize
          // against organization_members, so a user with a profile + subscription
          // but no membership row for the token's org (e.g. freshly provisioned
          // college orgs) must heal too — otherwise they are denied as "not a
          // member". Org-less tokens (personal accounts) skip this check so they
          // do not heal-attempt on every request.
          // Platform-org claims mean "no institution" (personal accounts live in the platform org);
          // treat them as absent so the app-rows check below can still trigger heal.
          const platformOrg = platformOrgId(env);
          if (!platformOrg) {
            const { createLogger } = await import('./logger');
            createLogger('heal-user').error('heal_config_missing', new Error('PLATFORM_ORG_ID is not configured'), { userId: authedContext.user.sub });
            return;
          }
          const rawTokenOrgId = (authedContext.user as { org_id?: string }).org_id;
          const tokenOrgId = rawTokenOrgId && rawTokenOrgId.toLowerCase() !== platformOrg ? rawTokenOrgId : null;
          const memberRows = tokenOrgId
            ? (await (svc as any).from('organization_members').select('id').eq('user_id', authedContext.user.sub).eq('organization_id', tokenOrgId).limit(1)).data
            // Org-less token but app-side rows exist: the SSO membership may be
            // missing entirely (pre-fix accepts) — heal reverse-backfills it.
            // No app rows either -> personal account, skip (sentinel below).
            : (await (svc as any).from('organization_members').select('id').eq('user_id', authedContext.user.sub).limit(1)).data?.length
              ? null
              : [{ id: 'org-less' }];
          if (!u || !sub || !memberRows?.length) {
            await ensureAppUserAndLearner(svc as any, env as any, { sub: authedContext.user.sub, email: authedContext.user.email }, crypto.randomUUID());
          }
        })().catch(() => {});
        if (waitUntil) waitUntil(healPromise);
        else healPromise.catch(() => {});
      } catch {
        // fail-soft
      }

      const staffDenied = await requireInstitutionStaff(env as unknown as PagesEnv, context.request, authedContext.user);
      if (staffDenied) return staffDenied;
      const tenantDenied = await requireOwnInstitution(env as unknown as PagesEnv, context.request, authedContext.user);
      if (tenantDenied) return tenantDenied;

      if (/^\/api\/(college-admin|school-admin|university-admin)(\/|$)/.test(new URL(context.request.url).pathname)) {
        const featureDenied = await requireAdminRequestFeature(env as unknown as PagesEnv, context.request, authedContext.user);
        if (featureDenied) return featureDenied;
      }

      // LAYER 1: Check college_educator accountStatus on every authenticated request
      if (authedContext.user.roles?.includes('college_educator')) {
        try {
          const supabase = getServiceClient(env as unknown as PagesEnv);
          const { data: lecturer, error } = await supabase
            .from('college_lecturers')
            .select('accountStatus')
            .eq('user_id', authedContext.user.sub)
            .maybeSingle();

          if (error) {
            console.error('[Auth] Layer 1 college_educator status check failed:', error);
            return new Response(
              JSON.stringify({
                error: 'Authentication service temporarily unavailable. Please try again.',
                message: 'Authentication service temporarily unavailable. Please try again.',
                code: 'AUTH_SERVICE_UNAVAILABLE'
              }),
              { status: 503, headers: { 'Content-Type': 'application/json', 'X-Error-Code': 'AUTH_SERVICE_UNAVAILABLE' } }
            );
          }

          if (!lecturer) {
            // User has college_educator role but no lecturer record - fail closed
            console.error('[Auth] Layer 1 college_educator has no lecturer record:', authedContext.user.sub);
            return new Response(
              JSON.stringify({
                error: 'Account configuration error. Please contact your administrator.',
                message: 'Account configuration error. Please contact your administrator.',
                code: 'ACCOUNT_DATA_MISSING'
              }),
              { status: 403, headers: { 'Content-Type': 'application/json', 'X-Error-Code': 'ACCOUNT_DATA_MISSING' } }
            );
          }

          if (lecturer.accountStatus !== 'active') {
            console.log('[Auth] Layer 1 blocked college_educator request:', {
              userId: authedContext.user.sub,
              accountStatus: lecturer.accountStatus
            });
            const messages: Partial<Record<string, string>> = {
              'deactivated': 'Your account has been deactivated. Please contact your administrator.',
              'suspended': 'Your account has been suspended. Please contact your administrator.',
              'pending': 'Your account is pending approval. Please contact your administrator.',
            };
            const message = messages[lecturer.accountStatus] || 'Your account is not active. Please contact your administrator.';
            return new Response(
              JSON.stringify({
                error: message,
                message: message,
                code: 'ACCOUNT_INACTIVE'
              }),
              { status: 403, headers: { 'Content-Type': 'application/json', 'X-Error-Code': 'ACCOUNT_INACTIVE' } }
            );
          }
        } catch (err) {
          console.error('[Auth] Layer 1 exception:', err);
          return new Response(
            JSON.stringify({
              error: 'Authentication service temporarily unavailable. Please try again.',
              message: 'Authentication service temporarily unavailable. Please try again.',
              code: 'AUTH_SERVICE_UNAVAILABLE'
            }),
            { status: 503, headers: { 'Content-Type': 'application/json', 'X-Error-Code': 'AUTH_SERVICE_UNAVAILABLE' } }
          );
        }
      }

      return handler(context);
    });

    return authenticate(context.request);
  };
}

export function withAuthAllowUnverified(handler: (context: any) => Promise<Response>) {
  return async (context: any) => {
    const env = context.env as Record<string, string | Fetcher>;
    const auth = getAuthInstance(env);

    const authenticate = auth.authenticate(async (_req: Request, authedContext: VerifiedAuthContext) => {
      context.data = context.data ?? {};
      context.data.user = authedContext.user;

      return handler(context);
    });

    return authenticate(context.request);
  };
}

export interface AuthUser extends SSOAuthUser {
  id: string;
  name?: string;
  phone?: string;
}

export function getContextUser(context: { data?: { user?: SSOAuthUser } }): AuthUser {
  const user = context.data?.user;
  if (!user) {
    throw new Error(
      "getContextUser: context.data.user is not set. Ensure this handler is wrapped with `withAuth`."
    );
  }
  return { ...user, id: user.sub };
}

type AuthHandler = Parameters<typeof withAuth>[0];

export function requireRole(allowedRoles: string | readonly string[], handler: AuthHandler): AuthHandler;
export function requireRole(allowedRoles: string | readonly string[]): (handler: AuthHandler) => AuthHandler;
export function requireRole(
  allowedRoles: string | readonly string[],
  handler?: AuthHandler
) {
  const roles = Array.isArray(allowedRoles)
    ? allowedRoles
    : typeof allowedRoles === "string"
      ? [allowedRoles]
      : [];

  const run = (ctx: Parameters<AuthHandler>[0], fn: AuthHandler) => {
    const user = ctx.data?.user;
    if (!user || !user.roles || !roles.some((r: string) => user.roles.includes(r))) {
      return new Response(JSON.stringify({ error: "Forbidden: insufficient role" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    return fn(ctx);
  };

  if (handler) {
    return (context: Parameters<AuthHandler>[0]) => run(context, handler);
  }
  return (fn: AuthHandler) => (context: Parameters<AuthHandler>[0]) => run(context, fn);
}

export function requireProduct(allowedProducts: string | readonly string[], handler: AuthHandler): AuthHandler;
export function requireProduct(allowedProducts: string | readonly string[]): (handler: AuthHandler) => AuthHandler;
export function requireProduct(
  allowedProducts: string | readonly string[],
  handler?: AuthHandler
) {
  const products = Array.isArray(allowedProducts)
    ? allowedProducts
    : typeof allowedProducts === "string"
      ? [allowedProducts]
      : [];

  const run = (ctx: Parameters<AuthHandler>[0], fn: AuthHandler) => {
    const user = ctx.data?.user;
    if (!user || !user.products || !products.some((p: string) => user.products.includes(p))) {
      return new Response(JSON.stringify({ error: "Forbidden: product access denied" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    return fn(ctx);
  };

  if (handler) {
    return (context: Parameters<AuthHandler>[0]) => run(context, handler);
  }
  return (fn: AuthHandler) => (context: Parameters<AuthHandler>[0]) => run(context, fn);
}

export function requireAdmin(handler: AuthHandler) {
  return requireRole([...ADMIN_ROLES], handler);
}

/**
 * Pure permission check against the verified JWT `permissions[]` claim
 * (permission-based access plan). Fails closed: tokens minted before the
 * claim existed carry no permissions and deny. Org scoping is inherent —
 * the claim is resolved for the token's active org by the sso-worker.
 */
export function hasPermission(
  user: unknown,
  permission: string,
): boolean {
  if (!user || typeof user !== "object") return false;
  return can({ user } as PermissionContextLike, permission);
}

export function requirePermission(permission: string, handler: AuthHandler): AuthHandler;
export function requirePermission(permission: string): (handler: AuthHandler) => AuthHandler;
export function requirePermission(permission: string, handler?: AuthHandler) {
  if (typeof permission !== "string" || permission.length === 0 || permission !== permission.trim()) {
    throw new TypeError("Permission must be a normalized non-empty string.");
  }
  const run = (ctx: Parameters<AuthHandler>[0], fn: AuthHandler) => {
    const user = ctx.data?.user;
    if (!hasPermission(user, permission)) {
      return new Response(JSON.stringify({ error: "Forbidden: insufficient permission" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    return fn(ctx);
  };
  if (handler) {
    return (context: Parameters<AuthHandler>[0]) => run(context, handler);
  }
  return (fn: AuthHandler) => (context: Parameters<AuthHandler>[0]) => run(context, fn);
}

export { getServiceClient };
