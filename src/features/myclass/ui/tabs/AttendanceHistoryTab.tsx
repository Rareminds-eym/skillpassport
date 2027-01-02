import { InformationCircleIcon } from "@heroicons/react/24/outline";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiPost } from "@/shared/api/apiClient";

/* ==============================
   Learner "Attendance" history (PRD v1.2 10 and 12)
   Talks to POST /api/learners/attendance-history. Recorded facts only: date, subject, status, who marked it,
   correction history and leave on that day. No percentage, total or credit (the rules wait for Product, D-03 / D-04).
   ============================== */

const API = "/learners/attendance-history";
// The server sends this many records a page (HISTORY_PAGE_SIZE).
const PAGE_SIZE = 8;

interface Correction {
  status: "pending" | "approved" | "applied" | "rejected";
  oldStatus: string | null;
  newStatus: string | null;
  requestedAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
}
interface Row {
  id: string;
  date: string;
  subject: string;
  startTime: string | null;
  status: string | null;
  markedBy: string | null;
  leave: "approved" | "pending" | null;
  corrections: Correction[];
}

const STATUS: Record<string, [string, string]> = {
  present: ["Present", "bg-green-50 text-green-700 border-green-200"],
  absent: ["Absent", "bg-red-50 text-red-700 border-red-200"],
  late: ["Late", "bg-amber-50 text-amber-700 border-amber-200"],
  excused: ["Excused", "bg-blue-50 text-blue-700 border-blue-200"],
};
const NOT_MARKED: [string, string] = ["Not marked", "bg-gray-50 text-gray-600 border-gray-200"];
const word = (status: string | null) => (status ? STATUS[status]?.[0] ?? status : NOT_MARKED[0]);

// "01 Jan 2027" whatever the browser's language, so day and month cannot be confused.
const formatDay = (d: Date) => `${String(d.getDate()).padStart(2, "0")} ${d.toLocaleDateString("en-US", { month: "short" })} ${d.getFullYear()}`;
const dayText = (value: string) => formatDay(new Date(`${value.slice(0, 10)}T00:00:00`));
const onDay = (iso: string | null) => (iso ? ` on ${formatDay(new Date(iso))}` : "");

function correctionText(c: Correction): string {
  const change = `${word(c.oldStatus)} to ${word(c.newStatus)}`;
  if (c.status === "pending") return `Correction being reviewed: ${change}, asked${onDay(c.requestedAt)}`;
  const result = c.status === "rejected" ? "rejected" : "approved";
  return `Correction ${result}: ${change}, by ${c.decidedBy ?? "Your institution"}${onDay(c.decidedAt)}`;
}

const AttendanceHistoryTab = () => {
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  // Only the newest request may change the screen, so a slow answer for old dates is ignored.
  const request = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const badRange = !!fromDate && !!toDate && toDate < fromDate;
  const filtered = !!fromDate || !!toDate;

  const load = useCallback(async () => {
    const mine = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const res = await apiPost<{ data: { records: Row[]; total: number } }>(API, {
        action: "list-my-attendance", fromDate: fromDate || undefined, toDate: toDate || undefined, offset: (page - 1) * PAGE_SIZE,
      });
      if (mine !== request.current) return;
      setRows(res.data.records);
      setTotal(res.data.total);
    } catch (err) {
      if (mine !== request.current) return;
      if (err instanceof ApiError && err.status === 403) setDenied(true);
      else setError(err instanceof ApiError && err.message ? err.message : "Your attendance could not be loaded.");
    } finally {
      if (mine === request.current) setLoading(false);
    }
  }, [fromDate, toDate, page]);

  useEffect(() => { if (!badRange) void load(); }, [load, badRange]);

  // New dates mean a new list, starting at page 1. The old records must not stay under the new dates.
  const changeDates = (from: string, to: string) => {
    setFromDate(from);
    setToDate(to);
    setPage(1);
    setRows([]);
    setTotal(0);
  };
  const pages = Math.ceil(total / PAGE_SIZE);
  const goTo = (next: number) => {
    setPage(next);
    list.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };
  const pageButton = "px-3 py-1.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-40 disabled:hover:bg-white";

  const input = "rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500";

  if (denied) {
    return <div role="alert" className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-6 text-center text-sm text-gray-700">You can&apos;t view attendance with this account. Ask your institution for help.</div>;
  }

  return (
    <div className="space-y-6">
      <div className="bg-gradient-to-br from-indigo-50 via-blue-50 to-purple-50 rounded-2xl p-6 sm:p-8 border border-indigo-100 shadow-sm">
        <h2 className="text-xl sm:text-2xl font-bold text-gray-900 mb-2">My Attendance</h2>
        <p className="text-gray-600 text-sm sm:text-base max-w-3xl">
          Your submitted attendance history.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="history-from" className="block text-sm font-medium text-gray-700 mb-1">From</label>
          <input id="history-from" type="date" value={fromDate} onChange={(e) => changeDates(e.target.value, toDate)} className={input} />
        </div>
        <div>
          <label htmlFor="history-to" className="block text-sm font-medium text-gray-700 mb-1">To</label>
          <input id="history-to" type="date" value={toDate} min={fromDate || undefined} onChange={(e) => changeDates(fromDate, e.target.value)} className={input} />
        </div>
        {filtered && (
          <button type="button" onClick={() => changeDates("", "")} className="px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50">
            Clear dates
          </button>
        )}
      </div>

      {badRange ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">The last date cannot be before the first date.</p>
      ) : loading && rows.length === 0 ? (
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading your attendance...</span>
          {[0, 1, 2].map((n) => <div key={n} className="h-20 animate-pulse rounded-xl bg-gray-100" />)}
        </div>
      ) : error ? (
        <div role="alert" className="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{error}</span>
          <button type="button" onClick={() => void load()} className="font-medium underline">Try again</button>
        </div>
      ) : rows.length === 0 ? (
        <div className="text-center py-12 text-sm text-gray-500">
          {filtered ? "No attendance in these dates." : "No attendance has been submitted yet."}
        </div>
      ) : (
        <div ref={list} className={`grid gap-2 scroll-mt-24 ${loading ? "opacity-60" : ""}`}>
          {rows.map((r) => (
            <article key={r.id} aria-label={`${dayText(r.date)} ${r.subject}`} className="border border-gray-200 rounded-xl px-4 py-3 bg-white">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h3 className="text-base font-bold leading-snug text-gray-900">{r.subject}</h3>
                    {r.leave && (
                      <span className="text-xs font-medium px-2 py-0.5 rounded-full border border-purple-200 bg-purple-50 text-purple-700">
                        {r.leave === "approved" ? "Leave approved" : "Leave waiting"}
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-gray-500">
                    {dayText(r.date)}{r.startTime ? ` · ${r.startTime.slice(0, 5)}` : ""} · <span>Marked by: {r.markedBy ?? "Not recorded"}</span>
                  </p>
                </div>
                <span className={`text-xs font-medium px-3 py-1.5 rounded-full border ${(r.status && STATUS[r.status]?.[1]) || NOT_MARKED[1]}`}>{word(r.status)}</span>
              </div>
              {r.corrections.length > 0 && (
                <div className="mt-2 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                  <InformationCircleIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <ul className="space-y-1">
                    {r.corrections.map((c, i) => <li key={`${c.requestedAt}-${i}`}>{correctionText(c)}</li>)}
                  </ul>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {!badRange && !error && pages > 1 && (
        <nav aria-label="Attendance pages" className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-gray-600">Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}</p>
          <div className="flex items-center gap-3">
            <button type="button" disabled={loading || page <= 1} onClick={() => goTo(page - 1)} className={pageButton}>Previous</button>
            <span className="text-sm text-gray-600">Page {page} of {pages}</span>
            <button type="button" disabled={loading || page >= pages} onClick={() => goTo(page + 1)} className={pageButton}>Next</button>
          </div>
        </nav>
      )}
    </div>
  );
};

export default AttendanceHistoryTab;
