import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownAZ,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  Grid3x3,
  Info,
  List,
  MapPin,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/shared/ui/ButtonNew';
import { Card } from '@/shared/ui/Card';
import { Pagination, PaginationContent, PaginationEllipsis, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious } from '@/shared/ui/Pagination';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/shared/ui/table';
import { parseAsLocalDate } from '../../lib/dateHelpers';
import { LearnerLibraryIssue, useLearnerLibraryData } from '../../model/useLearnerLibraryData';
import BookAdvancedFilters, { type BookAdvancedFilterValues } from '../modals/BookAdvancedFilters';
import { LibrarySkeletonLoader } from '../modals/SkeletonLoaders';

const BOOKS_PER_PAGE = 4;
const MS_PER_DAY = 1000 * 60 * 60 * 24;
type StatusFilter = 'all' | 'issued' | 'overdue' | 'returned';
type SortOption = 'newest' | 'oldest' | 'due_soon' | 'title_az';
type ViewMode = 'grid' | 'list';

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: 'All Status' },
  { value: 'issued', label: 'Issued' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'returned', label: 'Returned' },
];
const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: 'newest', label: 'Newest First' },
  { value: 'oldest', label: 'Oldest First' },
  { value: 'due_soon', label: 'Due Date (Soonest)' },
  { value: 'title_az', label: 'Title (A-Z)' },
];
const TABLE_HEADERS = ['Book', 'ISBN & Shelf', 'Category', 'Issued Date', 'Due Date', 'Return Date', 'Status', 'Fine'];
const EMPTY_ADVANCED: BookAdvancedFilterValues = { categories: [], maxFine: null, issuedWithin: '' };

const getPageNumbers = (current: number, total: number): Array<number | '...'> => {
  if (total <= 5) return Array.from({ length: total }, (_, i) => i + 1);
  if (current <= 3) return [1, 2, 3, '...', total];
  if (current >= total - 2) return [1, '...', total - 2, total - 1, total];
  return [1, '...', current - 1, current, current + 1, '...', total];
};

function formatDisplayDate(value: string | null | undefined): string {
  if (!value) return '-';
  const parsed = parseAsLocalDate(String(value).slice(0, 10));
  return Number.isNaN(parsed.getTime())
    ? String(value)
    : parsed.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' });
}

  function getCountdownBadge(issue: LearnerLibraryIssue): { text: string; className: string } | null {
    if (issue.status === 'returned' || issue.return_date) return null;
    if (issue.is_overdue && issue.days_overdue > 0) {
      return { text: `${issue.days_overdue} ${issue.days_overdue === 1 ? 'day' : 'days'} overdue`, className: 'bg-red-50 text-red-700 border-red-200' };
    }
    if (issue.days_remaining === 0) return { text: 'Due today', className: 'bg-amber-50 text-amber-700 border-amber-200' };
    if (typeof issue.days_remaining === 'number') {
      return { text: `${issue.days_remaining} ${issue.days_remaining === 1 ? 'day' : 'days'} left`, className: 'bg-blue-50 text-blue-700 border-blue-200' };
    }
    return null;
  }

  const IssueStatusBadges: React.FC<{ issue: LearnerLibraryIssue; alignEnd?: boolean }> = ({ issue, alignEnd }) => {
    const status = issue.status === 'returned' || issue.return_date
      ? { label: 'Returned', className: 'bg-green-100 text-green-800' }
      : issue.is_overdue || issue.status === 'overdue'
        ? { label: 'Overdue', className: 'bg-red-100 text-red-800' }
        : { label: 'Issued', className: 'bg-blue-100 text-blue-800' };
    const countdown = getCountdownBadge(issue);

    return (
      <div className={`flex flex-col ${alignEnd ? 'items-end' : 'items-start'} gap-1`}>
        <span className={`inline-flex px-2.5 py-0.5 text-xs font-semibold rounded-full ${status.className}`}>{status.label}</span>
        {countdown && <span className={`inline-flex px-2 py-0.5 text-xs font-medium rounded-full border ${countdown.className}`}>{countdown.text}</span>}
      </div>
    );
  };

  const FineDisplay: React.FC<{ issue: LearnerLibraryIssue }> = ({ issue }) =>
    issue.estimated_fine > 0 ? (
      <span className={issue.fine_paid ? 'text-green-700' : 'text-red-600'}>
        ₹{issue.estimated_fine} ({issue.fine_paid ? 'Paid' : 'Pending'})
      </span>
    ) : (
      <span className="text-gray-900">₹0</span>
    );

  const MyBooksTab: React.FC = () => {
    const { issues, rules, summary, message, loading, error, refetch } = useLearnerLibraryData(true);
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
    const [sortBy, setSortBy] = useState<SortOption>('newest');
    const [viewMode, setViewMode] = useState<ViewMode>('grid');
    const [advancedFilters, setAdvancedFilters] = useState<BookAdvancedFilterValues>(EMPTY_ADVANCED);
    const [currentPage, setCurrentPage] = useState(1);

    const { categories: selectedCategories, maxFine, issuedWithin } = advancedFilters;

    const { highestFine, maxFineLimit } = useMemo(() => {
      const highest = issues.reduce((max, issue) => Math.max(max, issue.estimated_fine || 0), 0);
      return { highestFine: highest, maxFineLimit: Math.max(2000, Math.ceil(highest / 50) * 50) };
    }, [issues]);

    const availableCategories = useMemo(
      () => Array.from(new Set(issues.map((i) => i.book?.category?.trim()).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b)),
      [issues]
    );

    const activeAdvancedCount = selectedCategories.length + (maxFine !== null ? 1 : 0) + (issuedWithin ? 1 : 0);
    const hasAnyFilter = searchQuery.trim() !== '' || statusFilter !== 'all' || sortBy !== 'newest' || activeAdvancedCount > 0;

    const clearAllFilters = () => {
      setSearchQuery('');
      setStatusFilter('all');
      setSortBy('newest');
      setAdvancedFilters(EMPTY_ADVANCED);
    };

    const filteredIssues = useMemo(() => {
      const query = searchQuery.trim().toLowerCase();
      const daysLimit = issuedWithin ? Number(issuedWithin) : null;
      const nowMs = Date.now();

            return issues
              .filter((issue) => {
                const effectiveStatus = issue.is_overdue ? 'overdue' : issue.status;
                if (statusFilter !== 'all' && effectiveStatus !== statusFilter) return false;
                if (selectedCategories.length > 0 && !selectedCategories.includes(issue.book?.category?.trim() || '')) return false;
                if (maxFine !== null && issue.estimated_fine > maxFine) return false;
                if (daysLimit && issue.issue_date) {
                  const issuedMs = parseAsLocalDate(String(issue.issue_date).slice(0, 10)).getTime();
                  if (!Number.isNaN(issuedMs) && (nowMs - issuedMs) / MS_PER_DAY > daysLimit) return false;
                }
      if (!query) return true;
      return [issue.book?.title, issue.book?.author, issue.book?.isbn, issue.book?.category]
        .some((field) => field?.toLowerCase().includes(query));
    })
      .sort((a, b) => {
        if (sortBy === 'oldest') return String(a.issue_date).localeCompare(String(b.issue_date));
        if (sortBy === 'due_soon') return String(a.due_date).localeCompare(String(b.due_date));
        if (sortBy === 'title_az') return (a.book?.title || '').localeCompare(b.book?.title || '');
        return String(b.issue_date).localeCompare(String(a.issue_date));
      });
  }, [issues, searchQuery, statusFilter, selectedCategories, maxFine, issuedWithin, sortBy]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter, selectedCategories, maxFine, issuedWithin, sortBy]);

  const totalPages = Math.max(1, Math.ceil(filteredIssues.length / BOOKS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedIssues = filteredIssues.slice((safePage - 1) * BOOKS_PER_PAGE, safePage * BOOKS_PER_PAGE);

  if (loading && issues.length === 0) return <LibrarySkeletonLoader />;

  if (error) {
    return (
        <Card role="alert" className="border-red-200 p-6 text-center space-y-3 shadow-none">
          <AlertTriangle className="w-8 h-8 text-red-600 mx-auto" />
          <h3 className="text-base font-semibold text-gray-900">Unable to load your library books</h3>
          <p className="text-sm text-red-700">{error}</p>
            <Button type="button" onClick={() => void refetch()} className="bg-blue-600 hover:bg-blue-700 text-white">
              <RefreshCw className="w-4 h-4" />
              Try again
        </Button >
      </Card >
    );
  }

  const kpiCards = [
    {
      label: 'Currently Borrowed',
      icon: <BookOpen className="w-4 h-4 text-blue-600" />,
      value: <>{summary.currently_issued}<span className="text-sm font-normal text-gray-500"> / {rules.max_books_per_learner}</span></>,
      valueClass: 'text-gray-900',
      subtext: `${summary.remaining_quota} ${summary.remaining_quota === 1 ? 'book' : 'books'} remaining in quota`,
    },
    {
      label: 'Overdue',
      icon: <AlertTriangle className={`w-4 h-4 ${summary.overdue_count > 0 ? 'text-red-600' : 'text-gray-400'}`} />,
      value: summary.overdue_count,
      valueClass: summary.overdue_count > 0 ? 'text-red-600' : 'text-gray-900',
      subtext: summary.overdue_count > 0 ? 'Please return as soon as possible' : 'No overdue books',
    },
    {
      label: 'Returned',
      icon: <CheckCircle2 className="w-4 h-4 text-green-600" />,
      value: summary.returned_count,
      valueClass: 'text-gray-900',
      subtext: 'Completed borrows',
    },
    {
      label: 'Pending Fines',
      icon: <Clock className={`w-4 h-4 ${summary.pending_fine_total > 0 ? 'text-amber-600' : 'text-gray-400'}`} />,
      value: `₹${summary.pending_fine_total}`,
      valueClass: summary.pending_fine_total > 0 ? 'text-amber-700' : 'text-gray-900',
      subtext: summary.pending_fine_total > 0 ? 'Unpaid late return fine' : 'No pending dues',
    },
  ];

  const ruleItems = [
    { label: 'Max Books per Learner:', value: `${rules.max_books_per_learner} books` },
    { label: 'Loan Period:', value: `${rules.default_loan_period_days} days` },
    { label: 'Overdue Fine:', value: `₹${rules.fine_per_day}/day` },
  ];

  return (
    <section aria-label="My library books" className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-gray-900">My Books</h2>
        <p className="text-sm text-gray-500 mt-1">View books issued to you, due dates, overdue fines, and library borrowing rules.</p>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {kpiCards.map((item) => (
          <Card key={item.label} className="p-4 border-gray-200 shadow-none">
            <div className="flex items-center justify-between text-xs font-medium text-gray-500">
              <span>{item.label}</span>
              {item.icon}
            </div>
            <p className={`mt-2 text-2xl font-bold ${item.valueClass}`}>{item.value}</p>
            <p className="mt-1 text-xs text-gray-500">{item.subtext}</p>
          </Card>
        ))}
      </div>

        {/* Library Rules */}
        <Card variant="blue" className="p-5 border-blue-200 shadow-none">
          <div className="flex items-center gap-2 mb-3">
            <ShieldCheck className="w-5 h-5 text-blue-700" />
            <h3 className="text-sm font-semibold text-blue-900">Library Rules</h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
            {ruleItems.map((rule) => (
              <div key={rule.label} className="bg-white/70 rounded-lg px-3.5 py-2.5 border border-blue-100">
                <span className="text-blue-800 font-medium">{rule.label}</span>
                <span className="ml-2 font-semibold text-blue-950">{rule.value}</span>
              </div>
            ))}
          </div>
    </Card>

  {
    message && (
      <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
        <Info className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
        <p className="text-sm text-amber-900">{message}</p>
      </div>
    )
  }

  {/* Search, Sort, Advanced Filters & View Toggle */ }
  {
    issues.length > 0 && (
      <div className="space-y-3">
        <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              role="searchbox"
              aria-label="Search my books"
              placeholder="Search books by title, author, ISBN, or category..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full h-11 pl-10 pr-3 bg-white border border-gray-300 rounded-lg text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>

          <div className="flex gap-2 items-center flex-wrap">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              className="h-11 px-3.5 bg-white border border-gray-300 rounded-lg text-sm text-gray-700 shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 min-w-[135px]"
            >
              {STATUS_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>

            <div className="relative min-w-[155px]">
              <ArrowDownAZ className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                aria-label="Sort books"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                className="h-11 pl-9 pr-3 w-full bg-white border border-gray-300 rounded-lg text-sm text-gray-700 shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {SORT_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
              </select>
            </div>

            <BookAdvancedFilters
              availableCategories={availableCategories}
              maxFineLimit={maxFineLimit}
              highestFine={highestFine}
              appliedFilters={advancedFilters}
              onApplyFilters={setAdvancedFilters}
            />

            <div className="flex border border-gray-300 rounded-lg overflow-hidden h-11 bg-white shadow-sm">
              {[
                { mode: 'grid' as ViewMode, label: 'Grid view', Icon: Grid3x3 },
                { mode: 'list' as ViewMode, label: 'Row view', Icon: List },
              ].map(({ mode, label, Icon }, idx) => (
                <button
                  key={mode}
                  type="button"
                  aria-label={label}
                  aria-pressed={viewMode === mode}
                  onClick={() => setViewMode(mode)}
                  className={`px-3.5 flex items-center justify-center transition-colors ${idx > 0 ? 'border-l border-gray-200' : ''} ${viewMode === mode ? 'bg-indigo-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'
                    }`}
                >
                  <Icon className="w-4 h-4" />
                </button>
              ))}
            </div>

            {hasAnyFilter && (
                <Button type="button" variant="secondary" onClick={clearAllFilters} className="h-11 px-3.5 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 shadow-none">
                  Clear Filters
                </Button>
              )}
        </div>
      </div>

    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-gray-600">
      <div>
        <span className="font-medium text-gray-900">{filteredIssues.length}</span>{' '}
        {filteredIssues.length === 1 ? 'book' : 'books'} found
      </div>
      {activeAdvancedCount > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {selectedCategories.map((cat) => (
                  <span key={cat} className="px-2.5 py-1 bg-blue-50 text-blue-700 rounded-full font-medium">Category: {cat}</span>
          ))}
          {maxFine !== null && (
                  <span className="px-2.5 py-1 bg-indigo-50 text-indigo-700 rounded-full font-medium">Fine: ₹0 – ₹{maxFine}</span>
          )}
          {issuedWithin && (
                  <span className="px-2.5 py-1 bg-green-50 text-green-700 rounded-full font-medium">Last {issuedWithin} days</span>
          )}
        </div>
      )}
    </div>
        </div >
      )
  }

  {/* Book List / Empty States */ }
  {
    issues.length === 0 ? (
        <Card className="border-gray-200 p-10 text-center shadow-none">
          <BookOpen className="w-10 h-10 text-gray-400 mx-auto mb-3" />
          <h3 className="text-base font-semibold text-gray-900">No books issued yet</h3>
          <p className="text-sm text-gray-500 mt-1">Books issued to you by your school or college library will appear here with their due dates and details.</p>
        </Card >
      ) : filteredIssues.length === 0 ? (
        <Card role="status" className="border-gray-200 p-8 text-center shadow-none">
          <p className="text-sm font-medium text-gray-700">No issued books match your current search or filter.</p>
          <Button type="button" variant="link" onClick={clearAllFilters} className="mt-2 text-blue-600">Reset filters</Button>
        </Card >
      ) : (
        <>
        {viewMode === 'grid' ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {paginatedIssues.map((issue) => (
                        <article key={issue.id} className="bg-white rounded-xl border border-gray-200 p-5 hover:shadow-sm transition-shadow space-y-4">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <h3 className="text-base font-semibold text-gray-900 break-words">{issue.book?.title || 'Library Book'}</h3>
                              <p className="text-sm text-gray-600 mt-0.5">by {issue.book?.author || 'Unknown Author'}</p>
                            </div>
                            <div className="shrink-0">
                              <IssueStatusBadges issue={issue} alignEnd />
                            </div>
                          </div>

                                <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs text-gray-600 bg-gray-50 rounded-lg p-3 border border-gray-100">
                                  <div><span className="text-gray-500">ISBN:</span> <span className="font-medium text-gray-900">{issue.book?.isbn || '-'}</span></div>
                                  <div><span className="text-gray-500">Category:</span> <span className="font-medium text-gray-900">{issue.book?.category || '-'}</span></div>
                                  <div>
                                    <span className="text-gray-500">Publisher:</span>{' '}
                                    <span className="font-medium text-gray-900">
                                      {issue.book?.publisher || '-'}{issue.book?.publication_year ? ` (${issue.book.publication_year})` : ''}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1">
                                    <MapPin className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                                    <span className="text-gray-500">Shelf:</span> <span className="font-medium text-gray-900">{issue.book?.location_shelf || '-'}</span>
                                  </div>
                                </div>

                            {issue.book?.description && <p className="text-xs text-gray-600 leading-relaxed">{issue.book.description}</p>}

                                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-gray-100 text-xs">
                                    <div>
                                      <div className="text-gray-500 flex items-center gap-1"><Calendar className="w-3.5 h-3.5" />Issued Date</div>
                                      <div className="font-semibold text-gray-900 mt-0.5">{formatDisplayDate(issue.issue_date)}</div>
                                    </div>
                                      <div>
                                        <div className="text-gray-500 flex items-center gap-1"><Clock className="w-3.5 h-3.5" />Due Date</div>
                                        <div className={`font-semibold mt-0.5 ${issue.is_overdue ? 'text-red-600' : 'text-gray-900'}`}>{formatDisplayDate(issue.due_date)}</div>
                                      </div>
                                        <div>
                                          <div className="text-gray-500">Return Date</div>
                                          <div className="font-semibold text-gray-900 mt-0.5">{issue.return_date ? formatDisplayDate(issue.return_date) : 'Not returned'}</div>
                                        </div>
                                          <div>
                                            <div className="text-gray-500">Fine</div>
                                            <div className="font-semibold mt-0.5"><FineDisplay issue={issue} /></div>
                                          </div>
                                        </div>

                                            {(issue.remarks || issue.issued_by) && (
                                              <div className="text-xs text-gray-500 pt-2 border-t border-gray-100 flex flex-wrap gap-x-4 gap-y-1">
                                                {issue.issued_by && <span>Issued by: {issue.issued_by}</span>}
                                                {issue.remarks && <span>Remarks: {issue.remarks}</span>}
                                              </div>
                  )}
                                    </article>
              ))}
                                  </div>
                                  ) : (
                                  <Card className="border-gray-200 overflow-hidden shadow-none">
                                    <Table className="divide-y divide-gray-200">
                                      <TableHeader className="bg-gray-50">
                                        <TableRow className="hover:bg-gray-50">
                                          {TABLE_HEADERS.map((heading) => (
                                            <TableHead key={heading} className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wider">{heading}</TableHead>
                                          ))}
                                        </TableRow>
                                      </TableHeader>
                                      <TableBody className="divide-y divide-gray-200 bg-white">
                                        {paginatedIssues.map((issue) => (
                                          <TableRow key={issue.id} className="hover:bg-gray-50">
                                            <TableCell className="px-4 py-3.5">
                                              <div className="font-semibold text-gray-900">{issue.book?.title || 'Library Book'}</div>
                                              <div className="text-xs text-gray-500">by {issue.book?.author || 'Unknown Author'}</div>
                                            </TableCell>
                                            <TableCell className="px-4 py-3.5 text-xs text-gray-700 whitespace-nowrap">
                                              <div>ISBN: {issue.book?.isbn || '-'}</div>
                                              <div className="text-gray-500">Shelf: {issue.book?.location_shelf || '-'}</div>
                                            </TableCell>
                                            <TableCell className="px-4 py-3.5 text-xs text-gray-700 whitespace-nowrap">{issue.book?.category || '-'}</TableCell>
                                            <TableCell className="px-4 py-3.5 text-xs text-gray-900 whitespace-nowrap">{formatDisplayDate(issue.issue_date)}</TableCell>
                                            <TableCell className={`px-4 py-3.5 text-xs font-medium whitespace-nowrap ${issue.is_overdue ? 'text-red-600' : 'text-gray-900'}`}>
                                              {formatDisplayDate(issue.due_date)}
                                            </TableCell>
                                            <TableCell className="px-4 py-3.5 text-xs text-gray-700 whitespace-nowrap">
                                              {issue.return_date ? formatDisplayDate(issue.return_date) : 'Not returned'}
                                            </TableCell>
                                            <TableCell className="px-4 py-3.5 whitespace-nowrap"><IssueStatusBadges issue={issue} /></TableCell>
                                            <TableCell className="px-4 py-3.5 text-xs font-semibold whitespace-nowrap"><FineDisplay issue={issue} /></TableCell>
                                          </TableRow>
                                        ))}
                                      </TableBody>
                                    </Table>
                                  </Card>
          )}

                                  {totalPages > 1 && (
                                    <div className="pt-4">
                                      <Pagination>
                                        <PaginationContent className="flex flex-wrap items-center justify-center gap-1">
                                          <PaginationItem>
                                            <PaginationPrevious
                                              href="#"
                                              onClick={(e) => { e.preventDefault(); if (safePage > 1) setCurrentPage(safePage - 1); }}
                                              aria-disabled={safePage === 1}
                                              className={safePage === 1 ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                                            />
                                          </PaginationItem>
                                          {getPageNumbers(safePage, totalPages).map((pageNum, index) => (
                                            <PaginationItem key={`${pageNum}-${index}`}>
                                              {pageNum === '...' ? (
                                                <PaginationEllipsis />
                                              ) : (
                                                <PaginationLink
                                                  href="#"
                                                  onClick={(e) => { e.preventDefault(); setCurrentPage(pageNum); }}
                                                  isActive={safePage === pageNum}
                                                  className="cursor-pointer min-w-[40px] text-center"
                                                >
                                                  {pageNum}
                                                </PaginationLink>
                                              )}
                                            </PaginationItem>
                                          ))}
                                          <PaginationItem>
                                            <PaginationNext
                                              href="#"
                                              onClick={(e) => { e.preventDefault(); if (safePage < totalPages) setCurrentPage(safePage + 1); }}
                                              aria-disabled={safePage === totalPages}
                                              className={safePage === totalPages ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
                                            />
                                          </PaginationItem>
                                        </PaginationContent>
                                      </Pagination>
                                    </div>
                                  )}
                                </>
      )}
                              </section>
                              );
};

                              export default MyBooksTab;
