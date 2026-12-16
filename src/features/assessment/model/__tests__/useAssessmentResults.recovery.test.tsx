import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ getResult: vi.fn(), analyze: vi.fn(), navigate: vi.fn() }));
vi.mock('react-router-dom', () => ({ useNavigate: () => f.navigate, useSearchParams: () => [new URLSearchParams('attemptId=attempt')] }));
vi.mock('../../api/assessmentService', () => ({ getResult: f.getResult, regenerateResult: vi.fn() }));
vi.mock('../../api/assessmentApiService', () => ({ analyzeAssessment: f.analyze, retryClusterGeneration: vi.fn() }));
vi.mock('../../api/assessmentResultTransformer', () => ({ transformAssessmentResults: (r: unknown) => ({ raw: r }) }));
import { useAssessmentResults } from '../useAssessmentResults';
const incomplete = { hasResult: false, result: null, analysisRequired: true, attempt: { gradeLevel: 'middle' } };
beforeEach(() => { vi.clearAllMocks(); f.getResult.mockResolvedValue(incomplete); f.analyze.mockResolvedValue({ success: true }); });
describe('middle-school report retry', () => {
  it('does not generate reports merely by opening the result page', async () => {
    const { result } = renderHook(() => useAssessmentResults());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.results).toBeNull(); expect(result.current.error).toContain('answers and scores are saved');
    expect(f.analyze).not.toHaveBeenCalled();
  });
  it('reruns owned analysis on explicit retry and then loads the stored report', async () => {
    const { result } = renderHook(() => useAssessmentResults());
    await waitFor(() => expect(result.current.loading).toBe(false));
    f.getResult.mockResolvedValue({ hasResult: true, analysisRequired: false, result: { id: 'report' }, attempt: { gradeLevel: 'middle' } });
    act(() => result.current.handleRetry());
    await waitFor(() => expect(result.current.results).not.toBeNull());
    expect(f.analyze).toHaveBeenCalledExactlyOnceWith('attempt', 'middle');
    expect(f.getResult).toHaveBeenCalledTimes(2);
  });
  it('keeps a failed retry visible and preserves eligibility for another explicit retry', async () => {
    const { result } = renderHook(() => useAssessmentResults());
    await waitFor(() => expect(result.current.loading).toBe(false));
    f.analyze.mockResolvedValue({ success: false, error: 'Provider unavailable' });
    act(() => result.current.handleRetry());
    await waitFor(() => expect(result.current.error).toBe('Provider unavailable'));
    expect(f.getResult).toHaveBeenCalledTimes(1); expect(result.current.results).toBeNull();
  });
  it('only refetches normal report reads without starting inference', async () => {
    f.getResult.mockResolvedValue({ hasResult: true, result: { id: 'report' }, attempt: { gradeLevel: 'college' } });
    const { result } = renderHook(() => useAssessmentResults());
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.handleRetry());
    await waitFor(() => expect(f.getResult).toHaveBeenCalledTimes(2));
    expect(f.analyze).not.toHaveBeenCalled();
  });
});
