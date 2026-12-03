import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import PageLoader from '../PageLoader';
import LegacyPageLoader from '@/features/external-teaching/ui/PageLoader';

describe('PageLoader', () => {
  it('announces the given message politely', () => {
    render(<PageLoader message="Loading bulk teacher import..." />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Loading bulk teacher import...');
    expect(status).toHaveAttribute('aria-live', 'polite');
  });

  it('keeps the old external-teaching import path working', () => {
    expect(LegacyPageLoader).toBe(PageLoader);
  });
});
