/// <reference types="@cloudflare/workers-types" />
import type { VerifiedAuthUser } from '@rareminds-eym/auth-core';
import type { R2Bucket } from '@cloudflare/workers-types';
import type {
  EmailWorkerRpc,
  EmbeddingWorkerRpc,
  PaymentWorkerRpc,
  RealtimeEventsQueue,
  SsoWorkerRpc
} from './rpc-types';

/**
 * Shared TypeScript types for Cloudflare Pages Functions
 */



/**
 * Standard environment variables available to all Pages Functions
 */
export interface RealtimeWorkerRpc {
  issueConnectionTicket?(userId: string): Promise<{ ticket: string; expiresAt: number }>;
  createLiveKitRoom(input: {
    roomName: string;
    maxParticipants?: number;
    emptyTimeoutSeconds?: number;
  }): Promise<{ sid?: string; name?: string }>;
  closeLiveKitRoom(roomName: string): Promise<void>;
  mintLiveKitToken(input: {
    roomName: string;
    identity: string;
    name?: string;
    isHost?: boolean;
    canPublish?: boolean;
    canPublishSources?: Array<'camera' | 'microphone' | 'screen_share'>;
    ttlSeconds?: number;
  }): Promise<{ serverUrl: string; participantToken: string; expiresAt: string }>;
  updateLiveKitParticipantPermissions(input: {
    roomName: string;
    identity: string;
    canPublish: boolean;
    canPublishSources?: Array<'camera' | 'microphone' | 'screen_share'>;
  }): Promise<{ ok: true }>;
  verifyLiveKitWebhook(rawBody: string, authHeader: string | null): Promise<Record<string, any>>;
}

export type PagesEnv = {
  AI_SERVICE?: import('../api/ai/lib/aiBinding').AiServiceBinding;
  AI_EMBEDDING_SERVICE?: import('../api/ai/lib/embeddingBinding').AiEmbeddingEnv['AI_EMBEDDING_SERVICE'];
  AI_SERVICE_SECRET?: string;
  /** Dedicated private context namespace; conversations and AI responses are excluded. */
  AI_CONTEXT_CACHE?: import('../api/ai/lib/context-cache').ContextCacheBinding;
  /** Sales enquiry recipient and published phone (owner configuration; required for sales enquiries). */
  SALES_ENQUIRY_EMAIL?: string;
  SALES_ENQUIRY_PHONE?: string;
  /** Deployment environment name used by platform integrations. */
  ENVIRONMENT?: string;
  ZOHO_CANDIDATE_SOURCE?: {
    getSubjectSyncPolicy?(input: { userId: string }): Promise<unknown>;
    getProjectionSnapshot(reference: unknown): Promise<unknown>;
    confirmProjection(proof: unknown): Promise<unknown>;
  };
  // SSO / Auth configuration
  /** Cloudflare Service Binding to the SSO worker (sso-api) */
  SSO_SERVICE?: SsoWorkerRpc;
  /** LTE base URL used for API requests and cross-app SSO callback redirects. */
  LTE_APP_URL?: string;
  /** Shared server-only signing secret for LTE gateway, catalogue and learning requests. */
  LTE_INTERNAL_SECRET?: string;
  /** Managed catalogue origin supplied by the deployment's Wrangler variables. */
  SP_DASH_CATALOG_URL?: string;
  /** Rareminds platform organization; only its super_admins may use the sp-dash subscription admin API. */
  PLATFORM_ORG_ID?: string;
  /**
   * Cookie domain for refresh-token scoping across subdomains.
   * Production: ".rareminds.in"  →  __Secure-refresh_token; Domain=.rareminds.in
   * Local dev:  not set          →  plain refresh_token (no Secure, no Domain)
   */
  COOKIE_DOMAIN?: string;

  // Google OAuth (server-side authorization code flow)
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Optional dedicated HMAC key for OAuth state cookies; falls back to GOOGLE_CLIENT_SECRET. */
  OAUTH_STATE_SECRET?: string;
  /** Kill switch: only "true" enables the Google OAuth start endpoint. */
  GOOGLE_OAUTH_ENABLED?: string;

  // Supabase configuration
  SUPABASE_URL?: string;
  /** Secret API key (`sb_secret_...`); runs as `service_role`, bypasses RLS. Server-only. */
  SUPABASE_SECRET_KEY?: string;

  // Payment Worker configuration
  INTERNAL_WEBHOOK_SECRET?: string;
  /** Cloudflare Service Binding to the Payment worker */
  PAYMENT_WORKER?: PaymentWorkerRpc;

  // ZOHO-WEBHOOK-01: Zoho Recruit candidate-application webhook
  /** Shared secret sent as a body parameter (`secret`) by the Zoho Recruit Workflow Rule webhook action. */
  ZOHO_WEBHOOK_SECRET?: string;
  /** sp-dashboard's private Recruit read; its Zoho token never leaves that Worker. */
  ZOHO_CANDIDATE_LOOKUP?: {
    lookupCandidate(candidateId: string): Promise<
      | {
          ok: true;
          candidate: {
            id: string;
            name: string;
            email: string;
            status: string;
            expectedSalary: string;
            experienceYears: string;
            currentJobTitle: string;
          };
          /** `status` is this job's pipeline status; empty when Recruit has none. */
          jobs: { id: string; status: string }[];
        }
      | { ok: false; reason: string; retryAfterSeconds: number }
    >;
  };

  // Realtime Worker configuration
  /** Cloudflare Durable Object binding to RealtimeHub (hosted in realtime-worker) */
  REALTIME_HUB?: DurableObjectNamespace;
  /** Cloudflare Service Binding to realtime-worker */
  REALTIME_WORKER?: RealtimeWorkerRpc;
  /** Cloudflare Queue producer for realtime events */
  REALTIME_EVENTS_QUEUE?: RealtimeEventsQueue;

  // Embedding Worker configuration
  /** Cloudflare Service Binding to the Embedding worker */
  EMBEDDING_SERVICE?: EmbeddingWorkerRpc;
  /** Facilitator-only binding to ai-api#EmbeddingService. */
  FACILITATOR_EMBEDDING_SERVICE?: import('../api/ai-tutor/utils/course-index').CourseEmbeddingService;
  /** Explicit rollout kill switch. "false" disables both matching aliases. */
  JOB_MATCHING_ENABLED?: string;
  /** Verified worker model and catalog/entity vector-space attestation. */
  MATCHING_EMBEDDING_MODEL?: string;
  MATCHING_CATALOG_MODEL?: string;
  /** Enable personalization only after ALL retained entity/job writers are fenced or disabled. */
  MATCHING_VECTOR_PIPELINE_VERIFIED?: string;

  // Email Worker configuration
  /** Cloudflare Service Binding to the Email worker */
  EMAIL_SERVICE?: EmailWorkerRpc;
  ADMIN_EMAIL?: string;
  /** Trusted public frontend URL for email links. */
  APP_URL?: string;

  // Career AI credit wallet (30-credit plan): product_id is SSO-canonical
  // (RPC/sync payloads), never local configuration. Scope career_ai pins rows.

  // AI API keys

  OPENROUTER_API_KEY?: string;
  /** Additional approved resource download hosts, comma-separated (no URLs). */
  AI_RESOURCE_ALLOWED_HOSTS?: string;


  // R2 Storage configuration
  CLOUDFLARE_R2_PUBLIC_URL?: string;
  R2_BUCKET?: R2Bucket;

  // LiveKit Cloud (SkillEcosystem Connect)
  LIVEKIT_URL?: string;
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;

  // KV Cache namespace removed - dependency eliminated
};

/**
 * Backward compatibility alias
 */
export type Env = PagesEnv;

/**
 * Standard API response format
 */
export interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

/**
 * Paginated response format
 */
export interface PaginatedResponse<T> extends ApiResponse<T[]> {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/**
 * Error response format
 */
export interface ErrorResponse {
  error: string;
  code?: string;
  details?: any;
}

/**
 * User authentication context
 */
export interface AuthContext {
  userId: string;
  email: string;
  role?: string;
}

/**
 * Request context passed to handlers
 */
export interface RequestContext {
  request: Request;
  env: PagesEnv;
  params?: Record<string, string>;
}

/**
 * Cloudflare Pages Function handler type
 */
export type PagesFunction<Env = PagesEnv> = (context: {
  request: Request;
  env: Env;
  params: Record<string, string>;
  waitUntil: (promise: Promise<any>) => void;
  next: () => Promise<Response>;
  data: Record<string, any>;
}) => Response | Promise<Response>;


/** The Pages request envelope plus the user installed by withAuth. */
export type AuthenticatedPagesContext<Env = PagesEnv> =
  Omit<Parameters<PagesFunction<Env>>[0], 'data'> & {
    data: Record<string, unknown> & { user: VerifiedAuthUser };
  };
