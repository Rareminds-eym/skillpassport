/**
 * Handles POST /api/assessment/regenerate
 *
 * Runs the normal analysis again for an owned, submitted attempt and overwrites its result.
 * The old result is not deleted first: deleting it reopens the attempt (database trigger),
 * which grading then rejects, and it would lose the old report if the new one fails.
 */

import { getServiceClient } from '../../../lib/supabase';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../../lib/types';
import type { PagesEnv } from '../../../lib/types';
import { isValidUUID } from '../../../shared/lib/validation';
import type { AnalyzeRequest } from '../types';
import { analyzeHandler } from './analyze';

export async function regenerateHandler(context: AuthenticatedContext) {
  const user = context.data.user;
  const env = context.env as PagesEnv;
  const supabase = getServiceClient(env);

  try {
    const raw = await context.request.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return Response.json({ error: 'Invalid request body' }, { status: 400 });
    }
    const body = raw as AnalyzeRequest;
    const { attemptId, gradeLevel } = body;

    if (!attemptId || typeof attemptId !== 'string' || !isValidUUID(attemptId)) {
      return Response.json({ error: 'Invalid attemptId format' }, { status: 400 });
    }

    const { data: learnerData, error: learnerError } = await supabase
      .from('learners')
      .select('id')
      .eq('user_id', user.sub)
      .maybeSingle();

    if (learnerError || !learnerData?.id) {
      return Response.json({ error: 'Learner not found' }, { status: 404 });
    }

    const { data: attempt, error: attemptError } = await supabase
      .from('personal_assessment_attempts')
      .select('id, grade_level')
      .eq('id', attemptId)
      .eq('learner_id', learnerData.id)
      .maybeSingle();

    if (attemptError || !attempt?.id) {
      return Response.json({ error: 'Attempt not found' }, { status: 404 });
    }

    const headers = new Headers(context.request.headers);
    headers.delete('content-length');

    const regenerateRequest = new Request(context.request.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        attemptId,
        gradeLevel: gradeLevel || attempt.grade_level,
      }),
    });

    return await analyzeHandler({
      ...context,
      request: regenerateRequest,
    });
  } catch (error) {
    return Response.json(
      {
        error: 'Regeneration failed',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}
