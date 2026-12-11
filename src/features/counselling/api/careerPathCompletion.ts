import { APIError } from 'openai/error';
import { Stream } from 'openai/streaming';
import { z } from 'zod';
import { ssoClient } from '@/shared/api/ssoClient';
import { careerPathCompletionSchema, type CareerPathChunk, type CareerPathOperation, type CareerPathRequest } from '../../../../shared/career-path';

type Completion = z.infer<typeof careerPathCompletionSchema>;
const errorSchema = z.object({ error: z.object({ message: z.string(), code: z.string().optional() }) });

export function careerPathCompletion(operation: CareerPathOperation, messages: CareerPathRequest['messages']): Promise<Completion>;
export function careerPathCompletion(operation: 'career-path', messages: CareerPathRequest['messages'], stream: true): Promise<Stream<CareerPathChunk>>;
export async function careerPathCompletion(operation: CareerPathOperation, messages: CareerPathRequest['messages'], stream = false): Promise<Completion | Stream<CareerPathChunk>> {
  const response = await ssoClient.fetch('/api/career/path-completion', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation, messages, stream }),
  });
  if (!response.ok) {
    const source = await response.text();
    let message = 'Career AI request failed';
    try {
      const parsed = errorSchema.safeParse(JSON.parse(source));
      if (parsed.success) message = parsed.data.error.message;
    } catch {
      // Invalid error envelopes remain explicit failures, never successful data.
    }
    throw APIError.generate(response.status, undefined, message, response.headers);
  }
  if (stream) return Stream.fromSSEResponse<CareerPathChunk>(response, new AbortController());
  return careerPathCompletionSchema.parse(await response.json());
}
