import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

// 1. Simulate the exact QA production bundling behavior where react-apexcharts
// is wrapped in an ES module object: { default: [Function: Component], __esModule: true }
const { MockChartComponent } = vi.hoisted(() => {
  const Component: React.FC<any> = ({ 'data-testid': testId = 'apex-chart', type }) => (
    React.createElement('div', { 'data-testid': testId, 'data-chart-type': type }, `Mocked ApexChart (${type})`)
  );
  return { MockChartComponent: Component };
});

vi.mock('react-apexcharts', () => {
  return {
    default: {
      default: MockChartComponent,
      __esModule: true,
    },
  };
});

// Mock dependencies of Attendancetracking to isolate the test
vi.mock('@/features/external-teaching/api/teachingApi', () => ({ teaching: vi.fn().mockResolvedValue([]) }));
vi.mock('@/features/external-teaching/ui/CombinedClassSessionForm', () => ({ default: () => null }));
vi.mock('@/features/external-teaching/model/combinedClass', () => ({ combinedStudentTotal: vi.fn() }));
vi.mock('@/features/admin', () => ({
  AddAttendanceSessionModal: () => null,
  AttendanceBulkImportModal: () => null,
  AttendanceDetailsModal: () => null,
  LearnerHistoryModal: () => null,
}));
vi.mock('@/features/college-admin', () => ({
  curriculumService: {
    getDepartments: vi.fn().mockResolvedValue([]),
    getPrograms: vi.fn().mockResolvedValue([]),
    getCourses: vi.fn().mockResolvedValue([]),
  },
  getFaculty: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/shared/api/apiClient', () => ({
  apiPost: vi.fn().mockResolvedValue({ data: {} }),
}));
vi.mock('@/shared/lib', () => ({
  formatProgramLabel: (val: string) => val,
}));
vi.mock('@/features/analytics', () => ({
  KPICard: ({ title, value }: any) => <div data-testid="kpi-card">{title}: {value}</div>,
}));
vi.mock('@/shared/ui', () => ({
  Pagination: () => null,
  SearchBar: () => null,
}));

import AttendanceTracking from '../Attendancetracking';
import { AdminRouteErrorBoundary } from '@/app/layouts/AdminRouteErrorBoundary';

describe('AttendanceTracking - Chart Production Resilience & Error Handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders AttendanceTracking without Error #130 when react-apexcharts is an object container (QA simulation)', () => {
    // This test ensures that when react-apexcharts provides { default: Component } (production build),
    // AttendanceTracking unwraps it correctly and does NOT throw React error #130 (got: object).
    expect(() => {
      render(<AttendanceTracking />);
    }).not.toThrow();

    // Verify main page elements are rendered
    expect(screen.getByText('Attendance Tracking')).toBeInTheDocument();
    expect(screen.getByText('Weekly Attendance Trend')).toBeInTheDocument();
    expect(screen.getByText('Department-wise Comparison')).toBeInTheDocument();
  });

  it('AdminRouteErrorBoundary catches unexpected errors and shows the fallback UI', () => {
    const CrashingComponent = () => {
      throw new Error('Simulated component crash');
    };

    // Suppress expected console.error during this boundary test
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <AdminRouteErrorBoundary>
        <CrashingComponent />
      </AdminRouteErrorBoundary>
    );

    // Verify the error boundary caught the crash and displayed the clean UI
    expect(screen.getByText('Unable to Load This Section')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Try Again/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Go to Dashboard/i })).toBeInTheDocument();

    consoleSpy.mockRestore();
  });
});
