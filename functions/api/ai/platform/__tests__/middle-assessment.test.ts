import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateMiddleSchoolReports } from '../../../assessment/services/core/report-generator';
import { MIDDLE_SCHOOL_CAPABILITIES, MIDDLE_SCHOOL_STAGE_CONTRACT, MIDDLE_SCHOOL_THINKING_STYLES } from '../../../assessment/prompts/reports/middle-school-contract';
const secret = 'middle-assessment-offline-secret-at-least-32-characters';
const context = { actorId: 'authenticated-owner', scope: 'owned-attempt' };
const growth = { explorer_map: { explored: [], to_explore: [] }, what_i_have: [{ label: 'Measured strength', score: 4 }], what_i_need_next: [] };
function validReport() {
  return {
    character_strengths_descriptions: [{ label: 'Curiosity', description: 'Evidence-based description', tag: 'Explorer' }],
    capability_insights: Object.fromEntries(MIDDLE_SCHOOL_CAPABILITIES.map(key => [key, { insight: 'Measured evidence', next_step: 'Practice' }])),
    assessmentReport: 'Evidence-based growth report',
    mission_recommendations: Array.from({ length: 3 }, (_, i) => ({ priority: i + 1, mission_name: `Mission ${i}`, capability_target: 'Communication', why_recommended: 'Practice', difficulty: 'Beginner', estimated_duration_days: 3 })),
    my_interest_worlds: [{ worldName: 'Science', evidenceSummary: 'Stated interest' }],
    explorer_insights: { exploredWorlds: [], toExploreWorlds: [] },
    thinking_styles: Object.keys(MIDDLE_SCHOOL_THINKING_STYLES).slice(0, 4).map(title => ({ title, description: 'Measured performance', icon: 'BrainCircuit' })),
    stage_guidance: { version: 2, ...Object.fromEntries(Object.entries(MIDDLE_SCHOOL_STAGE_CONTRACT).map(([key, rule]) => [key, { sections: Object.fromEntries(rule.kinds.map(kind => [kind, { desc: 'Evidence-based guidance', highlights: Array(rule.highlights).fill('Practice next step') }])) }])) },
  };
}
function setup(outputs: string[]) {
  let index = 0;
  const intelligentCore = vi.fn(async (_r: any) => Response.json({ data: { executionId: `e${index}`, text: outputs[index++] } }));
  const env = { AI_SERVICE_SECRET: secret, AI_SERVICE: { intelligentCore } } as any;
  const run = () => generateMiddleSchoolReports(growth, 'Asha', 'middle', 'School', env, { overallAccuracy: 70 }, context);
  return { env, intelligentCore, run };
}
beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());
describe('Grades 6–8 report migration', () => {
  it('validates the original report shape through signed Worker execution without a local AI binding', async () => {
    const expected = validReport(); const { run, intelligentCore } = setup([JSON.stringify(expected)]);
    expect(await run()).toEqual(expected);
    const request = intelligentCore.mock.calls[0]![0];
    expect(request).toMatchObject({ actor: { actorId: context.actorId }, action: 'assessment.middle.report', input: { generation: { maxOutputTokens: 8000, temperature: 0.1 } } });
    const claims = JSON.parse(atob(request.executionAssertion.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    expect(claims.entitlements).toEqual(['assessment.middle']);
    expect(intelligentCore).toHaveBeenCalledTimes(1);
  });
  it.each(['not JSON', JSON.stringify({ ...validReport(), thinking_styles: [] })])('sends corrective feedback after invalid output: %s', async invalid => {
    const { run, intelligentCore } = setup([invalid, JSON.stringify(validReport())]);
    expect(await run()).not.toBeNull(); expect(intelligentCore).toHaveBeenCalledTimes(2);
    const [first, second] = intelligentCore.mock.calls.map(([r]) => r);
    expect(second.input.message).toContain(invalid.replace(/"/g, '\\"'));
    expect(second.input.message).toMatch(/previous response|failed validation/);
    expect(first.operationId).not.toBe(second.operationId);
  });
  it('recovers a completed correction after the three-versus-two highlight validation failure', async () => {
    const invalid = validReport();
    invalid.stage_guidance.whatIHaveNeed.sections.parent.highlights.push('Extra point');
    invalid.stage_guidance.whatIHaveNeed.sections.action.highlights.push('Extra point');
    invalid.stage_guidance.missions.sections.teacher.highlights.push('Extra point');
    const corrected = validReport();
    const { env, run, intelligentCore } = setup([JSON.stringify(invalid)]);
    intelligentCore.mockResolvedValueOnce(Response.json({ data: { executionId: 'initial', text: JSON.stringify(invalid) } }));
    intelligentCore.mockResolvedValueOnce(Response.json({ data: { executionId: 'correction', duplicate: true } }));
    env.AI_SERVICE.getExecutionStatus = vi.fn(async () => ({ ok: true, data: {
      executionId: 'correction', state: 'completed', result: JSON.stringify({ executionId: 'correction', text: JSON.stringify(corrected) }),
    } }));
    expect(await run()).toEqual(corrected);
    expect(intelligentCore).toHaveBeenCalledTimes(2);
    expect(env.AI_SERVICE.getExecutionStatus).toHaveBeenCalledTimes(1);
    expect(intelligentCore.mock.calls[1]![0].input.message).toContain('exactly 2');
  });
  it('bounds invalid-result repair to two Worker calls', async () => {
    const { run, intelligentCore } = setup(['{}', '{}']);
    expect(await run()).toBeNull(); expect(intelligentCore).toHaveBeenCalledTimes(2);
  });
  it('keeps inference failures non-fatal without a second dispatch', async () => {
    const { run, intelligentCore } = setup([]); intelligentCore.mockRejectedValue(new Error('Lost acknowledgement'));
    expect(await run()).toBeNull(); expect(intelligentCore).toHaveBeenCalledTimes(1);
  });
  it('keeps optional report failure non-fatal when configuration or actor is missing', async () => {
    expect(await generateMiddleSchoolReports(growth, 'Asha', 'middle', 'School', {} as any)).toBeNull();
    const { env, intelligentCore } = setup([]);
    expect(await generateMiddleSchoolReports(growth, 'Asha', 'middle', 'School', env, {}, { actorId: '', scope: 'attempt' })).toBeNull();
    expect(intelligentCore).not.toHaveBeenCalled();
  });
});
