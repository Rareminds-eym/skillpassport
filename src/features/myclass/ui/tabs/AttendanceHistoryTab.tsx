import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiPost } from "@/shared/api/apiClient";

/* ==============================
   Learner "Attendance" history (PRD v1.2 10 and 12)
   Talks to POST /api/learners/attendance-history. Recorded facts only: date, subject, status, who marked it,
   correction history and leave on that day. No percentage, total or credit (the rules wait for Product, D-03 / D-04).
   ============================== */

const API = "/learners/attendance-history";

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

const dayText = (value: string) => new Date(`${value.slice(0, 10)}T00:00:00`).toLocaleDateString();
const onDay = (iso: string | null) => (iso ? ` on ${new Date(iso).toLocaleDateString()}` : "");

function correctionText(c: Correction): string {
  const change = `${word(c.oldStatus)} to ${word(c.newStatus)}`;
  if (c.status === "pending") return `Correction being reviewed: ${change}, asked${onDay(c.requestedAt)}`;
  const result = c.status === "rejected" ? "rejected" : "approved";
  return `Correction ${result}: ${change}, by ${c.decidedBy ?? "Your institution"}${onDay(c.decidedAt)}`;
}

const AttendanceHistoryTab = () => {
  const [rows, setRows] = useState<Row[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState(false);
  const [denied, setDenied] = useState(false);
  // Only the newest request may change the screen, so a slow answer for old dates is ignored.
  const request = useRef(0);
  const badRange = !!fromDate && !!toDate && toDate < fromDate;
  const filtered = !!fromDate || !!toDate;

  const load = useCallback(async (offset: number) => {
    const mine = ++request.current;
    if (offset === 0) { setLoading(true); setError(null); setRows([]); setHasMore(false); } else setLoadingMore(true);
    setMoreError(false);
    try {
      const res = await apiPost<{ data: { records: Row[]; hasMore: boolean } }>(API, {
        action: "list-my-attendance", fromDate: fromDate || undefined, toDate: toDate || undefined, offset,
      });
      if (mine !== request.current) return;
      setRows((old) => {
        if (offset === 0) return res.data.records;
        // A mark added meanwhile can push a row onto the next page; never show it twice.
        const seen = new Set(old.map((r) => r.id));
        return [...old, ...res.data.records.filter((r) => !seen.has(r.id))];
      });
      setHasMore(res.data.hasMore);
    } catch (err) {
      if (mine !== request.current) return;
      if (err instanceof ApiError && err.status === 403) setDenied(true);
      else if (offset === 0) setError(err instanceof ApiError && err.message ? err.message : "Your attendance could not be loaded.");
      else setMoreError(true);
    } finally {
      if (mine === request.current) { setLoading(false); setLoadingMore(false); }
    }
  }, [fromDate, toDate]);

  useEffect(() => { if (!badRange) void load(0); }, [load, badRange]);

  const input = "rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500";

  if (denied) {
    return <div role="alert" className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-6 text-center text-sm text-gray-700">You can&apos;t view attendance with this account. Ask your institution for help.</div>;
  }

  return (
    <div className="space-y-6">
      <div className="bg-gradient-to-br from-indigo-50 via-blue-50 to-purple-50 rounded-2xl p-6 sm:p-8 border border-indigo-100 shadow-sm">
        <h2 className="text-xl sm:text-2xl font-bold text-gray-900 mb-2">My Attendance</h2>
        <p className="text-gray-600 text-sm sm:text-base max-w-3xl">
          Attendance your institution has submitted for you. If something looks wrong, speak to your teacher.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="history-from" className="block text-sm font-medium text-gray-700 mb-1">From</label>
          <input id="history-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className={input} />
        </div>
        <div>
          <label htmlFor="history-to" className="block text-sm font-medium text-gray-700 mb-1">To</label>
          <input id="history-to" type="date" value={toDate} min={fromDate || undefined} onChange={(e) => setToDate(e.target.value)} className={input} />
        </div>
        {filtered && (
          <button type="button" onClick={() => { setFromDate(""); setToDate(""); }} className="px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50">
            Clear dates
          </button>
        )}
      </div>

      {badRange ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">The last date cannot be before the first date.</p>
      ) : loading ? (
        <div role="status" className="space-y-3">
          <span className="sr-only">Loading your attendance...</span>
          {[0, 1, 2].map((n) => <div key={n} className="h-20 animate-pulse rounded-xl bg-gray-100" />)}
        </div>
      ) : error ? (
        <div role="alert" className="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{error}</span>
          <button type="button" onClick={() => void load(0)} className="font-medium underline">Try again</button>
        </div>
      ) : rows.length === 0 ? (
        <div className="text-center py-12 text-sm text-gray-500">
          {filtered ? "No attendance in these dates." : "No attendance has been submitted yet."}
        </div>
      ) : (
        <div className="grid gap-3">
          {rows.map((r) => (
            <article key={r.id} aria-label={`${dayText(r.date)} ${r.subject}`} className="border border-gray-200 rounded-xl p-4 bg-white">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-bold text-gray-900">{r.subject}</h3>
                  <p className="text-sm text-gray-500">{dayText(r.date)}{r.startTime ? `, ${r.startTime.slice(0, 5)}` : ""}</p>
                </div>
                <span className={`text-xs font-medium px-3 py-1.5 rounded-full border ${(r.status && STATUS[r.status]?.[1]) || NOT_MARKED[1]}`}>{word(r.status)}</span>
              </div>
              <p className="mt-2 text-sm text-gray-600">Marked by: {r.markedBy ?? "Not recorded"}</p>
              {r.leave && (
                <p className="mt-2 inline-block text-xs font-medium px-2 py-1 rounded border border-purple-200 bg-purple-50 text-purple-700">
                  {r.leave === "approved" ? "Leave approved" : "Leave waiting"}
                </p>
              )}
              {r.corrections.length > 0 && (
                <ul className="mt-2 space-y-1 border-t border-gray-100 pt-2 text-sm text-gray-600">
                  {r.corrections.map((c, i) => <li key={`${c.requestedAt}-${i}`}>{correctionText(c)}</li>)}
                </ul>
              )}
            </article>
          ))}
        </div>
      )}

      {!badRange && !loading && !error && hasMore && (
        <div className="text-center">
          {moreError && <p role="alert" className="mb-2 text-sm text-red-700">More attendance could not be loaded. Try again.</p>}
          <button type="button" disabled={loadingMore} onClick={() => void load(rows.length)} className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">
            {loadingMore && <ArrowPathIcon className="h-4 w-4 animate-spin" />}
            {loadingMore ? "Loading..." : "Show more"}
          </button>
        </div>
      )}
    </div>
  );
};

export default AttendanceHistoryTab;
