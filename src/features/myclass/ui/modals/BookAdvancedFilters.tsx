import React, { useEffect, useState } from 'react';
import { AlertTriangle, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/shared/ui/ButtonNew';

export interface BookAdvancedFilterValues {
  categories: string[];
  maxFine: number | null;
  issuedWithin: string;
}

interface BookAdvancedFiltersProps {
  availableCategories: string[];
  maxFineLimit: number;
  highestFine: number;
  appliedFilters: BookAdvancedFilterValues;
  onApplyFilters: (filters: BookAdvancedFilterValues) => void;
}

const ISSUED_WITHIN_OPTIONS = [
  { label: 'Last 7 days', value: '7' },
  { label: 'Last 30 days', value: '30' },
  { label: 'Last 3 months', value: '90' },
  { label: 'Any time', value: '' },
];

const EMPTY_FILTERS: BookAdvancedFilterValues = { categories: [], maxFine: null, issuedWithin: '' };

const FineRangeSlider: React.FC<{
  max: number;
  highestFine: number;
  value: number;
  onChange: (nextMax: number) => void;
}> = ({ max, highestFine, value, onChange }) => {
  const percent = Math.min(100, (value / Math.max(1, max)) * 100);
  const clamp = (raw: number, cap?: number) => Math.max(0, cap !== undefined ? Math.min(raw, cap) : Math.floor(raw));

  return (
    <div className="pt-11 pb-1">
      <div className="relative h-6 flex items-center select-none">
        <div className="absolute -top-11 -translate-x-1/2 pointer-events-none transition-all duration-75" style={{ left: `${percent}%` }}>
          <div className="relative bg-indigo-600 text-white text-xs font-semibold px-3 py-1.5 rounded-full shadow-md whitespace-nowrap">
            ₹{value}
            <span className="absolute left-1/2 -bottom-1 -translate-x-1/2 w-2.5 h-2.5 bg-indigo-600 rotate-45 rounded-[1px]" />
          </div>
        </div>
        <div className="w-full h-2 bg-indigo-100 rounded-full relative">
          <div className="absolute left-0 h-2 bg-indigo-600 rounded-full" style={{ width: `${percent}%` }} />
        </div>
        <div
          className="absolute -translate-x-1/2 w-5 h-5 rounded-full bg-indigo-600 border-[3px] border-white shadow ring-4 ring-indigo-200 pointer-events-none"
          style={{ left: `${percent}%` }}
        />
        <input
          type="range"
          aria-label="Maximum fine"
          min={0}
          max={max}
          step={10}
          value={Math.min(value, max)}
          onChange={(e) => onChange(clamp(Number(e.target.value), max))}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
        />
      </div>

      <div className="mt-4 flex items-center gap-3">
        <div aria-label="Minimum fine amount" className="flex-1 flex items-center px-4 py-2 border border-gray-300 rounded-full bg-gray-50 text-sm text-gray-600 select-none">
          <span className="mr-1">₹</span>0
        </div>
        <span className="text-gray-400 font-medium">–</span>
        <div className="flex-1 flex items-center px-4 py-2 border border-gray-300 rounded-full bg-white focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100">
          <span className="text-sm text-gray-500 mr-1">₹</span>
          <input
            type="number"
            aria-label="Maximum fine amount"
            min={0}
            value={value}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              onChange(clamp(Number.isNaN(parsed) ? max : parsed));
            }}
            className="w-full text-sm text-gray-700 bg-transparent focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
        </div>
      </div>

      {value > max && (
        <div role="status" className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>Your current maximum fine is ₹{highestFine}.</span>
        </div>
      )}
    </div>
  );
};

const BookAdvancedFilters: React.FC<BookAdvancedFiltersProps> = ({
  availableCategories,
  maxFineLimit,
  highestFine,
  appliedFilters,
  onApplyFilters,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [draft, setDraft] = useState<BookAdvancedFilterValues>(appliedFilters);

  useEffect(() => {
    if (isOpen) setDraft(appliedFilters);
  }, [isOpen, appliedFilters]);

  const activeFilterCount =
    appliedFilters.categories.length + (appliedFilters.maxFine !== null ? 1 : 0) + (appliedFilters.issuedWithin ? 1 : 0);

  const toggleCategory = (category: string) =>
    setDraft((prev) => ({
      ...prev,
      categories: prev.categories.includes(category)
        ? prev.categories.filter((c) => c !== category)
        : [...prev.categories, category],
    }));

  const applyAndClose = (next: BookAdvancedFilterValues) => {
    setDraft(next);
    onApplyFilters(next);
    setIsOpen(false);
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(true)}
        className={`h-11 px-4 rounded-lg text-sm font-medium ${
          activeFilterCount > 0 ? 'border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100' : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
        }`}
      >
        <SlidersHorizontal className="w-4 h-4" />
        <span>Advanced Filters</span>
        {activeFilterCount > 0 && (
          <span className="ml-1 px-2 py-0.5 bg-indigo-600 text-white text-xs font-semibold rounded-full">
            {activeFilterCount}
          </span>
        )}
      </Button>

      {isOpen && (
        <>
          <div className="fixed inset-0 bg-black bg-opacity-50 z-50 transition-opacity" onClick={() => setIsOpen(false)} />
          <div role="dialog" aria-modal="true" aria-label="Advanced Book Filters" className="fixed inset-y-0 left-0 z-50 w-full max-w-lg bg-white shadow-2xl flex flex-col">
            <div className="flex items-center justify-between p-6 border-b border-gray-200 bg-white">
              <div className="flex-1">
                <h2 className="text-2xl font-bold text-gray-900">Advanced Book Filters</h2>
                <p className="text-sm text-gray-500 mt-1">Refine your library search with detailed criteria</p>
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label="Close advanced filters" onClick={() => setIsOpen(false)}>
                <X className="w-6 h-6 text-gray-500" />
              </Button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              <div>
                <h3 className="text-sm font-semibold text-gray-900 mb-3">Category</h3>
                {availableCategories.length > 0 ? (
                  <div className="grid grid-cols-1 gap-2">
                    {availableCategories.map((category) => (
                      <label key={category} className="flex items-center gap-2 cursor-pointer group">
                        <input
                          type="checkbox"
                          checked={draft.categories.includes(category)}
                          onChange={() => toggleCategory(category)}
                          className="w-4 h-4 text-indigo-600 border-gray-300 rounded focus:ring-indigo-500"
                        />
                        <span className="text-sm text-gray-700 group-hover:text-gray-900">{category}</span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-gray-500 italic">No categories available</p>
                )}
              </div>

              <div>
                <h3 className="text-sm font-semibold text-gray-900 mb-1">Fine Range</h3>
                <FineRangeSlider
                  max={maxFineLimit}
                  highestFine={highestFine}
                  value={draft.maxFine ?? maxFineLimit}
                  onChange={(nextMax) => setDraft((prev) => ({ ...prev, maxFine: nextMax === maxFineLimit ? null : nextMax }))}
                />
              </div>

              <div>
                <h3 className="text-sm font-semibold text-gray-900 mb-3">Issued Within</h3>
                <div className="flex flex-wrap gap-2">
                  {ISSUED_WITHIN_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setDraft((prev) => ({ ...prev, issuedWithin: option.value }))}
                      className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                        draft.issuedWithin === option.value ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between p-6 border-t border-gray-200 bg-gray-50">
              <Button type="button" variant="ghost" onClick={() => applyAndClose(EMPTY_FILTERS)} className="px-6 py-2.5 h-auto text-gray-700 hover:bg-gray-200">
                Reset All
              </Button>
              <div className="flex gap-3">
                <Button type="button" variant="outline" onClick={() => setIsOpen(false)} className="px-6 py-2.5 h-auto border-gray-300 text-gray-700 hover:bg-gray-100">
                  Cancel
                </Button>
                <Button type="button" onClick={() => applyAndClose(draft)} className="px-6 py-2.5 h-auto bg-indigo-600 hover:bg-indigo-700 text-white">
                  Apply Filters
                </Button>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
};

export default BookAdvancedFilters;
