/**
 * Career Chat Handler - Streaming AI chat with career guidance
 * 
 * Features:
 * - Safety guardrails (prompt injection, harmful content, PII redaction)
 * - Intent detection with chip-based overrides
 * - Conversation phase management
 * - Memory compression for long conversations
 * - Rich context builders (learner, assessment, progress, courses, opportunities)
 * - Enhanced system prompt with few-shot examples and chain-of-thought
 */

import { apiError } from '../../../lib/response';
import { createSupabaseAdminClient } from '../../../lib/supabase';
import { sanitizeInput, generateConversationTitle } from '../../../lib/validation';
import { checkRateLimit } from '../utils/rate-limit';
import { API_CONFIG, MODEL_PROFILES, getAPIKeys } from '../../shared/ai-config';
import type { ChatRequest, StoredMessage, CareerIntent, Opportunity } from '../types';
import { MAX_CAREER_MESSAGE_CHARACTERS, MAX_CAREER_REQUEST_BYTES } from '../../../../shared/career-path';

// AI modules
import { validateResponse } from '../ai/guardrails';
import { detectIntent } from '../ai/intent-detection';
import { compressContext, buildMemoryContext } from '../ai/memory';
import { getConversationPhase, getPhaseParameters } from '../ai/conversation-phase';
import { buildEnhancedSystemPrompt } from '../ai/prompts/enhanced-system-prompt';

// Context builders
import { buildlearnerContext } from '../context/learner';
import { buildAssessmentContext } from '../context/assessment';
import { buildCareerProgressContext } from '../context/progress';
import { buildCourseContext } from '../context/courses';
import { fetchSmartOpportunities } from '../context/smart-opportunities';


export async function handleCareerChat(request: Request, env: Record<string, string>, userId: string): Promise<Response> {
  if (request.method !== 'POST') {
    return apiError(405, 'ERROR', 'Method not allowed', request);
  }

  const startTime = Date.now();
  const learnerId = userId;
  const supabase = createSupabaseAdminClient(env);
  const supabaseAdmin = supabase;

  // Rate limiting
  if (!await checkRateLimit(learnerId, env)) {
    return apiError(429, 'ERROR', 'Too many requests. Please wait a moment.', request);
  }

  // Parse request
  let body: ChatRequest;
  try {
    body = await request.json() as ChatRequest;
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON', request);
  }

  const { conversationId, message, selectedChips = [] } = body;

  // SECURITY: Validate request size
  const contentLength = request.headers.get('content-length');
  if (contentLength && parseInt(contentLength) > MAX_CAREER_REQUEST_BYTES) {
    return apiError(413, 'ERROR', 'Request too large', request);
  }

  if (!message || typeof message !== 'string') {
    return apiError(400, 'VALIDATION_ERROR', 'Message is required', request);
  }

  // SECURITY: Strict message length validation
  if (message.length > MAX_CAREER_MESSAGE_CHARACTERS) {
    return apiError(400, 'VALIDATION_ERROR', 'Message too long. Maximum 10,000 characters.', request);
  }

  const sanitizedMessage = sanitizeInput(message, MAX_CAREER_MESSAGE_CHARACTERS);
  if (!sanitizedMessage) {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid message', request);
  }

  // Use sanitizedMessage as processedMessage
  const processedMessage = sanitizedMessage;

  // Get OpenRouter API key using shared utility
  const { openRouter: openRouterKey } = getAPIKeys(env);
  if (!openRouterKey) {
    return apiError(500, 'INTERNAL_ERROR', 'AI service not configured', request);
  }

  try {
    // ==================== FETCH CONVERSATION HISTORY ====================
    let existingMessages: StoredMessage[] = [];
    let existingConversation: { messages: unknown; updated_at: string } | null = null;

    if (conversationId) {
      // The admin client bypasses RLS. Scope this read to the authenticated owner.
      const { data: conv, error: fetchError } = await supabase
        .from('career_ai_conversations')
        .select('messages, updated_at')
        .eq('id', conversationId)
        .eq('learner_id', learnerId)
        .single();

      // Security: Explicit validation - if conversationId provided but not found, deny access
      if (fetchError || !conv) {
        return apiError(403, 'FORBIDDEN', 'Conversation not found or access denied', request);
      }

      existingConversation = conv;
      existingMessages = Array.isArray(conv.messages) ? conv.messages : [];
    }

    // ==================== QUOTA PRE-CHECK ====================
    // CRITICAL: p_learner_id from middleware (userId), never from client payload
    const { data: userMsgCount, error: countError } = await supabase
      .rpc('count_career_ai_user_messages', { p_learner_id: learnerId });

    if (countError) return apiError(503, 'QUOTA_UNAVAILABLE', 'Unable to check your message allowance. Please try again.', request);
    if (userMsgCount >= 2) {
      console.log(`[QUOTA] User ${learnerId} has reached message limit (${userMsgCount} user messages)`);
      return apiError(403, 'QUOTA_EXCEEDED', 'You have used your 2 free messages.', request);
    }

    // ==================== DETERMINE PHASE AND INTENT ====================
    const messageCount = existingMessages.length;
    const conversationPhase = getConversationPhase(messageCount);
    const intentResult = detectIntent(processedMessage, selectedChips, existingMessages);
    const phaseParams = getPhaseParameters(conversationPhase, intentResult.intent);

    console.log(`[ANALYSIS] Phase: ${conversationPhase} | Intent: ${intentResult.intent} (${intentResult.confidence})`);

    // ==================== BUILD CONTEXT IN PARALLEL ====================
    const [learnerProfile, assessmentContext, progressContext, courseContext] = await Promise.all([
      buildlearnerContext(supabaseAdmin, learnerId),
      buildAssessmentContext(supabaseAdmin, learnerId),
      buildCareerProgressContext(supabase, learnerId),
      buildCourseContext(supabase, learnerId)
    ]);

    if (!learnerProfile) {
      return apiError(500, 'INTERNAL_ERROR', 'Unable to load learner profile', request);
    }

    console.log(`[CONTEXT] Profile: ${learnerProfile.name}, Skills: ${learnerProfile.technicalSkills.length}`);

    // ==================== FETCH OPPORTUNITIES FOR RELEVANT INTENTS ====================
    let opportunities: Opportunity[] = [];
    const jobRelatedIntents: CareerIntent[] = ['find-jobs', 'skill-gap', 'career-guidance', 'application-status'];
    if (jobRelatedIntents.includes(intentResult.intent)) {
      // Use AI-driven context-aware fetching for job-related queries
      opportunities = await fetchSmartOpportunities(supabase, {
        userMessage: processedMessage,
        conversationHistory: existingMessages,
        learnerProfile,
        intent: intentResult.intent,
        openRouterKey
      });
      console.log(`[CONTEXT] AI-fetched ${opportunities.length} opportunities`);
      if (opportunities.length > 0) {
        console.log(`[CONTEXT] Sample job: ${opportunities[0].title} at ${opportunities[0].company_name}`);
      } else {
        console.log(`[CONTEXT] ⚠️ WARNING: No opportunities returned from fetchSmartOpportunities`);
      }
    }

    // ==================== BUILD ENHANCED SYSTEM PROMPT ====================
    const systemPrompt = buildEnhancedSystemPrompt({
      profile: learnerProfile,
      assessment: assessmentContext,
      progress: progressContext,
      opportunities,
      phase: conversationPhase,
      intentResult,
      courseContext
    });

    // ==================== PREPARE MESSAGES WITH MEMORY COMPRESSION ====================
    const turnId = crypto.randomUUID();
    const userMessage: StoredMessage = {
      id: turnId,
      role: 'user',
      content: processedMessage,
      timestamp: new Date().toISOString()
    };

    let memoryContext = '';
    let recentMessages = existingMessages;

    if (existingMessages.length > 10) {
      const compressed = compressContext(existingMessages, 10);
      recentMessages = compressed.recentMessages;
      memoryContext = buildMemoryContext(compressed);
    } else {
      recentMessages = existingMessages.slice(-10);
    }

    const systemPromptWithMemory = memoryContext 
      ? `${systemPrompt}\n\n${memoryContext}` 
      : systemPrompt;

    const aiMessages = [
      { role: 'system', content: systemPromptWithMemory },
      ...recentMessages.map(m => ({ role: m.role, content: m.content })),
      { role: 'user', content: processedMessage }
    ];

    // ==================== CALL AI WITH MODEL FALLBACK ====================
    const chatProfile = MODEL_PROFILES['chat'];
    const modelsToTry = [chatProfile.primary, ...chatProfile.fallbacks];

    let response: Response | null = null;

    for (let i = 0; i < modelsToTry.length; i++) {
      const model = modelsToTry[i];
      const isRetry = i > 0;

      if (isRetry) {
        console.log(`🔄 [Chat] Fallback ${i}: Trying ${model}...`);
      } else {
        console.log(`[Chat] Trying model: ${model}`);
      }

      const attemptResponse = await fetch(API_CONFIG.OPENROUTER.endpoint, {
        method: 'POST',
        signal: request.signal,
        headers: {
          ...API_CONFIG.OPENROUTER.headers,
          'Authorization': `Bearer ${openRouterKey}`,
        },
        body: JSON.stringify({
          model: model,
          messages: aiMessages,
          stream: true,
          max_tokens: phaseParams.max_tokens,
          temperature: phaseParams.temperature
        })
      });

      if (attemptResponse.ok) {
        response = attemptResponse;
        if (isRetry) {
          console.log(`✅ [Chat] Fallback succeeded with ${model}`);
        } else {
          console.log(`✅ [Chat] Primary model ${model} succeeded`);
        }
        break;
      } else {
        const errorText = await attemptResponse.text();
        console.error(`❌ [Chat] ${model} failed (${attemptResponse.status}):`, errorText.substring(0, 150));
      }
    }

    if (!response) {
      return apiError(503, 'ERROR', 'AI service temporarily unavailable. All models are currently rate-limited. Please try again in a moment.', request);
    }

    // ==================== STREAM RESPONSE ====================
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let assistantMessage = '';
    let finalConversationId = conversationId;

    let outputCancelled = false;
    let providerReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const stream = new ReadableStream({
      async start(controller) {
        try {
          const reader = response.body?.getReader();
          if (!reader) throw new Error('No response body');
          providerReader = reader;

          let buffer = '';
          let providerCompleted = false;
          let terminalMarkerReceived = false;
          const consumeProviderLine = (line: string) => {
            const trimmed = line.trim();
            if (terminalMarkerReceived || outputCancelled || !trimmed.startsWith('data: ')) return;
            const data = trimmed.slice(6).trim();
            if (data === '[DONE]') { providerCompleted = true; terminalMarkerReceived = true; return; }
            const parsed = JSON.parse(data);
            if (parsed.error) throw new Error('AI provider stream failed');
            const choice = parsed.choices?.[0];
            const content = choice?.delta?.content ?? choice?.message?.content ?? choice?.text;
            if (typeof content === 'string') {
              assistantMessage += content;
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ content })}\n\n`));
            }
            if (choice?.finish_reason != null) providerCompleted = true;
          };
          try {
            while (!terminalMarkerReceived && !outputCancelled) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';
              for (const line of lines) consumeProviderLine(line);
            }
            buffer += decoder.decode();
            if (!terminalMarkerReceived && buffer.trim()) consumeProviderLine(buffer);
          } finally {
            await reader.cancel().catch(() => undefined);
            reader.releaseLock();
            providerReader = undefined;
          }
          if (outputCancelled) return;
          if (request.signal.aborted) throw new Error('Request cancelled');
          if (!providerCompleted || !assistantMessage.trim()) throw new Error('AI provider response was interrupted');

          // ==================== VALIDATE RESPONSE ====================
          const responseValidation = validateResponse(assistantMessage);
          if (responseValidation.flags.length > 0) {
            console.log(`[RESPONSE FLAGS] ${responseValidation.flags.join(', ')}`);
          }

          console.log(`[Chat] Stream complete. Message length: ${assistantMessage.length}`);

          // ==================== SAVE CONVERSATION ====================
          // CRITICAL: learnerId from middleware, never from client payload
          const assistantMessageObj: StoredMessage = {
            id: turnId,
            role: 'assistant',
            content: assistantMessage,
            timestamp: new Date().toISOString()
          };

          const newMessages = [userMessage, assistantMessageObj];

          const { data: saveResult, error: saveError } = await supabase
            .rpc('save_career_ai_message', {
              p_learner_id: learnerId,
              p_conversation_id: conversationId || null,
              p_title: existingConversation ? '' : generateConversationTitle(processedMessage).slice(0, 255),
              p_messages: newMessages
            });

          if (outputCancelled) return;
          if (saveError) {
            console.error('[DB ERROR] RPC call failed:', saveError);
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({
              done: true,
              error: 'DB_ERROR'
            })}\n\n`));
            controller.close();
            return;
          }

          if (!saveResult.success) {
            console.warn('[QUOTA] Save rejected:', saveResult.error);
            const errorPayload = saveResult.error === 'QUOTA_EXCEEDED'
              ? { type: 'QUOTA_EXCEEDED', used: 2, limit: 2, remaining: 0 }
              : 'DB_ERROR';
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({
              done: true,
              error: errorPayload
            })}\n\n`));
            controller.close();
            return;
          }

          finalConversationId = saveResult.conversation_id;

          // ==================== SEND COMPLETION EVENT ====================
          const executionTime = Date.now() - startTime;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({
            done: true,
            conversationId: finalConversationId,
            messageId: assistantMessageObj.id,
            intent: intentResult.intent,
            intentConfidence: intentResult.confidence,
            phase: conversationPhase,
            hasAssessment: assessmentContext.hasAssessment,
            executionTime
          })}\n\n`));

          console.log(`[COMPLETE] Intent: ${intentResult.intent}, Time: ${executionTime}ms`);
          controller.close();

        } catch (error) {
          if (outputCancelled) return;
          console.error('[STREAM ERROR]', error);
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: 'Stream processing error' })}\n\n`));
          controller.close();
        }
      },
      async cancel(reason) {
        outputCancelled = true;
        await providerReader?.cancel(reason);
      }
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      }
    });

  } catch (error) {
    console.error('Career chat error:', error);
    return apiError(500, 'INTERNAL_ERROR', 'Internal server error', request);
  }
}
