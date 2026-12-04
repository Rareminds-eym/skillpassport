import { z } from 'zod';

// Exact Pages success envelope shared by the course endpoints.
const courseEnvelopeSchema = z.object({
  success: z.literal(true), data: z.unknown(), error: z.null(),
  meta: z.object({ requestId: z.string(), timestamp: z.string(), durationMs: z.number().optional() }),
});

export function readCoursePayload<T>(response: unknown, schema: z.ZodType<T>): T {
  const envelope = courseEnvelopeSchema.parse(response);
  return schema.parse(envelope.data);
}
