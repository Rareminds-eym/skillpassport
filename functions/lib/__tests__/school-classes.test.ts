// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { activeSchoolClasses } from '../school-classes';

it('reads only the active classes of the given school', async () => {
  const query = { select: vi.fn(), eq: vi.fn() };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  const from = vi.fn(() => query);

  activeSchoolClasses({ from } as never, 'school-1');

  expect(from).toHaveBeenCalledWith('school_classes');
  expect(query.select).toHaveBeenCalledWith('id, grade, section, academic_year, max_learners, current_learners');
  expect(query.eq.mock.calls).toEqual([['school_id', 'school-1'], ['account_status', 'active']]);
});
