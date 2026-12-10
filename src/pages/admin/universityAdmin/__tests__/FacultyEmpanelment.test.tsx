// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import FacultyEmpanelment from '../FacultyEmpanelment';

describe('FacultyEmpanelment render', () => {
  it('renders FacultyEmpanelment', () => {
    const { container } = render(<FacultyEmpanelment />);
    expect(container.innerHTML).toContain('Faculty Empanelment');
  });
});
