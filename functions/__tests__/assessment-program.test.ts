// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ sets: {} as Record<string, unknown[]>, rpc: vi.fn(), fetch: vi.fn() }));
vi.mock('../lib/supabase', () => {
  const client = () => ({
    rpc: mocks.rpc,
    from: () => {
      const filters: Record<string, unknown> = {};
      const query: any = {
        select: () => query, is: () => query, order: () => query, limit: () => query,
        eq: (column: string, value: unknown) => { filters[column] = value; return query; },
        maybeSingle: async () => {
          const questions = mocks.sets[`${filters.stream_id}|${filters.question_type}|${filters.program_key}`];
          return { data: questions ? { questions } : null, error: null };
        },
      };
      return query;
    },
  });
  return { createSupabaseAdminClient: client, getServiceClient: client };
});

import { getAttemptProgramKey, toProgramKey } from '../lib/assessment-program';
import { generateKnowledgeQuestions } from '../api/question-generation/handlers/career-knowledge';
import { generateAptitudeQuestions } from '../api/question-generation/handlers/career-aptitude';
import { getSavedQuestionsForLearner } from '../api/assessment/services/core/assessment-repository';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sets = {};
  vi.stubGlobal('fetch', mocks.fetch);
});

const attemptDatabase = (result: { data?: unknown; error?: unknown }) => {
  const eq = vi.fn();
  const query: any = { select: () => query, order: () => query, limit: () => query, maybeSingle: async () => result };
  query.eq = (...args: unknown[]) => { eq(...args); return query; };
  return { db: { from: vi.fn(() => query) }, eq };
};

describe('toProgramKey', () => {
  it.each([
    ['BCA', 'bachelor of computer applications'],
    ['Bachelor of computer applications', 'bachelor of computer applications'],
    ['M.Com', 'master of commerce'],
    ['M. Com', 'master of commerce'],
    ['Master of   Commerce ', 'master of commerce'],
    ['B.Tech (Civil) - 2026', 'btech civil 2026'],
    ['constructor', 'constructor'],
    [null, ''],
    ['---', ''],
  ])('should turn %s into one shared key', (name, key) => expect(toProgramKey(name)).toBe(key));

  it('should keep M.Com and B.Com apart', () => {
    expect(toProgramKey('M.Com')).not.toBe(toProgramKey('B.Com'));
  });

  it('should read ME by degree level', () => {
    expect(toProgramKey('ME', 'undergraduate')).toBe('mechanical engineering');
    expect(toProgramKey('M.E.', 'postgraduate')).toBe('master of engineering');
  });

  it('should keep the longest allowed program name and cut anything longer', () => {
    expect(toProgramKey('a'.repeat(255))).toHaveLength(255);
    expect(toProgramKey('a'.repeat(400))).toHaveLength(255);
  });
});

describe('getAttemptProgramKey', () => {
  it("should read the key from the learner's own attempt", async () => {
    const { db, eq } = attemptDatabase({ data: { learner_context: { programKey: 'master of commerce' } } });
    expect(await getAttemptProgramKey(db, 'learner', 'college', 'attempt')).toBe('master of commerce');
    expect(eq.mock.calls).toEqual([['learner_id', 'learner'], ['stream_id', 'college'], ['id', 'attempt']]);
  });

  it('should use the open attempt when no attempt id is given', async () => {
    const { db, eq } = attemptDatabase({ data: { learner_context: { programKey: 'x' } } });
    expect(await getAttemptProgramKey(db, 'learner', 'college')).toBe('x');
    expect(eq).toHaveBeenCalledWith('status', 'in_progress');
  });

  it('should be empty when the attempt started before keys existed', async () => {
    expect(await getAttemptProgramKey(attemptDatabase({ data: { learner_context: null } }).db, 'learner', 'college')).toBe('');
  });

  it('should not query when the stream is a single program', async () => {
    const { db } = attemptDatabase({});
    expect(await getAttemptProgramKey(db, 'learner', 'mca')).toBe('');
    expect(db.from).not.toHaveBeenCalled();
  });

  it("should fail instead of falling back to another program's questions when the lookup fails", async () => {
    await expect(getAttemptProgramKey(attemptDatabase({ error: { message: 'x' } }).db, 'learner', 'college')).rejects.toThrow();
  });
});

describe('shared question sets', () => {
  const env = { OPENROUTER_API_KEY: '' } as any;
  const knowledge = (key: string) => generateKnowledgeQuestions(env, 'college', key, null, 20, undefined, undefined, 'college', true, key);
  const aptitude = (key: string) => generateAptitudeQuestions(env, 'college', 5, undefined, undefined, 'college', key);

  it('should reuse the set without calling AI when the program already has one', async () => {
    mocks.sets['college|knowledge|master of commerce'] = [{ id: 'mcom' }];
    mocks.sets['college|aptitude|master of commerce'] = [{ id: 'mcom-apt' }];
    expect(await knowledge('master of commerce')).toEqual([{ id: 'mcom' }]);
    expect(await aptitude('master of commerce')).toEqual([{ id: 'mcom-apt' }]);
    expect(await getSavedQuestionsForLearner(env, 'l', 'college', 'knowledge', 'college', 'master of commerce')).toEqual([{ id: 'mcom' }]);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("should go on to generation, not another program's set, when the program is new", async () => {
    mocks.sets['college|knowledge|master of commerce'] = [{ id: 'mcom' }];
    mocks.sets['college|aptitude|master of commerce'] = [{ id: 'mcom-apt' }];
    // No AI key is configured here, so reaching generation shows up as this error.
    await expect(knowledge('bachelor of commerce')).rejects.toThrow(/not configured/);
    await expect(aptitude('bachelor of commerce')).rejects.toThrow(/not configured/);
    expect(await getSavedQuestionsForLearner(env, 'l', 'college', 'knowledge', 'college', 'bachelor of commerce')).toBeNull();
  });
});
