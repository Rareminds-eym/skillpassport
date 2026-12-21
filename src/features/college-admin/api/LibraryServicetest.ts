import { apiPost } from '@/shared/api/apiClient';
import { useAuthStore } from '@/shared/model/authStore';

export interface LibraryBook {
  id: string;
  book_id: string;
  title: string;
  author: string;
  isbn?: string;
  isbn13?: string;
  total_copies: number;
  available_copies: number;
  status?: 'available' | 'all_issued' | 'maintenance';
  category: string;
  publisher?: string;
  publication_year?: number;
  description?: string;
  location: string;
  rack_number?: string;
  floor?: string;
  section?: string;
  college_id?: string;
  created_at: string;
  updated_at: string;
}

export interface LibraryBookIssue {
  id: string;
  book_id: string;
  learner_id: string;
  learner_name: string;
  roll_number: string;
  class: string;
  academic_year: string;
  issue_date: string;
  due_date: string;
  return_date?: string;
  status: 'issued' | 'returned' | 'overdue';
  fine_amount: number;
  fine_paid: boolean;
  remarks?: string;
  issued_by?: string;
  returned_by?: string;
  created_at: string;
  updated_at: string;
  book?: LibraryBook;
}

export interface LibrarySetting {
  id: string;
  setting_key: string;
  setting_value: string;
  description?: string;
}

export interface LibraryCategory {
  id: string;
  name: string;
  description?: string;
  color_code: string;
}

export interface LibraryStats {
  college_id: string;
  total_books: number;
  total_copies: number;
  available_copies: number;
  currently_issued: number;
  overdue_count: number;
  total_pending_fines: number;
}

export interface OverdueBook extends LibraryBookIssue {
  title: string;
  author: string;
  isbn: string;
  current_fine: number;
  days_overdue: number;
}

class LibraryService {
  private async getCurrentCollegeId(): Promise<string> {
    const user = useAuthStore.getState().user;
    if (!user) throw new Error('User not authenticated');

    const collegeId =
      user.user_metadata?.college_id ||
      (user as { collegeId?: string }).collegeId;
    if (collegeId) return collegeId;

    const data = await this.post<{ college_id?: string }>('get-college-id', { userId: user.id }, false);
    if (!data?.college_id) throw new Error('No college found for user');
    return data.college_id;
  }

  private async post<T = unknown>(
    action: string,
    payload: Record<string, unknown> = {},
    includeCollegeId = true,
  ): Promise<T> {
    const college_id = includeCollegeId ? await this.getCurrentCollegeId() : undefined;
    const response = await apiPost<{ data: T }>('/college-admin/library', {
      action,
      ...(college_id ? { college_id } : {}),
      ...payload,
    });
    return response?.data;
  }

  async getBooks(filters?: {
    search?: string;
    category?: string;
    status?: string;
    page?: number;
    limit?: number;
  }) {
    const data = await this.post<{ books?: LibraryBook[]; count?: number }>('get-books-college', filters);
    return { books: data?.books || [], count: data?.count || 0 };
  }

  async getBookById(id: string) {
    return (await this.post<{ book: LibraryBook }>('get-book-by-id-college', { id })).book;
  }

  async addBook(book: Omit<LibraryBook, 'id' | 'created_at' | 'updated_at'>) {
    const college_id = await this.getCurrentCollegeId();
    return (
      await this.post<{ book: LibraryBook }>(
        'add-book-college',
        { data: { ...book, college_id, status: book.status || 'available' } },
        false,
      )
    ).book;
  }

  async updateBook(id: string, updates: Partial<LibraryBook>) {
    return (await this.post<{ book: LibraryBook }>('update-book-college', { id, ...updates })).book;
  }

  async deleteBook(id: string) {
    await this.post('delete-book-college', { id });
  }

  async issueBook(issue: {
    book_id: string;
    learner_id: string;
    learner_name: string;
    roll_number: string;
    class: string;
    academic_year: string;
    issued_by?: string;
  }) {
    return (await this.post<{ issue: LibraryBookIssue }>('issue-book-v2', issue)).issue;
  }

  async returnBook(issueId: string, returnData: {
    return_date?: string;
    returned_by?: string;
    remarks?: string;
  }) {
    return (await this.post<{ issue: LibraryBookIssue }>('return-book-v2', { issueId, ...returnData })).issue;
  }

  async getBookIssues(filters?: {
    learner_id?: string;
    book_id?: string;
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const data = await this.post<{ issues?: LibraryBookIssue[]; count?: number }>('get-book-issues', filters);
    return { issues: data?.issues || [], count: data?.count || 0 };
  }

  async searchIssuedBook(bookId?: string, learnerId?: string) {
    const data = await this.post<{ issue?: LibraryBookIssue | null }>('search-issued-book', {
      book_id: bookId,
      learner_id: learnerId,
    });
    return data?.issue || null;
  }

  async getOverdueBooks() {
    return (await this.post<{ overdue?: OverdueBook[] }>('get-overdue-books-college'))?.overdue || [];
  }

  async getLibraryStats() {
    return this.post<LibraryStats>('get-library-stats-college');
  }

  async getSettings() {
    return (await this.post<{ settings?: LibrarySetting[] }>('get-settings'))?.settings || [];
  }

  async updateSetting(key: string, value: string) {
    return (await this.post<{ setting: LibrarySetting }>('update-setting', { key, value })).setting;
  }

  async getCategories() {
    return (await this.post<{ categories?: LibraryCategory[] }>('get-categories-list'))?.categories || [];
  }

  async addCategory(category: Omit<LibraryCategory, 'id' | 'college_id' | 'created_at' | 'updated_at'>) {
    return (await this.post<{ category: LibraryCategory }>('add-category', category)).category;
  }

  async updateCategory(id: string, updates: Partial<LibraryCategory>) {
    return (await this.post<{ category: LibraryCategory }>('update-category', { id, ...updates })).category;
  }

  async deleteCategory(id: string) {
    await this.post('delete-category', { id });
  }

  async calculateFine(issueDate: string, returnDate?: string) {
    return (
      await this.post<{ fine?: number }>('calculate-fine', {
        issue_date: issueDate,
        return_date: returnDate,
      })
    )?.fine || 0;
  }

  async getlearnerIssuedBooksCount(learnerId: string) {
    return (
      await this.post<{ count?: number }>('get-learner-issued-count', { learner_id: learnerId })
    )?.count || 0;
  }

  async getlearnerBorrowHistory(learnerId: string) {
    return (
      await this.post<{ issues?: LibraryBookIssue[] }>('get-learner-borrow-history', {
        learner_id: learnerId,
      })
    )?.issues || [];
  }

  async searchlearners(searchTerm: string) {
    return (
      await this.post<{ learners?: unknown[] }>('search-learners', { search_term: searchTerm })
    )?.learners || [];
  }

  async getlearnerById(learnerId: string) {
    return (
      await this.post<{ learner?: unknown }>('get-learner-by-id', { learner_id: learnerId })
    )?.learner;
  }
}

export const libraryService = new LibraryService();
