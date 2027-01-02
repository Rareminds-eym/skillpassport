/**
 * Vitest Test Setup
 * 
 * This file is loaded before each test file runs.
 * It sets up the testing environment and global configurations.
 */

import '@testing-library/jest-dom';

// Mock window.matchMedia for GSAP and responsive UI components
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation(query => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(), // deprecated
      removeListener: vi.fn(), // deprecated
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

