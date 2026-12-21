import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WorksheetConfigPanel from '../WorksheetConfigPanel';
import { DEFAULT_WORKSHEET_CONFIG, type WorksheetTemplateType } from '../../types/worksheet';

afterEach(cleanup);
function Settings() {
  const [config, setConfig] = useState(DEFAULT_WORKSHEET_CONFIG);
  return <WorksheetConfigPanel config={config} onChange={setConfig} onGenerate={vi.fn()} isGenerating={false} />;
}
describe('worksheet difficulty selection', () => {
  it('selects multiple levels and applies the question count to each', () => {
    render(<Settings />);
    fireEvent.change(screen.getByRole('slider'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Beginner' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Advanced' }));
    expect(screen.getByRole('checkbox', { name: 'Intermediate' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Beginner' })).toBeChecked();
    expect(screen.getByText('15 questions × 3 levels = 45 total questions')).toBeInTheDocument();
  });
  it('requires at least one selected level', () => {
    render(<Settings />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Intermediate' }));
    expect(screen.getByRole('button', { name: 'Generate Worksheet' })).toBeDisabled();
    expect(screen.getByText('Select at least one difficulty level.')).toBeInTheDocument();
  });
  it('lets the educator change the grade through a dropdown', () => {
    render(<Settings />);
    const grade=screen.getByRole('combobox',{name:'Grade / Level'});
    fireEvent.change(grade,{target:{value:'Grade 9'}});
    expect(grade).toHaveValue('Grade 9');
    expect(screen.getByRole('button',{name:'Generate Worksheet'})).toBeEnabled();
    fireEvent.change(grade,{target:{value:''}});
    expect(screen.getByRole('button',{name:'Generate Worksheet'})).toBeDisabled();
  });

});

it('renders availability loading without crashing and disables generation', () => {
  render(<WorksheetConfigPanel config={{...DEFAULT_WORKSHEET_CONFIG,gradeLevel:'Grade 9'}} onChange={vi.fn()} onGenerate={vi.fn()} isGenerating={false} isUsageLoading/>);
  expect(screen.getByRole('status',{name:'Checking availability'})).toBeInTheDocument();
  expect(screen.getByRole('status',{name:'Checking availability'}).closest('button')).toBeDisabled();
});

describe('worksheet output options', () => {
  it.each([
    ['comprehensive', true, true],
    ['short_answer', true, false],
    ['problem_solving', true, false],
    ['multiple_choice', false, false],
    ['fill_in_blank', false, false],
    ['true_false', false, false],
  ] as const)('shows supported controls for %s', (templateType, rubric, extension) => {
    render(<WorksheetConfigPanel config={{ ...DEFAULT_WORKSHEET_CONFIG, templateType }} onChange={vi.fn()} onGenerate={vi.fn()} isGenerating={false} />);
    expect(screen.getByRole('button', { name: 'Answer Key' })).toBeInTheDocument();
    expect(!!screen.queryByRole('button', { name: 'Grading Rubric' })).toBe(rubric);
    expect(!!screen.queryByRole('button', { name: 'Extension Task' })).toBe(extension);
  });

  it.each(['multiple_choice', 'fill_in_blank', 'true_false'] as WorksheetTemplateType[])('clears hidden selections when switching to %s', templateType => {
    render(<Settings />);
    fireEvent.click(screen.getByRole('button', { name: 'Grading Rubric' }));
    fireEvent.click(screen.getByRole('button', { name: 'Extension Task' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Question Type' }), { target: { value: templateType } });
    expect(screen.queryByRole('button', { name: 'Grading Rubric' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Extension Task' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Question Type' }), { target: { value: 'comprehensive' } });
    expect(screen.getByRole('button', { name: 'Grading Rubric' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Extension Task' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Answer Key' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('preserves a supported rubric selection and clears the unsupported extension', () => {
    const onChange = vi.fn();
    render(<WorksheetConfigPanel config={{ ...DEFAULT_WORKSHEET_CONFIG, includeRubric: true, includeExtension: true }} onChange={onChange} onGenerate={vi.fn()} isGenerating={false} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Question Type' }), { target: { value: 'short_answer' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ templateType: 'short_answer', includeRubric: true, includeExtension: false }));
  });
});
