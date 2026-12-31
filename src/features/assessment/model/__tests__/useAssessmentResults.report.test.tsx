import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getResult: vi.fn(), retry: vi.fn() }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn(), useSearchParams: () => [new URLSearchParams('attemptId=attempt')] }));
vi.mock('../../api/assessmentService', () => ({ getResult: mocks.getResult, regenerateResult: vi.fn() }));
vi.mock('../../api/assessmentApiService', () => ({ retryClusterGeneration: mocks.retry }));
vi.mock('../../api/assessmentResultTransformer', () => ({ transformAssessmentResults: (row: object) => ({ ...row }) }));

import { useAssessmentResults } from '../useAssessmentResults';

const payload = (gradeLevel: string, gemini_results: object | null) => ({ hasResult: true, attempt: { gradeLevel }, result: { gemini_results } });
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('missing assessment report', () => {
  it.each(['middle', 'college'])('should offer a retry instead of a blank report for %s', async (grade) => {
    mocks.getResult.mockResolvedValue(payload(grade, {}));
    const hook = renderHook(() => useAssessmentResults());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current).toMatchObject({ results: null, isClusterGenerationFailed: true });
    expect(hook.result.current.error).toContain('answers are saved');
  });

  it('should show the report after a successful retry', async () => {
    mocks.getResult.mockResolvedValueOnce(payload('middle', null)).mockResolvedValue(payload('middle', { assessmentReport: 'Ready' }));
    mocks.retry.mockResolvedValue({ success: true });
    const hook = renderHook(() => useAssessmentResults());
    await waitFor(() => expect(hook.result.current.isClusterGenerationFailed).toBe(true));
    await act(async () => { await hook.result.current.handleClusterRetry(); });
    expect(mocks.retry).toHaveBeenCalledWith('attempt', 'middle');
    expect(hook.result.current).toMatchObject({ error: null, isClusterGenerationFailed: false, results: { gemini_results: { assessmentReport: 'Ready' } } });
  });

  it('should keep the retry available with the real reason when it fails', async () => {
    mocks.getResult.mockResolvedValue(payload('college', {}));
    mocks.retry.mockResolvedValue({ success: false, error: 'Assessment grading unavailable' });
    const hook = renderHook(() => useAssessmentResults());
    await waitFor(() => expect(hook.result.current.isClusterGenerationFailed).toBe(true));
    await act(async () => { await hook.result.current.handleClusterRetry(); });
    expect(hook.result.current).toMatchObject({ error: 'Assessment grading unavailable', isClusterGenerationFailed: true });
  });

  it('should leave other grades unchanged', async () => {
    mocks.getResult.mockResolvedValue(payload('after12', {}));
    const hook = renderHook(() => useAssessmentResults());
    await waitFor(() => expect(hook.result.current.results).not.toBeNull());
    expect(hook.result.current.isClusterGenerationFailed).toBe(false);
  });
});
