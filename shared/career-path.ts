import { z } from 'zod';

// Existing Career AI request limits, shared with the chat entrypoint.
export const MAX_CAREER_MESSAGE_CHARACTERS = 10000;
export const MAX_CAREER_REQUEST_BYTES = 1048576;

const content = z.string().min(1).max(MAX_CAREER_MESSAGE_CHARACTERS);
export const careerPathRequestSchema = z.object({
  operation: z.enum(['career-path', 'responsibilities', 'industry-demand']),
  messages: z.tuple([
    z.object({ role: z.literal('system'), content }).strict(),
    z.object({ role: z.literal('user'), content }).strict(),
  ]),
  stream: z.boolean(),
}).strict().refine(value => !value.stream || value.operation === 'career-path', 'Only career paths support streaming');

export type CareerPathRequest = z.infer<typeof careerPathRequestSchema>;
export type CareerPathOperation = CareerPathRequest['operation'];

export const careerPathCompletionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })),
});

export const careerPathChunkSchema = z.object({
  choices: z.array(z.object({
    delta: z.object({ content: z.string().nullable().optional() }),
    finish_reason: z.enum(['stop', 'length', 'tool_calls', 'content_filter', 'function_call']).nullish(),
  })),
});
export type CareerPathChunk = z.infer<typeof careerPathChunkSchema>;
