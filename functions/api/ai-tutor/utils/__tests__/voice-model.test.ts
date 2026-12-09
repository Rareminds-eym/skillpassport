import { expect, it } from 'vitest';
import { speechParts } from '../voice-model';
it('splits long replies without losing later content',()=>{
  const text='Important topic. '.repeat(600)+'Final source example.';const parts=speechParts(text);
  expect(parts.length).toBeGreaterThan(1);expect(parts.every(part=>part.length<=4000)).toBe(true);expect(parts.join(' ')).toBe(text);
});
it('prepares Markdown and formulas for speech without changing stored text',()=>{
  expect(speechParts(String.raw`## Power
\(P_e = \frac{P_h}{\eta_{pump} \times \eta_{motor}}\)`)[0]).toContain('divided by');
  expect(speechParts('<!-- private -->**Answer** [source](https://example.test)')[0]).toBe('Answer source');
});
