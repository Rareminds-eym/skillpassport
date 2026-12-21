/**
 * Career API - Cloudflare Pages Function
 * Migrated from cloudflare-workers/career-api
 * 
 * Endpoints:
 * - /api/career/chat - Career AI chat with streaming
 * - /api/career/recommend-opportunities - Get job recommendations
 * - /api/career/analyze-assessment - Analyze career assessment
 * - /api/career/generate-embedding - Generate embeddings for opportunities/learners
 * - /api/career/generate-field-keywords - Generate domain keywords for fields
 * - /api/career/parse-resume - Parse resume text
 * - /api/career/get-actions - Get grade-appropriate career actions
 * - /api/career/profile - Get learner profile
 * - /api/career/opportunities - List all opportunities
 * - /api/career/skills-demand - Get in-demand skills
 * - /api/career/readiness-score - Save career readiness score
 * - /api/career/profile-health - Save profile health analysis
 * - /api/career/peer-benchmarks - Get peer benchmark data
 * - /api/career/conversations - List/delete conversations
 * - /api/career/conversation - Get single conversation
 * - /api/career/feedback - Get/upsert AI feedback
 */

import type { PagesFunction, PagesEnv } from '../../lib/types';
import { apiSuccess, apiError } from '../../lib/response';
import { handleCorsPreflightRequest } from '../../lib/cors';
import { withAuth, getContextUser } from '../../lib/auth';
import { getCloudflareConfig } from '../shared/ai-config';
import { privateRecommendations } from '../../lib/job-recommendations';
import { requireSubscriptionAccess, MATCHED_OPPORTUNITY_ACCESS } from '../../shared/lib/subscription-access';
import { handleCareerChat } from './handlers/chat';
import { handleRecommendOpportunities } from './handlers/recommend';
import { handleAnalyzeAssessment } from './handlers/analyze-assessment';
import { handleGenerateEmbedding } from '../embedding/handlers/generateEmbedding';
import { handleGenerateFieldKeywords } from './handlers/field-keywords';
import { handleParseResume } from './handlers/parse-resume';
import { handleGetActions } from './handlers/get-actions';
import { handleGetProfile } from './handlers/profile';
import { handleGetOpportunities } from './handlers/opportunities';
import { handleGetSkillsDemand } from './handlers/skills-demand';
import { handleSaveReadinessScore, handleSaveProfileHealth, handleGetPeerBenchmarks } from './handlers/analytics';
import { handleListConversations, handleGetConversation, handleDeleteConversation } from './handlers/conversations';
import { handleUpsertFeedback, handleGetFeedback } from './handlers/feedback';
import { handleGetCareerCredits } from './handlers/credits';

// Helper to check the Cloudflare AI binding (uses shared utility).
// Reasoning runs in ai-worker via the AI_SERVICE binding; the Cloudflare
// binding serves the job-opportunity context path inside chat.
export const hasCloudflareAi = (env: any): boolean => {
  return getCloudflareConfig(env) !== null;
};

export const onRequest: PagesFunction = async (context) => {
  let { request, env }: { request: Request; env: Record<string, string> } = context as any;

  // Handle CORS preflight
  if (request.method === 'OPTIONS') {
    return handleCorsPreflightRequest(request);
  }

  const pathSegments = context.params.path as unknown as string[] | undefined;
  const path = '/' + (Array.isArray(pathSegments) ? pathSegments.join('/') : '');

  // Validate environment
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    return apiError(500, 'INTERNAL_ERROR', 'Server configuration error', request);
  }

  try {
    // Health check — public
    if (path === '/health') {
      return apiSuccess({
        status: 'ok',
        service: 'career-api',
        version: '2.0-pages-function',
        endpoints: ['/chat', '/recommend-opportunities', '/analyze-assessment', '/generate-embedding', '/generate-field-keywords', '/parse-resume'],
        timestamp: new Date().toISOString()
      });
    }

    // All other endpoints require authentication
    return withAuth(async (authContext: Parameters<PagesFunction>[0]) => {
      env = authContext.env as Record<string, string>;
      request = authContext.request;
      const user = getContextUser(authContext);
      const userId = user.id;

      // Feature Gate: Lock Career AI endpoints
      const AI_PATHS = ['/chat', '/career-ai-chat', '/', '/analyze-assessment', '/generate-field-keywords', '/parse-resume', '/credits'];
      if (AI_PATHS.includes(path)) {
        const careerAccess = await requireSubscriptionAccess({ env: authContext.env as PagesEnv, request, actorId: userId, subject: { kind: 'user', id: userId }, mode: 'read', feature: { key: 'career_ai' } });
        if (careerAccess instanceof Response) {
          if (careerAccess.status === 403) {
            return apiError(403, 'FEATURE_ACCESS_DENIED', 'Career AI requires an active subscription or Career AI add-on.', request);
          }
          return careerAccess;
        }
      }

    // Route requests
    if (path === '/chat' || path === '/career-ai-chat' || path === '/') {
      if (!(env as any).AI_SERVICE) {
        return apiError(500, 'INTERNAL_ERROR', 'AI service not configured', request);
      }
      return await handleCareerChat(request, env as any, userId);
    }

    if (path === '/recommend-opportunities' || path === '/recommend') {
      const access = await requireSubscriptionAccess({ env: authContext.env as PagesEnv, request,
        actorId: userId, subject: { kind: 'user', id: userId }, mode: 'read', feature: MATCHED_OPPORTUNITY_ACCESS });
      if (access instanceof Response) return privateRecommendations(access);
      return privateRecommendations(await handleRecommendOpportunities(request, env as any, userId));
    }

    if (path === '/analyze-assessment') {
      return await handleAnalyzeAssessment(request, env as any, userId);
    }

    if (path === '/generate-embedding') {
      return await handleGenerateEmbedding(request, env as any, userId);
    }

    if (path === '/generate-field-keywords') {
      // RPC cutover: provider credentials live in ai-worker now; no Pages key required.
      return await handleGenerateFieldKeywords(request, env as any, userId);
    }

    if (path === '/parse-resume') {
      return await handleParseResume(request, env as any, userId);
    }

    if (path === '/get-actions' || path === '/actions') {
      return await handleGetActions(env as any, userId, request);
    }

    if (path === '/profile') {
      return await handleGetProfile(env as any, userId, request);
    }

    if (path === '/opportunities') {
      return await handleGetOpportunities(env as any, request);
    }

    if (path === '/skills-demand') {
      return await handleGetSkillsDemand(env as any, request);
    }

    if (path === '/readiness-score') {
      return await handleSaveReadinessScore(env as any, userId, request);
    }

    if (path === '/profile-health') {
      return await handleSaveProfileHealth(env as any, userId, request);
    }

    if (path === '/peer-benchmarks') {
      return await handleGetPeerBenchmarks(env as any, request);
    }

    if (path === '/conversations') {
      if (request.method === 'DELETE') {
        return await handleDeleteConversation(env as any, userId, request);
      }
      return await handleListConversations(env as any, userId, request);
    }

    if (path === '/conversation') {
      return await handleGetConversation(env as any, userId, request);
    }

    if (path === '/feedback') {
      if (request.method === 'GET') {
        return await handleGetFeedback(env as any, userId, request);
      }
      return await handleUpsertFeedback(env as any, userId, request);
    }

    if (path === '/credits') {
      return await handleGetCareerCredits(request, env as any, userId);
    }

    return apiError(404, 'NOT_FOUND', 'Not found', request);
  })(context);
  } catch (error) {
    console.error('[ERROR] career-api:', error);
    return apiError(500, 'INTERNAL_ERROR', (error as Error)?.message || 'Internal server error', request);
  }
};
