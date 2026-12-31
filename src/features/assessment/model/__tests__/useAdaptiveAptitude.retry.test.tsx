import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ initializeTest: vi.fn(), resumeTest: vi.fn(), getNextQuestion: vi.fn(), completeTest: vi.fn(), submitAnswer: vi.fn() }));
vi.mock('../../api/adaptiveAptitudeApiService', () => ({ default: api, linkSessionToAttempt: vi.fn() }));

import { useAdaptiveAptitude } from '../../lib/useAdaptiveAptitude';
import { useAssessmentStore as store } from '../assessmentStore';

const session = { id: 'session', currentPhase: 'diagnostic_screener', currentDifficulty: 3, questionsAnswered: 4, correctAnswers: 2 };
const render = () => renderHook(() => useAdaptiveAptitude({ learnerId: 'learner', gradeLevel: 'middle_school' }));

beforeEach(() => {
  vi.clearAllMocks();
  store.getState().reset();
  store.getState().initializeAssessment([{ id: 's0', name: 's0', questions: [] }, { id: 's1', name: 's1', questions: [] }] as any, 'attempt', 'middle', null);
  store.getState().setCurrentQuestion(1, 0);
  store.setState({ adaptiveSessionId: 'session', adaptiveCurrentQuestion: { id: 'q4' } as any });
  store.getState().setError('Answer could not be confirmed');
});
afterEach(cleanup);

describe('useAdaptiveAptitude retry', () => {
  it('should continue at the question the server expects, in the same section', async () => {
    api.resumeTest.mockResolvedValue({ session, currentQuestion: { id: 'q5' }, isTestComplete: false });
    const hook = render();
    await act(async () => { await hook.result.current.retry(); });
    expect(store.getState()).toMatchObject({
      currentSectionIndex: 1, adaptiveSessionId: 'session', adaptiveCurrentQuestion: { id: 'q5' }, error: null, status: 'inProgress', loading: false,
    });
    expect(api.initializeTest).not.toHaveBeenCalled();
  });

  it('should ask for the next question when the session is between phases', async () => {
    api.resumeTest.mockResolvedValue({ session, currentQuestion: null, isTestComplete: false });
    api.getNextQuestion.mockResolvedValue({ question: { id: 'q6' }, isTestComplete: false });
    const hook = render();
    await act(async () => { await hook.result.current.retry(); });
    expect(store.getState().adaptiveCurrentQuestion).toMatchObject({ id: 'q6' });
  });

  it('should finish the test when the last answer was already saved', async () => {
    api.resumeTest.mockResolvedValue({ session, currentQuestion: null, isTestComplete: true });
    api.completeTest.mockResolvedValue({ aptitudeLevel: 3 });
    const hook = render();
    await act(async () => { await hook.result.current.retry(); });
    expect(store.getState().adaptiveTestComplete).toBe(true);
  });

  it('should start the test when the first start failed', async () => {
    store.setState({ adaptiveSessionId: null, adaptiveCurrentQuestion: null });
    api.initializeTest.mockResolvedValue({ session, firstQuestion: { id: 'q1' } });
    const hook = render();
    await act(async () => { await hook.result.current.retry(); });
    expect(store.getState()).toMatchObject({ adaptiveSessionId: 'session', adaptiveCurrentQuestion: { id: 'q1' }, error: null });
    expect(store.getState().status).not.toBe('error');
  });

  it('should show the reason when the retry fails too', async () => {
    api.resumeTest.mockRejectedValue(new Error('Still offline'));
    const hook = render();
    await act(async () => { await hook.result.current.retry(); });
    expect(store.getState()).toMatchObject({ error: 'Still offline', loading: false, adaptiveSessionId: 'session' });
  });
});
