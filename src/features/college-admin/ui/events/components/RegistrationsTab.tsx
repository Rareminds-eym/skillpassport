import React, { useState } from "react";
import { ArrowDownTrayIcon, UserPlusIcon, TrashIcon, CheckCircleIcon } from "@heroicons/react/24/outline";
import { CollegeEvent, EventRegistration } from '@/features/learner-profile/model';
import { formatDate, formatDateTime, getEventTypeColor, getEventTypeIcon } from "../helpers";
import { AddLearnersModal } from './AddLearnersModal';
import { Button } from '@/shared/ui/ButtonNew';
import { Pagination, PaginationContent, PaginationItem } from '@/shared/ui/Pagination';

interface Props {
  events: CollegeEvent[];
  registrations: EventRegistration[];
  loading: boolean;
  /** Registrations of the selected event across all pages. */
  total: number;
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  collegeId: string | null;
  selectedEvent: CollegeEvent | null;
  eventRegCounts: Record<string, number>;
  onSelectEvent: (event: CollegeEvent) => void;
  /** Called after learners were added from the Add Learners modal. */
  onLearnersAdded: (eventId: string) => void;
  onRemoveRegistration: (regId: string, eventId: string) => void;
  onMarkAttendance: (regId: string, attended: boolean) => void;
  onExportCSV: (event: CollegeEvent) => void;
}

export const RegistrationsTab: React.FC<Props> = ({
  events, registrations, loading, total, page, totalPages, onPageChange, selectedEvent, eventRegCounts,
  onSelectEvent, onLearnersAdded, onRemoveRegistration, onMarkAttendance, onExportCSV,
}) => {
  const [showAddModal, setShowAddModal] = useState(false);

  return (
    <div className="flex gap-6">
      {/* Events List */}
      <div className="w-80 bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-gray-200">
          <h3 className="text-base font-semibold text-gray-900">Select Event</h3>
        </div>
        <div className="divide-y divide-gray-100 max-h-[500px] overflow-y-auto">
          {events.filter((e) => e.status === "published").length === 0 ? (
            <div className="p-4 text-center text-gray-500 text-sm">No published events</div>
          ) : (
            events.filter((e) => e.status === "published").map((event) => (
              <div
                key={event.id}
                onClick={() => onSelectEvent(event)}
                className={`p-3 cursor-pointer hover:bg-gray-50 transition ${selectedEvent?.id === event.id ? "bg-blue-50 border-l-4 border-blue-500" : ""}`}
              >
                <div className="flex items-center gap-2">
                  <div className={`p-1.5 rounded ${getEventTypeColor(event.event_type)}`}>{getEventTypeIcon(event.event_type)}</div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-sm font-medium text-gray-900 truncate" title={event.title}>{event.title}</h4>
                    <p className="text-xs text-gray-500">{formatDate(event.start_date)}</p>
                  </div>
                  <span className="px-2 py-0.5 bg-blue-100 text-blue-700 rounded-full text-xs">{eventRegCounts[event.id] || 0}</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Registrations Panel */}
      <div className="flex-1 bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        {!selectedEvent ? (
          <div className="p-8 text-center text-gray-500">Select an event to view registrations</div>
        ) : (
          <>
            <div className="p-4 border-b border-gray-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-lg font-semibold text-gray-900 truncate" title={selectedEvent.title}>{selectedEvent.title}</h3>
                <p className="text-sm text-gray-500">{total} registrations {selectedEvent.capacity && `/ ${selectedEvent.capacity} capacity`}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button onClick={() => onExportCSV(selectedEvent)} disabled={total === 0} className="flex items-center gap-2 px-3 py-2 text-gray-700 bg-gray-100 rounded-lg hover:bg-gray-200 disabled:opacity-50 text-sm">
                  <ArrowDownTrayIcon className="h-4 w-4" />Export CSV
                </button>
                <button onClick={() => setShowAddModal(true)} className="flex items-center gap-2 px-3 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm">
                  <UserPlusIcon className="h-4 w-4" />Add Learner
                </button>
              </div>
            </div>
            <div className="divide-y divide-gray-100 max-h-[400px] overflow-y-auto">
              {loading ? (
                <div className="p-8 text-center text-gray-500">Loading...</div>
              ) : registrations.length === 0 ? (
                <div className="p-8 text-center text-gray-500">No registrations yet</div>
              ) : (
                registrations.map((reg) => (
                  <div key={reg.id} className="p-3 flex items-center justify-between hover:bg-gray-50">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center text-white font-medium">
                        {reg.learner?.name?.[0]?.toUpperCase() || "?"}
                      </div>
                      <div>
                        <p className="font-medium text-gray-900">{reg.learner?.name || "Unknown"}</p>
                        <p className="text-xs text-gray-500">{reg.learner?.email}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-gray-400">{formatDateTime(reg.registered_at)}</span>
                      <button
                        onClick={() => onMarkAttendance(reg.id, !reg.attended)}
                        className={`p-2 rounded-lg transition ${reg.attended ? "bg-green-100 text-green-600" : "bg-gray-100 text-gray-400 hover:bg-gray-200"}`}
                        title={reg.attended ? "Mark as not attended" : "Mark as attended"}
                      >
                        <CheckCircleIcon className="h-5 w-5" />
                      </button>
                      <button onClick={() => onRemoveRegistration(reg.id, selectedEvent.id)} className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition" title="Remove">
                        <TrashIcon className="h-5 w-5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
            {totalPages > 1 && (
              <Pagination className="border-t border-gray-200 py-2">
                <PaginationContent>
                  <PaginationItem>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label="Previous page"
                      onClick={() => onPageChange(page - 1)}
                      disabled={page <= 1 || loading}
                    >
                      Previous
                    </Button>
                  </PaginationItem>
                  <PaginationItem>
                    <span className="px-2 text-sm text-gray-600" aria-live="polite">Page {page} of {totalPages}</span>
                  </PaginationItem>
                  <PaginationItem>
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label="Next page"
                      onClick={() => onPageChange(page + 1)}
                      disabled={page >= totalPages || loading}
                    >
                      Next
                    </Button>
                  </PaginationItem>
                </PaginationContent>
              </Pagination>
            )}
          </>
        )}
      </div>

      {/* Add Learners Modal */}
      {showAddModal && selectedEvent && (
        <AddLearnersModal
          event={selectedEvent}
          registeredCount={total}
          onClose={() => setShowAddModal(false)}
          onAdded={onLearnersAdded}
        />
      )}
    </div>
  );
};
