import React from 'react';
import toast from 'react-hot-toast';

interface LibraryTabsProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  borrowHistory: any[];
  overdueBooks: any[];
  loadBorrowHistory: () => Promise<void>;
  loadOverdueBooks: () => Promise<void>;
}

const tabs = [
  { id: "dashboard", label: "Dashboard" },
  { id: "details", label: "Details" },
  { id: "history", label: "History" },
  { id: "overdue", label: "Overdue" },
];

export const LibraryTabs: React.FC<LibraryTabsProps> = ({
  activeTab,
  setActiveTab,
  borrowHistory,
  overdueBooks,
  loadBorrowHistory,
  loadOverdueBooks,
}) => {
  const handleTabClick = (tabId: string) => {
    setActiveTab(tabId);
    if (tabId === "history") {
      if (borrowHistory.length === 0) toast.loading('Loading borrow history...', { id: 'load-history' });
      loadBorrowHistory().finally(() => toast.dismiss('load-history'));
    } else if (tabId === "overdue") {
      if (overdueBooks.length === 0) toast.loading('Loading overdue books...', { id: 'load-overdue' });
      loadOverdueBooks().finally(() => toast.dismiss('load-overdue'));
    }
  };

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-2">
      <div className="flex gap-2 overflow-x-auto">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => handleTabClick(tab.id)}
            className={`px-4 py-2 rounded-lg font-medium text-sm whitespace-nowrap transition ${
              activeTab === tab.id 
                ? "bg-blue-600 text-white" 
                : "bg-gray-100 text-gray-700 hover:bg-gray-200"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
    </div>
  );
};

interface LibraryPaginationProps {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}

export const LibraryPagination: React.FC<LibraryPaginationProps> = ({
  currentPage,
  totalPages,
  onPageChange,
}) => {
  if (totalPages <= 1) return null;

  const windowStart = totalPages <= 10 ? 1 : Math.max(1, Math.min(currentPage - 4, totalPages - 9));
  const pageCount = Math.min(totalPages, 10);
  const pages = Array.from({ length: pageCount }, (_, i) => windowStart + i);

  return (
    <div className="flex flex-wrap justify-center items-center gap-2 mt-6">
      <button
        type="button"
        onClick={() => onPageChange(Math.max(1, currentPage - 1))}
        disabled={currentPage === 1}
        className={`px-4 py-2 rounded-lg font-medium ${
          currentPage === 1 ? 'bg-gray-200 text-gray-400 cursor-not-allowed' : 'bg-blue-600 text-white hover:bg-blue-700'
        }`}
      >
        ← Previous
      </button>
      <div className="flex flex-wrap gap-1">
        {pages.map((pageNum) => (
          <button
            key={pageNum}
            type="button"
            onClick={() => onPageChange(pageNum)}
            className={`px-3 py-2 rounded-lg font-medium ${
              currentPage === pageNum ? 'bg-blue-600 text-white' : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
            }`}
          >
            {pageNum}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
        disabled={currentPage === totalPages}
        className={`px-4 py-2 rounded-lg font-medium ${
          currentPage === totalPages ? 'bg-gray-200 text-gray-400 cursor-not-allowed' : 'bg-blue-600 text-white hover:bg-blue-700'
        }`}
      >
        Next →
      </button>
    </div>
  );
};
