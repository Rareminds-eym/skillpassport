import { ArrowPathIcon, BookOpenIcon, ChatBubbleBottomCenterTextIcon, ClockIcon, LockClosedIcon, MagnifyingGlassIcon, UserIcon, UsersIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ApiError, apiPost } from "@/shared/api/apiClient";
import Pagination from "@/features/admin/ui/Pagination";
import { dayText } from "./attendanceDates";

/* ==============================
   Attendance Registers (PRD v1.2 section 12 "Operational review", 8.1, 8.3)
   Talks to POST /api/college-admin/attendance-admin (list-attendance-registers, cancel-register, lock-register).
   An admin can cancel a session that was never submitted (reason required) and lock a submitted one. Locking is
   manual: the lock deadline is not approved yet (D-05), so nothing here locks on its own. Facts only:
   which sessions have not been submitted, which of those are overdue, which are submitted and which are cancelled.
   "Overdue" is a derived state (PRD 8.3), never an absent mark. No percentages, marks counts or credit are shown here.
   The date range is applied by the server (so older sessions can be reached); the search box and the chips narrow what was loaded.
   ============================== */

const API = "/college-admin/attendance-admin";

type Completion = "overdue" | "pending" | "submitted" | "cancelled";

interface Register {
  id: string;
  date: string;
  start_time: string | null;
  end_time: string | null;
  subject_name: string | null;
  faculty_name: string | null;
  department_name: string | null;
  program_name: string | null;
  semester: number | null;
  section: string | null;
  room_number: string | null;
  total_learners: number | null;
  state: string;
  cancelled_reason: string | null;
  locked_at: string | null;
  completion: Completion;
}

type Filter = "unsubmitted" | "overdue" | "submitted" | "cancelled" | "all";

const FILTERS: Array<[Filter, string]> = [
  ["all", "All"], ["unsubmitted", "Unsubmitted"], ["overdue", "Overdue"], ["submitted", "Submitted"], ["cancelled", "Cancelled"],
];
const COMPLETION_LABEL: Record<Completion, string> = { overdue: "Overdue", pending: "Not submitted yet", submitted: "Submitted", cancelled: "Cancelled" };
const COMPLETION_STYLE: Record<Completion, string> = {
  overdue: "bg-red-50 text-red-700 border-red-200",
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  submitted: "bg-green-50 text-green-700 border-green-200",
  cancelled: "bg-gray-50 text-gray-600 border-gray-200",
};
const errorText = (err: unknown, fallback: string) => (err instanceof ApiError && err.message ? err.message : fallback);
const timeText = (value: string | null) => (value ? value.slice(0, 5) : "");
const PAGE_SIZE = 10;
const REASON_LIMIT = 500; // same limit as the server
type RegisterAction = "cancel" | "lock";
// Which change the server accepts for a stored state. A locked, revised or cancelled register gets none.
const actionFor = (state: string): RegisterAction | null => {
  if (state === "scheduled" || state === "open" || state === "draft") return "cancel";
  return state === "submitted" ? "lock" : null;
};
const WHOLE_DAY = 86400000;
// Whole days between the session date and today (both are plain dates, compared as UTC midnights).
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / WHOLE_DAY);
// Every word typed must appear somewhere in the subject, faculty, class details or room.
const matchesSearch = (r: Register, query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [r.subject_name, r.faculty_name, r.department_name, r.program_name, r.section, r.room_number, r.semester ? `semester ${r.semester}` : null]
    .filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => haystack.includes(w));
};
const matches = (r: Register, filter: Filter) => {
  if (filter === "all") return true;
  if (filter === "unsubmitted") return r.completion === "overdue" || r.completion === "pending";
  return r.completion === filter;
};

const AttendanceRegisters = () => {
  const [registers, setRegisters] = useState<Register[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("unsubmitted");
  const [today, setToday] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);
  const listTop = useRef<HTMLDivElement>(null);
  const [acting, setActing] = useState<{ register: Register; action: RegisterAction } | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const rangeError = fromDate && toDate && toDate < fromDate ? "The last day cannot be before the first day." : null;

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const body: Record<string, unknown> = { action: "list-attendance-registers" };
      if (fromDate) body.fromDate = fromDate;
      if (toDate) body.toDate = toDate;
      const res = await apiPost<{ data: { registers: Register[]; today?: string; truncated?: boolean } }>(API, body);
      setRegisters(res.data.registers ?? []);
      setToday(res.data.today ?? null);
      setTruncated(Boolean(res.data.truncated));
    } catch (err) {
      setLoadError(errorText(err, "Registers could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate]);

  // A new date range asks the server again; an impossible range (last day before first day) asks nothing.
  useEffect(() => {
    if (rangeError) return;
    setLoading(true);
    void load();
  }, [load, rangeError]);

  // Whatever narrows the list starts again from the first page.
  useEffect(() => { setPage(1); }, [filter, search, fromDate, toDate]);

  const searched = useMemo(() => registers.filter((r) => matchesSearch(r, search)), [registers, search]);
  const shown = useMemo(() => searched.filter((r) => matches(r, filter)), [searched, filter]);
  const count = (f: Filter) => searched.filter((r) => matches(r, f)).length;
  // A decision can shorten the list, so the page never points past the end.
  const totalPages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const goToPage = (next: number) => { setPage(next); listTop.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }); };
  const narrowed = Boolean(search.trim() || fromDate || toDate);
  const clearNarrowing = () => { setSearch(""); setFromDate(""); setToDate(""); };

  const openDialog = (register: Register, action: RegisterAction) => { setReason(""); setActionError(null); setActing({ register, action }); };
  const closeDialog = () => { if (!busy) setActing(null); };

  const confirmAction = async () => {
    if (!acting) return;
    const { register, action } = acting;
    setBusy(true);
    setActionError(null);
    try {
      await apiPost(API, action === "cancel"
        ? { action: "cancel-register", registerId: register.id, reason: reason.trim() }
        : { action: "lock-register", registerId: register.id });
      toast.success(action === "cancel" ? "Session cancelled." : "Session locked.");
      setActing(null);
    } catch (err) {
      // The server decides: for example the teacher may have submitted the session in the meantime.
      setActionError(errorText(err, "That did not work. Please try again."));
    } finally {
      // Reload either way, so the cards show what is stored now.
      await load();
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="space-y-6 p-4 sm:p-6 lg:p-8 mx-auto">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 mb-1">Attendance Submissions</h1>
          <p className="text-gray-600 text-sm sm:text-base">Track scheduled, overdue, and submitted attendance sessions.</p>
        </div>

        {loadError && (
          <div role="alert" className="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <span>{loadError}</span>
            <button onClick={() => { setLoading(true); void load(); }} className="font-medium underline">Try again</button>
          </div>
        )}

        {truncated && (
          <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-700">
            Only the most recent 1000 sessions are shown. Use the dates above to see older ones.
          </div>
        )}

        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="p-4 sm:p-6 lg:p-8">
            <div className="flex flex-col lg:flex-row lg:items-end gap-3 mb-4">
              <div className="relative flex-1">
                <label htmlFor="register-search" className="sr-only">Search sessions</label>
                <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" aria-hidden="true" />
                <input
                  id="register-search"
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search subject, faculty, department, program, section or room"
                  className="h-10 w-full rounded-lg border border-gray-300 pl-9 pr-3 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
              <div>
                <label htmlFor="register-from" className="block text-xs font-medium text-gray-600 mb-1">From</label>
                <input id="register-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="h-10 rounded-lg border border-gray-300 px-3 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
              <div>
                <label htmlFor="register-to" className="block text-xs font-medium text-gray-600 mb-1">To</label>
                <input id="register-to" type="date" value={toDate} min={fromDate || undefined} onChange={(e) => setToDate(e.target.value)} className="h-10 rounded-lg border border-gray-300 px-3 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
              </div>
              {narrowed && (
                <button type="button" onClick={clearNarrowing} className="self-start lg:self-end h-10 px-3 text-xs font-medium text-blue-700 underline underline-offset-2 hover:text-blue-900">
                  Clear search and dates
                </button>
              )}
            </div>
            {rangeError && <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{rangeError}</p>}

            <div ref={listTop} className="flex flex-wrap gap-2 mb-6 scroll-mt-20">
              {FILTERS.map(([value, label]) => (
                <button
                  key={value}
                  onClick={() => setFilter(value)}
                  aria-pressed={filter === value}
                  className={`px-3 py-1.5 text-xs font-medium rounded-full border transition-colors ${
                    filter === value ? "bg-blue-600 text-white border-blue-600" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                  }`}
                >
                  {label} ({count(value)})
                </button>
              ))}
            </div>

            {loading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-gray-500">
                <ArrowPathIcon className="h-4 w-4 animate-spin" /> Loading registers...
              </div>
            ) : shown.length === 0 ? (
              !loadError && (
                <div className="text-center py-12 text-sm text-gray-500">
                  {registers.length === 0 && !narrowed ? "There are no class sessions yet." : "No sessions in this view."}
                </div>
              )
            ) : (
              <div className="grid gap-4 sm:gap-6">
                {pageItems.map((r) => {
                  const overdueDays = r.completion === "overdue" && today ? daysBetween(r.date, today) : 0;
                  const classText = [r.department_name, r.program_name, r.semester ? `Semester ${r.semester}` : null, r.section ? `Section ${r.section}` : null].filter(Boolean).join(" · ");
                  const seats = [r.room_number ? `Room ${r.room_number}` : null, r.total_learners ? `${r.total_learners} learners` : null].filter(Boolean).join(" · ");
                  return (
                  <article key={r.id} aria-label={`Register for ${r.subject_name ?? "a class"} on ${dayText(r.date)}`} className="bg-white border border-gray-200 rounded-xl p-4 sm:px-5 sm:py-4">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-3">
                      <div>
                        <h2 className="font-bold text-gray-900 text-base sm:text-lg">{r.subject_name ?? "Class"}</h2>
                        <p className="text-sm text-gray-600">
                          {[dayText(r.date), [timeText(r.start_time), timeText(r.end_time)].filter(Boolean).join(" - ")].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 self-start">
                        {r.state === "revised" && <span className="rounded-md border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs text-gray-600">Revised</span>}
                        <span className={`inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full border ${COMPLETION_STYLE[r.completion]}`}>
                          {r.completion === "overdue" && <ClockIcon aria-hidden="true" className="h-3.5 w-3.5" />}
                          {COMPLETION_LABEL[r.completion]}
                          {overdueDays > 0 && ` · ${overdueDays} ${overdueDays === 1 ? "day" : "days"}`}
                        </span>
                      </div>
                    </div>

                    <dl className="space-y-1 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
                      <div className="flex items-start gap-2">
                        <UserIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                        <div className="min-w-0"><dt className="inline text-gray-500">Faculty: </dt><dd className="inline text-gray-900">{r.faculty_name ?? "Not assigned"}</dd></div>
                      </div>
                      <div className="flex items-start gap-2">
                        <BookOpenIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                        <div className="min-w-0"><dt className="inline text-gray-500">Class: </dt><dd className="inline text-gray-900">{classText}</dd></div>
                      </div>
                      {seats && (
                        <div className="flex items-start gap-2">
                          <UsersIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                          <div className="min-w-0"><dt className="inline text-gray-500">Learners: </dt><dd className="inline text-gray-900">{seats}</dd></div>
                        </div>
                      )}
                      {r.locked_at && (
                        <div className="flex items-start gap-2">
                          <LockClosedIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                          <div className="min-w-0"><dt className="inline text-gray-500">Locked on: </dt><dd className="inline text-gray-900">{dayText(r.locked_at)}</dd></div>
                        </div>
                      )}
                      {r.completion === "cancelled" && r.cancelled_reason && (
                        <div className="flex items-start gap-2">
                          <ChatBubbleBottomCenterTextIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                          <div className="min-w-0 break-words"><dt className="inline text-gray-500">Reason: </dt><dd className="inline text-gray-900">{r.cancelled_reason}</dd></div>
                        </div>
                      )}
                    </dl>

                    {actionFor(r.state) && (
                      <div className="mt-3 flex justify-end">
                        {actionFor(r.state) === "cancel" ? (
                          <button type="button" onClick={() => openDialog(r, "cancel")} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100">
                            <XMarkIcon aria-hidden="true" className="h-3.5 w-3.5" />
                            Cancel session
                          </button>
                        ) : (
                          <button type="button" onClick={() => openDialog(r, "lock")} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100">
                            <LockClosedIcon aria-hidden="true" className="h-3.5 w-3.5" />
                            Lock session
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                  );
                })}
                <Pagination
                  currentPage={currentPage}
                  totalPages={totalPages}
                  totalItems={shown.length}
                  itemsPerPage={PAGE_SIZE}
                  onPageChange={goToPage}
                />
              </div>
            )}
          </div>
        </div>

        {acting && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm" onClick={closeDialog} />
            <div role="dialog" aria-modal="true" aria-labelledby="register-action-title" className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
              <h2 id="register-action-title" className="text-lg font-semibold text-gray-900">
                {acting.action === "cancel" ? "Cancel this session?" : "Lock this session?"}
              </h2>
              <p className="mt-2 text-sm text-gray-600">
                {[acting.register.subject_name ?? "Class", dayText(acting.register.date), timeText(acting.register.start_time)].filter(Boolean).join(" · ")}
              </p>
              {acting.action === "cancel" ? (
                <>
                  <p className="mt-2 text-sm text-gray-600">No attendance can be submitted for it afterwards. You cannot undo this on this screen.</p>
                  <label htmlFor="cancel-reason" className="mt-4 block text-sm font-medium text-gray-700">Reason (required)</label>
                  <textarea
                    id="cancel-reason"
                    rows={3}
                    maxLength={REASON_LIMIT}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    disabled={busy}
                    className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  />
                  <p className="mt-1 text-right text-xs text-gray-500">{reason.length}/{REASON_LIMIT}</p>
                </>
              ) : (
                <p className="mt-2 text-sm text-gray-600">
                  Ordinary editing stops. Changes after this go through a correction request and approval. Locking is done by hand for now,
                  and you cannot undo it on this screen.
                </p>
              )}
              {actionError && <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>}
              <div className="mt-6 flex justify-end gap-3">
                <button type="button" onClick={closeDialog} disabled={busy} className="px-4 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-50 disabled:opacity-50">
                  Go back
                </button>
                <button
                  type="button"
                  onClick={() => void confirmAction()}
                  disabled={busy || (acting.action === "cancel" && !reason.trim())}
                  className={`px-4 py-2.5 text-sm font-medium text-white rounded-xl disabled:opacity-50 ${acting.action === "cancel" ? "bg-red-600 hover:bg-red-700" : "bg-blue-600 hover:bg-blue-700"}`}
                >
                  {acting.action === "cancel" ? "Yes, cancel session" : "Yes, lock session"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default AttendanceRegisters;
