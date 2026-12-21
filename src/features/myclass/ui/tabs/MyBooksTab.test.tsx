// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import MyBooksTab from './MyBooksTab';

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
}));

vi.mock('@/shared/api/apiClient', () => ({
  apiGet: mocks.apiGet,
}));

const sampleResponse = {
  data: {
    issues: [
      {
        id: 'issue-1',
        book_id: 'book-1',
        issue_date: '2026-12-01',
        due_date: '2026-12-15',
        return_date: null,
        status: 'issued' as const,
        is_overdue: false,
        days_remaining: 13,
        days_overdue: 0,
        fine_amount: 0,
        estimated_fine: 0,
        fine_paid: false,
        remarks: 'Handle with care',
        issued_by: 'Admin',
        returned_by: null,
        book: {
          id: 'book-1',
          title: 'DBMS Essentials',
          author: 'Babu',
          isbn: '4322',
          category: 'Computer Science',
          publisher: 'Shiva Press',
          publication_year: 2026,
          description: 'Database concepts',
          location_shelf: 'B3',
        },
      },
      {
        id: 'issue-2',
        book_id: 'book-2',
        issue_date: '2026-11-01',
        due_date: '2026-11-15',
        return_date: null,
        status: 'overdue' as const,
        is_overdue: true,
        days_remaining: null,
        days_overdue: 3,
        fine_amount: 0,
        estimated_fine: 30,
        fine_paid: false,
        remarks: null,
        issued_by: 'Admin',
        returned_by: null,
        book: {
          id: 'book-2',
          title: 'Clean Code',
          author: 'Robert Martin',
          isbn: '978013',
          category: 'Software',
          publisher: 'Prentice Hall',
          publication_year: 2020,
          description: null,
          location_shelf: 'A2',
        },
      },
    ],
    rules: {
      max_books_per_learner: 3,
      default_loan_period_days: 14,
      fine_per_day: 10,
    },
    summary: {
      currently_issued: 2,
      overdue_count: 1,
      returned_count: 0,
      pending_fine_total: 30,
      remaining_quota: 1,
    },
    message: null,
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.apiGet.mockResolvedValue(sampleResponse);
});

afterEach(cleanup);

describe('MyBooksTab', () => {
  it('renders book details, dates, overdue fine, and library rules', async () => {
    render(<MyBooksTab />);
    expect(await screen.findByText('DBMS Essentials')).toBeInTheDocument();
    expect(mocks.apiGet).toHaveBeenCalledWith('/school-library/learner');
    expect(screen.getByText('by Babu')).toBeInTheDocument();
    expect(screen.getByText('4322')).toBeInTheDocument();
    expect(screen.getByText('B3')).toBeInTheDocument();
    expect(screen.getByText('13 days left')).toBeInTheDocument();
    expect(screen.getByText('3 days overdue')).toBeInTheDocument();
    expect(screen.getByText('₹30 (Pending)')).toBeInTheDocument();

    expect(screen.getByText('Library Rules')).toBeInTheDocument();
    expect(screen.getByText('3 books')).toBeInTheDocument();
    expect(screen.getByText('14 days')).toBeInTheDocument();
    expect(screen.getByText('₹10/day')).toBeInTheDocument();
  });

  it('filters by search query, status dropdown, advanced filters, and switches box/row views', async () => {
    render(<MyBooksTab />);
    await screen.findByText('DBMS Essentials');

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by status' }), {
      target: { value: 'overdue' },
    });
    expect(screen.queryByText('DBMS Essentials')).toBeNull();
    expect(screen.getByText('Clean Code')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by status' }), {
      target: { value: 'all' },
    });

    // Advanced Filters Drawer: Fine Range (fixed ₹0 min, adjustable max) & Apply Filters
    fireEvent.click(screen.getByRole('button', { name: /Advanced Filters/i }));
    const drawer = screen.getByRole('dialog', { name: 'Advanced Book Filters' });
    expect(drawer).toBeInTheDocument();
    expect(screen.getByText('Fine Range')).toBeInTheDocument();
    expect(screen.getByText('₹2000')).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: 'Minimum fine amount' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Maximum fine amount'), { target: { value: '2500' } });
    expect(screen.getByText('₹2500')).toBeInTheDocument();
    expect(
      screen.getByText('Your current maximum fine is ₹30.')
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Maximum fine amount'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply Filters' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('DBMS Essentials')).toBeInTheDocument();
    expect(screen.queryByText('Clean Code')).toBeNull();
    expect(screen.getByText('Fine: ₹0 – ₹10')).toBeInTheDocument();

    // Switch to Row (list) view and back to Grid (box) view
    fireEvent.click(screen.getByRole('button', { name: 'Row view' }));
    expect(screen.getByRole('table')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Grid view' }));
    expect(screen.queryByRole('table')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search my books' }), {
      target: { value: 'NonExistentBook' },
    });
    expect(screen.getByRole('status')).toHaveTextContent('No issued books match');
  });

  it('renders empty state while keeping library rules visible', async () => {
    mocks.apiGet.mockResolvedValue({
      data: {
        issues: [],
        rules: sampleResponse.data.rules,
        summary: {
          currently_issued: 0,
          overdue_count: 0,
          returned_count: 0,
          pending_fine_total: 0,
          remaining_quota: 3,
        },
        message: null,
      },
    });
    render(<MyBooksTab />);
    expect(await screen.findByText('No books issued yet')).toBeInTheDocument();
    expect(screen.getByText('Library Rules')).toBeInTheDocument();
  });

  it('shows error state and retries when Try again is clicked', async () => {
    mocks.apiGet.mockRejectedValueOnce(new Error('Network error'));
    render(<MyBooksTab />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Network error');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('DBMS Essentials')).toBeInTheDocument();
  });

  it('paginates with 4 books per page and moves the 5th book to page 2', async () => {
    const fiveIssues = [1, 2, 3, 4, 5].map((n) => ({
      ...sampleResponse.data.issues[0],
      id: `issue-${n}`,
      book_id: `book-${n}`,
      book: {
        ...sampleResponse.data.issues[0].book,
        id: `book-${n}`,
        title: `Book Title ${n}`,
        isbn: `ISBN-${n}`,
      },
    }));

    mocks.apiGet.mockResolvedValue({
      data: {
        ...sampleResponse.data,
        issues: fiveIssues,
      },
    });

    render(<MyBooksTab />);
    expect(await screen.findByText('Book Title 1')).toBeInTheDocument();
    expect(screen.getByText('Book Title 4')).toBeInTheDocument();
    expect(screen.queryByText('Book Title 5')).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Go to next page' }));
    expect(screen.getByText('Book Title 5')).toBeInTheDocument();
    expect(screen.queryByText('Book Title 1')).toBeNull();
  });
});
