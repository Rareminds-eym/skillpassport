import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { fireEvent, render as baseRender, screen, cleanup, waitFor, within } from '@testing-library/react';
function render(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return baseRender(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
}
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  chatConfig: vi.fn(), setFacilitatorMode: vi.fn(), sendMessage: vi.fn(), stopGeneration: vi.fn(), refreshSuggestions: vi.fn(), refreshConversations: vi.fn(),
  persona: undefined as string|undefined, worksheet: false, streaming: false, educator: true, empty: false, content: '## Learning objectives\nPractise time management.', user: { id: 'educator' },
}));
vi.mock('@/shared/model', () => ({ useUser: () => mocks.user, useUserRole: () => ({ isEducator: mocks.educator }) }));
vi.mock('../../api/worksheetService', () => ({ worksheetAction: vi.fn().mockResolvedValue({ organization: { name: 'Mapped College' }, gradeLevel: 'College/University', learnerCount: 8 }) }));
vi.mock('../../api/materialService', () => ({ materialAction: async (action:string) => action==='capabilities'?{enabled:true}:action==='choice'?{state:'unanswered'}:[] }));
vi.mock('@/features/ai-tutor/model', () => ({ useLearnerType: () => ({ isTeacher: false, loading: false }) }));
vi.mock('@/features/ai-tutor/model/useTutorChat', () => ({ useTutorChat: (options:unknown) => (mocks.chatConfig(options), {
  facilitatorMode: 'auto', setFacilitatorMode: mocks.setFacilitatorMode, activeFacilitator: 'organizer',
  messages: mocks.empty ? [] : [{ id: '1', role: 'assistant', facilitator: mocks.persona, content: mocks.content, worksheetAvailable: mocks.worksheet, timestamp: new Date() }],
  conversationId: 'saved-conversation', conversations: [], suggestedQuestions: [], isStreaming: mocks.streaming, isLoading: false,
  isReasoning: false, error: null, sendMessage: mocks.sendMessage, stopGeneration: mocks.stopGeneration,
  refreshSuggestions: mocks.refreshSuggestions, refreshConversations: mocks.refreshConversations,
  startNewConversation: vi.fn(),
}) }));
vi.mock('@/shared/ui', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/shared/config', () => ({ getLogger: () => ({ error: vi.fn(), warn: vi.fn() }) }));
vi.mock('@/shared/api/ssoClient', () => ({ ssoClient: { fetch: vi.fn() } }));
vi.mock('../WorksheetConfigPanel', () => ({ default: ({ onGenerate, config, onChange }: { onGenerate: () => void; config: { difficultyLevels?: string[]; gradeLevel?:string }; onChange:(value:unknown)=>void }) => <div>Worksheet controls<span>Levels: {config.difficultyLevels?.join(', ')}</span><label>Grade / Level<select value={config.gradeLevel} onChange={e=>onChange({...config,gradeLevel:e.target.value})}><option value="College/University">College / University</option><option value="Grade 9">Grade 9</option></select></label><button onClick={onGenerate}>Generate worksheet</button></div> }));
vi.mock('../LessonPlanConfigPanel', () => ({ default: () => <div>Lesson plan controls</div> }));
vi.mock('../WorksheetExportButton', () => ({ default: () => <button>Export material</button> }));
import AITutorPanel from '../AITutorPanel';
import FloatingEducatorAIButton from '@/shared/ui/FloatingEducatorAIButton';

beforeEach(() => {
  mocks.worksheet = false;
  mocks.persona = undefined;
  mocks.streaming = false;
  mocks.empty = false;
  mocks.educator = true;
  mocks.content = '## Learning objectives\nPractise time management.';
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);
function showPanel() {
  return render(<MemoryRouter><AITutorPanel courseId="course" courseName="Time Management"
    lessonContext={{ lessonId: 'lesson', lessonTitle: 'Planning your day' }} defaultExpanded /><FloatingEducatorAIButton /></MemoryRouter>);
}
describe('AI facilitator workspace', () => {
  it('renders questions and private answers as separate numbered lists', () => {
    mocks.content = '<!-- STUDENT_WORKSHEET -->\n1. First question? A) Plan\n   B) Delay\n2. Second question?\n<!-- PRIVATE_SOLUTIONS -->\n1. A\n2. B\n<!-- END_WORKSHEET -->';
    showPanel();
    expect(screen.getByRole('heading', { name: 'Answer key and grading' })).toBeInTheDocument();
    const lists = screen.getAllByRole('list');
    expect(lists).toHaveLength(2);
    expect(within(lists[0]).getAllByRole('listitem')).toHaveLength(2);
    expect(within(lists[0]).getAllByRole('listitem')[0].querySelector('br')).not.toBeNull();
    expect(within(lists[1]).getAllByRole('listitem')).toHaveLength(2);
    expect(within(lists[1]).getAllByRole('listitem')[0]).toHaveTextContent('A');
  });
  it('uses normal Markdown whitespace and scopes compact paragraphs to worksheets', () => {
    mocks.content = '<!-- STUDENT_WORKSHEET -->\n1. What comes first? A) Plan\n\n   B) Delay\n\n2. Another question?\n<!-- PRIVATE_SOLUTIONS -->\n1. A\n2. B\n<!-- END_WORKSHEET -->';
    showPanel();
    const first = screen.getAllByRole('listitem')[0];
    expect(first).not.toHaveClass('whitespace-pre-line');
    const paragraphs = first.querySelectorAll('p');
    expect(paragraphs.length).toBeGreaterThan(0);
    expect(paragraphs[0]).not.toHaveClass('whitespace-pre-line');
    expect(first.closest('.tutor-math')?.parentElement).toHaveClass('[&_li>p]:!my-0');
  });
  it('shows all six facilitators vertically on hover and opens a chosen role page', () => {
    showPanel();
    const trigger = screen.getByRole('button', { name: 'Explore six facilitators' });
    expect(screen.queryByRole('group', { name: 'Choose a facilitator' })).not.toBeInTheDocument();
    fireEvent.mouseEnter(trigger.parentElement!);
    const choices = screen.getByRole('group', { name: 'Choose a facilitator' });
    expect(within(choices).getAllByRole('button')).toHaveLength(6);
    fireEvent.click(within(choices).getByRole('button', { name: 'Problem Solver' }));
    expect(screen.getByRole('heading', { name: 'Problem Solver' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Choose a facilitator' })).not.toBeInTheDocument();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });
  it('opens the hover choices with keyboard focus and dismisses with Escape or pointer exit', () => {
    showPanel();
    const trigger = screen.getByRole('button', { name: 'Explore six facilitators' });
    fireEvent.focus(trigger);
    expect(screen.getByRole('group', { name: 'Choose a facilitator' })).toBeInTheDocument();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Choose a facilitator' })).not.toBeInTheDocument();
    fireEvent.mouseEnter(trigger.parentElement!);
    fireEvent.mouseLeave(trigger.parentElement!);
    expect(screen.queryByRole('group', { name: 'Choose a facilitator' })).not.toBeInTheDocument();
  });

  it('omits the facilitator dropdown while keeping the chat tools', () => {
    showPanel();
    expect(screen.queryByRole('combobox', { name: 'Active facilitator' })).not.toBeInTheDocument();
    expect(screen.queryByText('Automatic')).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Facilitator tools' })).toBeInTheDocument();
  });

  it.each([true, false])('grows the composer to three rows and collapses after sending (educator=%s)', educator => {
    mocks.educator = educator;
    showPanel();
    const input = screen.getByRole('textbox', { name: 'Message the AI facilitator' }) as HTMLTextAreaElement;
    Object.defineProperty(input, 'scrollHeight', { configurable: true, get: () => input.value ? input.value.split('\n').length * 20 : 20 });
    fireEvent.change(input, { target: { value: 'First\nSecond' } });
    expect(input.style.height).toBe('40px');
    fireEvent.change(input, { target: { value: 'First\nSecond\nThird' } });
    expect(input.style.height).toBe('60px');
    expect(input.style.overflowY).toBe('hidden');
    fireEvent.change(input, { target: { value: 'First\nSecond\nThird\nFourth' } });
    expect(input.style.height).toBe('60px');
    expect(input.style.overflowY).toBe('auto');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(mocks.sendMessage).toHaveBeenCalledWith('First\nSecond\nThird\nFourth');
    expect(input.style.height).toBe('20px');
    expect(input.style.overflowY).toBe('hidden');
  });
  it('shows the animated shared orb in learner welcome and keeps six roles accessible', () => {
    mocks.educator = false;
    mocks.empty = true;
    const { container } = showPanel();
    expect(container.querySelector('.facilitator-orb')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Plan', exact: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Explore six facilitators' }));
    expect(screen.getByRole('region', { name: 'Six AI facilitators' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Organizer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Worksheet', exact: true })).not.toBeInTheDocument();
  });
  it('renders escaped worksheet comments as clean content rather than implementation markers', () => {
    mocks.content = '```markdown\n&lt;!-- STUDENT_WORKSHEET --&gt;\n## Clean worksheet\nQuestions\n<!-- PRIVATE_SOLUTIONS -->\nAnswer guidance\n<!-- END_WORKSHEET -->\n```';
    showPanel();
    expect(screen.getByRole('heading', { name: 'Clean worksheet' })).toBeInTheDocument();
    expect(screen.queryByText(/STUDENT_WORKSHEET|PRIVATE_SOLUTIONS|END_WORKSHEET/)).not.toBeInTheDocument();
    expect(screen.getByText('Answer guidance')).toBeInTheDocument();
  });
  it('copies teaching content without worksheet protocol comments', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mocks.content = '`<!-- STUDENT_WORKSHEET -->`\nQuestions\n<!-- PRIVATE_SOLUTIONS -->\nAnswers\n<!-- END_WORKSHEET -->';
    showPanel();
    fireEvent.click(screen.getByTitle('Copy content'));
    expect(writeText).toHaveBeenCalledWith('\nQuestions\n\nAnswers\n');
  });
  it('opens course-specific assignments from the learner tutor header', async () => {
    mocks.educator = false;
    showPanel();
    expect(screen.queryByText('Your assignments')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View course assignments' }));
    expect(screen.getByRole('region', { name: 'Course assignments' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('Your assignments')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Back to AI tutor'));
    expect(screen.queryByRole('region', { name: 'Course assignments' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View course assignments' })).toBeInTheDocument();
  });
  it('does not show the learner assignment icon to educators', () => {
    showPanel();
    expect(screen.queryByLabelText('View course assignments')).not.toBeInTheDocument();
  });
  it('hides the floating teaching assistant until the facilitator closes', () => {
    showPanel();
    expect(screen.queryByRole('button', { name: 'Open Teaching AI Assistant' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close facilitator' }));
    expect(screen.getByRole('button', { name: 'Open Teaching AI Assistant' })).toBeInTheDocument();
  });
  it('shows lesson context, readable material, export and an accessible composer', () => {
    showPanel();
    expect(screen.getByRole('region', { name: 'AI facilitator' })).toBeInTheDocument();
    expect(screen.getByText('Planning your day')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Learning objectives' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export material' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message the AI facilitator' })).toBeEnabled();
  });
  it('switches generation settings', () => {
    showPanel();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Lesson Plan' }));
    expect(screen.getByRole('region', { name: 'Plan a lesson' })).toBeInTheDocument();
    expect(screen.getByText('Lesson plan controls')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('opens worksheet settings only when its tool is selected', async () => {
    showPanel();
    expect(screen.queryByText('Worksheet controls')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Worksheet' }));
    expect(screen.getByRole('region', { name: 'Create a worksheet' })).toBeInTheDocument();
    expect(screen.getByText('Worksheet controls')).toBeInTheDocument();
    await screen.findByText(/Mapped College/);
  });
  it('keeps only worksheet and lesson-plan tools with expandable labels', () => {
    showPanel();
    expect(screen.queryByRole('button', { name: 'Refine' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Worksheet' })).toHaveTextContent('Worksheet');
    expect(screen.getByRole('button', { name: 'Lesson Plan' })).toHaveTextContent('Lesson Plan');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });
  it('closes settings and generates into the conversation', async () => {
    showPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Worksheet' }));
    await screen.findByText(/Mapped College/);
    fireEvent.change(screen.getByRole('combobox',{name:'Grade / Level'}),{target:{value:'Grade 9'}});
    expect(mocks.chatConfig).toHaveBeenLastCalledWith(expect.objectContaining({worksheetConfig:expect.objectContaining({gradeLevel:'Grade 9'})}));
    fireEvent.click(screen.getByRole('button', { name: 'Generate worksheet' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledWith(expect.stringContaining('worksheet'), { generate: true }));
    expect(screen.getByRole('region', { name: 'AI facilitator' })).toBeInTheDocument();
  });
  it('sends refinement requests through the existing chat action', () => {
    showPanel();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message the AI facilitator' }), { target: { value: 'Add examples' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(mocks.sendMessage).toHaveBeenCalledWith('Add examples');
  });
  it('shows export and assignment invitation only for generated questions', async () => {
    mocks.worksheet = true;
    showPanel();
    expect(screen.getByRole('button', { name: 'Export material' })).toBeInTheDocument();
    expect(await screen.findByRole('button',{name:'Assign to learners'})).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:'Yes, assign'})).not.toBeInTheDocument();
  });
  it('announces generation and disables sending while streaming', () => {
    mocks.streaming = true;
    showPanel();
    expect(screen.getByRole('status', { name: 'AI response status' })).toHaveTextContent('Writing your response');
    expect(screen.getByRole('textbox', { name: 'Message the AI facilitator' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Stop generation' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Stop generation' }));
    expect(mocks.stopGeneration).toHaveBeenCalledOnce();
  });
  it('hides response actions while streaming and shows them after completion', () => {
    mocks.worksheet = true;
    mocks.streaming = true;
    const view = showPanel();
    expect(screen.queryByRole('button', { name: 'Export material' })).not.toBeInTheDocument();
    expect(screen.queryByTitle('Copy content')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Helpful')).not.toBeInTheDocument();
    mocks.streaming = false;
    view.rerender(<MemoryRouter><AITutorPanel courseId="course" defaultExpanded /></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'Export material' })).toBeInTheDocument();
  });

  it('does not scroll again when the current streamed response grows', () => {
    mocks.streaming = true;
    const view = showPanel();
    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    mocks.content += ' More streamed text';
    view.rerender(<MemoryRouter><AITutorPanel courseId="course" defaultExpanded /></MemoryRouter>);
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it('keeps the welcome screen as default and opens roles only through the facilitator icon', () => {
    mocks.empty = true;
    showPanel();
    expect(screen.getByText('What would you like to do?')).toBeInTheDocument();
    for (const name of ['Plan', 'Create', 'Guide', 'Solve']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Six AI facilitators' })).not.toBeInTheDocument();
    const explore = screen.getByRole('button', { name: 'Explore six facilitators' });
    expect(explore).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(explore);
    expect(screen.getByRole('region', { name: 'Six AI facilitators' })).toBeInTheDocument();
    expect(explore).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Back to conversation' }));
    expect(screen.getByText('What would you like to do?')).toBeInTheDocument();
    expect(explore).toHaveAttribute('aria-expanded', 'false');
  });
  it.each(['Plan', 'Create'])('opens settings from welcome action %s without generating automatically', async label => {
    mocks.empty = true;
    showPanel();
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(screen.getByRole('region', { name: label === 'Plan' ? 'Plan a lesson' : 'Create a worksheet' })).toBeInTheDocument();
    await screen.findByText(/Mapped College/);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    expect(screen.getByText('What would you like to do?')).toBeInTheDocument();
  });
  it('opens Organizer lesson planning without sending a chat request', async () => {
    showPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Explore six facilitators' }));
    fireEvent.click(screen.getByRole('button', { name: /Organizer/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Plan this lesson' }));
    expect(screen.getByRole('region', { name: 'Plan a lesson' })).toBeInTheDocument();
    await screen.findByText(/Mapped College/);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });
  it('uses ADAPT to recommend adjustments without opening a worksheet generator', () => {
    showPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Explore six facilitators' }));
    fireEvent.click(screen.getByRole('button', { name: /Individualized Support/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Recommend learning adjustments' }));
    expect((screen.getByRole('textbox',{name:'Message the AI facilitator'}) as HTMLTextAreaElement).value).toContain('Recommend instructional support adjustments');
    expect(screen.queryByText('Worksheet controls')).not.toBeInTheDocument();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });
  it('opens the existing CREATE worksheet card carrying ADAPT recommendations', async () => {
    mocks.persona='individualized-support';mocks.content='Use shorter steps and a word bank.';
    showPanel();
    fireEvent.click(screen.getByRole('button',{name:'Create worksheet from adjustments'}));
    expect(mocks.setFacilitatorMode).toHaveBeenCalledWith('resource-provider');
    expect(screen.getByText('Worksheet controls')).toBeInTheDocument();
    await screen.findByText(/Mapped College/);
    fireEvent.click(screen.getByRole('button',{name:'Generate worksheet'}));
    await waitFor(()=>expect(mocks.sendMessage).toHaveBeenCalledWith(expect.stringContaining('Use shorter steps and a word bank.'),{generate:true}));
  });
  it('lets the educator clear the adjustment brief before generating', async () => {
    mocks.persona='individualized-support';mocks.content='Use a word bank.';
    showPanel();
    fireEvent.click(screen.getByRole('button',{name:'Create worksheet from adjustments'}));
    expect(screen.getByText('Using learning adjustment recommendations.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Clear adjustment brief'}));
    expect(screen.queryByText('Using learning adjustment recommendations.')).not.toBeInTheDocument();
    await screen.findByText(/Mapped College/);
    fireEvent.click(screen.getByRole('button',{name:'Generate worksheet'}));
    await waitFor(()=>expect(mocks.sendMessage).toHaveBeenCalled());
    expect(mocks.sendMessage.mock.calls.at(-1)?.[0]).not.toContain('Use a word bank.');
  });
  it('prepares a guidance question for review instead of generating material', () => {
    showPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Explore six facilitators' }));
    fireEvent.click(screen.getByRole('button', { name: /Mentor and Guide/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Review a learner response' }));
    expect(screen.getByRole('region',{name:'Guide a learner response'})).toBeInTheDocument();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Close learner selection'}));
    expect(screen.getByRole('heading', { name: 'Learning objectives' })).toBeInTheDocument();
  });

  it.each(['Guide', 'Solve'])('prepares a chat question from the welcome %s action without sending automatically', name => {
    mocks.empty = true;
    showPanel();
    fireEvent.click(screen.getByRole('button', { name }));
    const input = screen.getByRole('textbox', { name: 'Message the AI facilitator' }) as HTMLTextAreaElement;
    if(name==='Guide')expect(screen.getByRole('region',{name:'Guide a learner response'})).toBeInTheDocument();else {expect(input.value).toContain('diagnose a specific misconception');expect(input).toHaveFocus();}
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Six AI facilitators' })).not.toBeInTheDocument();
  });

});

it('offers learner personas in the shared hub without educator generation controls', () => {
  mocks.educator = false; mocks.empty = true;
  showPanel();
  fireEvent.click(screen.getByRole('button', { name: 'Explore six facilitators' }));
  expect(screen.getByRole('button', { name: 'Organizer' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Organizer' }));
  expect(screen.getByText('Your learning team')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Plan my study' }));
  expect(mocks.setFacilitatorMode).toHaveBeenCalledWith('organizer');
  expect(screen.queryByRole('button', { name: 'Worksheet', exact: true })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Lesson Plan', exact: true })).not.toBeInTheDocument();
  expect(screen.queryByText('Lesson plan controls')).not.toBeInTheDocument();
});

it.each(['Plan', 'Create', 'Guide', 'Solve'])('keeps learner orb %s actions in learner chat', label => {
  mocks.educator = false; mocks.empty = true;
  showPanel();
  fireEvent.click(screen.getByRole('button', { name: label, exact: true }));
  expect(mocks.setFacilitatorMode).toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Message the AI facilitator' })).not.toHaveValue('');
  expect(screen.queryByText('Worksheet controls')).not.toBeInTheDocument();
  expect(screen.queryByText('Lesson plan controls')).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Guide a learner response' })).not.toBeInTheDocument();
  expect(mocks.sendMessage).not.toHaveBeenCalled();
});

it.each([true,false])('opens the voice panel and returns to the same text chat (educator=%s)', async educator=>{
  mocks.educator=educator;showPanel();
  fireEvent.click(screen.getByRole('button',{name:'Start voice conversation'}));
  expect(screen.getByRole('region',{name:'Voice conversation'})).toBeInTheDocument();
  expect(screen.getByRole('button',{name:'Start conversation'})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Text chat'}));
  expect(screen.getByRole('textbox',{name:'Message the AI facilitator'})).toBeInTheDocument();
  expect(mocks.sendMessage).not.toHaveBeenCalled();
});

it('keeps the mounted voice session when minimizing and restoring',()=>{
  showPanel();fireEvent.click(screen.getByRole('button',{name:'Start voice conversation'}));
  fireEvent.click(screen.getByRole('button',{name:'Minimize voice conversation'}));
  expect(screen.getByRole('button',{name:'Restore voice conversation'})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Restore voice conversation'}));
  expect(screen.getByRole('button',{name:'Start conversation'})).toBeInTheDocument();
});
