import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { ApiError, apiPost } from "@/shared/api/apiClient";
import { evidenceParts } from "@/shared/config/attendanceThreshold";

/* ==============================
   Learner "Request Leave" (PRD v1.2 9.1, ATT-FR-10)
   Talks to POST /api/learners/attendance-leave. The learner asks for leave, sees their own requests and withdraws
   one that is still waiting. The institution decides. A decision does not change attendance marks and gives no
   credit (the rules wait for Product, D-03 / D-04). The server finds the learner from the login; nothing here names one.
   ============================== */

const API = "/learners/attendance-leave";
// Interim defaults; the server sends its own values with the list.
const DEFAULT_MAX_DAYS = 31;
const REASON_MAX = 1000;
const EVIDENCE_MAX = 500;

interface LeaveRow {
  id: string;
  from_date: string;
  to_date: string;
  reason: string | null;
  evidence_ref: string | null;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  decided_at: string | null;
  decided_by_name: string | null;
  created_at: string;
  withdrawn_at: string | null;
}

type Filter = "all" | "pending" | "approved" | "rejected" | "withdrawn";

const FILTERS: Array<[Filter, string]> = [
  ["all", "All"],
  ["pending", "Pending"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["withdrawn", "Withdrawn"],
];
const STATUS_LABEL: Record<LeaveRow["status"], string> = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};
const STATUS_STYLE: Record<LeaveRow["status"], string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  approved: "bg-green-50 text-green-700 border-green-200",
  rejected: "bg-red-50 text-red-700 border-red-200",
  withdrawn: "bg-gray-50 text-gray-600 border-gray-200",
};

const errorText = (err: unknown, fallback: string) => (err instanceof ApiError && err.message ? err.message : fallback);
const parseDay = (value: string) => new Date(`${String(value).slice(0, 10)}T00:00:00`);
const dayText = (value: string) => parseDay(value).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
// Both the first and the last day count, so one day of leave has from = to.
const toLocalDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dayCount = (from: string, to: string) => Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / 86400000) + 1;
// "31 Dec 2026, 10:16 AM": the same date style as the request dates, without seconds.
const when = (iso: string | null) =>
  iso ? `${dayText(toLocalDay(new Date(iso)))}, ${new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}` : "";
const rangeText = (l: Pick<LeaveRow, "from_date" | "to_date">) => {
  const days = dayCount(l.from_date, l.to_date);
  const dates = l.from_date === l.to_date ? dayText(l.from_date) : `${dayText(l.from_date)} – ${dayText(l.to_date)}`;
  return `${dates} (${days} ${days === 1 ? "day" : "days"})`;
};

async function callApi<T>(body: Record<string, unknown>): Promise<T> {
  const res = await apiPost<{ data: T }>(API, body);
  return res.data;
}

const AttendanceLeaveTab = () => {
  const [rows, setRows] = useState<LeaveRow[]>([]);
  const [maxDays, setMaxDays] = useState(DEFAULT_MAX_DAYS);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await callApi<{ leave: LeaveRow[]; limits?: { maxDays?: number } }>({ action: "list-my-leave" });
      setRows(data.leave ?? []);
      if (data.limits?.maxDays) setMaxDays(data.limits.maxDays);
    } catch (err) {
      setLoadError(errorText(err, "Your leave requests could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => rows.filter((r) => filter === "all" || r.status === filter), [rows, filter]);
  const count = (f: Filter) => rows.filter((r) => f === "all" || r.status === f).length;
  const selectedDays = fromDate && toDate && toDate >= fromDate ? dayCount(fromDate, toDate) : 0;
  const ready = Boolean(fromDate && toDate && reason.trim());

  // The server checks everything again; these checks only save a round trip and say what is wrong in plain words.
  const check = (): string | null => {
    if (!fromDate || !toDate) return "Choose the first and the last day of your leave.";
    if (toDate < fromDate) return "The last day cannot be before the first day.";
    if (dayCount(fromDate, toDate) > maxDays) return `One request can cover at most ${maxDays} days. Send more than one request.`;
    if (!reason.trim()) return "Tell us the reason for your leave.";
    return null;
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const problem = check();
    setFormError(problem);
    if (problem) return;
    setSending(true);
    try {
      await callApi({ action: "request-my-leave", fromDate, toDate, reason: reason.trim(), evidenceRef: evidence.trim() || undefined });
      toast.success("Leave request sent. Your institution will decide.");
      setFromDate(""); setToDate(""); setReason(""); setEvidence("");
      await load();
    } catch (err) {
      // The server decides, for example it refuses dates that overlap another request.
      setFormError(errorText(err, "That did not work. Please try again."));
    } finally {
      setSending(false);
    }
  };

  const withdraw = async (leaveId: string) => {
    setBusy(true);
    try {
      await callApi({ action: "withdraw-my-leave", leaveId });
      toast.success("Leave request withdrawn.");
    } catch (err) {
      toast.error(errorText(err, "That did not work. Please try again."));
    } finally {
      // Reload either way: the request may have been decided in the meantime.
      await load();
      setConfirmingId(null);
      setBusy(false);
    }
  };

  const input = "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500";

  return (
    <div className="space-y-4">
    <div className="rounded-xl border border-indigo-100 bg-indigo-50 px-4 py-3">
      <h2 className="text-lg font-semibold text-gray-900">Request Leave</h2>
      <p className="text-sm text-gray-600">Pending requests can be withdrawn. Approved leave does not edit attendance marks.</p>
    </div>

    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-stretch">
      <form noValidate onSubmit={(e) => void submit(e)} aria-label="New leave request" className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 flex flex-col gap-3">
        <h3 className="text-base font-semibold text-gray-900">New request</h3>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="leave-from" className="block text-sm font-medium text-gray-700 mb-1">First day</label>
            <input id="leave-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className={input} />
          </div>
          <div>
            <label htmlFor="leave-to" className="block text-sm font-medium text-gray-700 mb-1">Last day</label>
            <input id="leave-to" type="date" value={toDate} min={fromDate || undefined} onChange={(e) => setToDate(e.target.value)} className={input} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
          <span>Max {maxDays} days per request.</span>
          {selectedDays > 0 && (
            <span className="rounded-full bg-blue-50 px-2 py-0.5 font-medium text-blue-700">{selectedDays} {selectedDays === 1 ? "day" : "days"} selected</span>
          )}
        </div>
        <div>
          <div className="mb-1 flex items-baseline justify-between">
            <label htmlFor="leave-reason" className="text-sm font-medium text-gray-700">Reason</label>
            <span className="text-xs text-gray-400">{reason.length}/{REASON_MAX}</span>
          </div>
          <textarea id="leave-reason" rows={2} maxLength={REASON_MAX} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Enter reason for leave..." className={input} />
        </div>
        <div>
          <label htmlFor="leave-evidence" className="block text-sm font-medium text-gray-700 mb-1">Evidence note (optional)</label>
          <input id="leave-evidence" type="text" maxLength={EVIDENCE_MAX} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="For example: medical certificate number" className={input} />
        </div>
        {formError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{formError}</p>}
        <button type="submit" disabled={sending || !ready} className="mt-auto w-full px-4 py-2.5 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50">
          {sending ? "Submitting..." : "Submit request"}
        </button>
      </form>

      <div className="relative">
        <div className="flex flex-col gap-4 lg:absolute lg:inset-0">
        {loadError && (
          <div role="alert" className="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <span>{loadError}</span>
            <button onClick={() => { setLoading(true); void load(); }} className="font-medium underline">Try again</button>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col bg-white rounded-xl border border-gray-200 shadow-sm p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-gray-900">Your requests</h3>
          <div className="flex flex-wrap gap-1.5">
            {FILTERS.map(([value, label]) => (
              <button
                key={value}
                onClick={() => setFilter(value)}
                aria-pressed={filter === value}
                className={`px-2.5 py-1 text-xs font-medium rounded-full border transition-colors ${
                  filter === value ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                }`}
              >
                {label} ({count(value)})
              </button>
            ))}
          </div>
          </div>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-gray-500">
              <ArrowPathIcon className="h-4 w-4 animate-spin" /> Loading your requests...
            </div>
          ) : shown.length === 0 ? (
            !loadError && (
              <div className="text-center py-8 text-sm text-gray-500">
                {rows.length === 0 ? "You have not asked for leave yet." : "No requests in this view."}
              </div>
            )
          ) : (
            <div role="region" aria-label="Request list" tabIndex={0} className="max-h-[24rem] min-h-0 overflow-auto rounded-lg border border-gray-100 lg:max-h-none lg:flex-1">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-gray-500">
                  <tr>
                    <th scope="col" className="sticky top-0 bg-gray-50 px-3 py-2 font-medium">Date</th>
                    <th scope="col" className="sticky top-0 bg-gray-50 px-3 py-2 font-medium">Reason</th>
                    <th scope="col" className="sticky top-0 bg-gray-50 px-3 py-2 font-medium">Status</th>
                    <th scope="col" className="sticky top-0 bg-gray-50 px-3 py-2"><span className="sr-only">Action</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {shown.map((l) => (
                    <tr key={l.id} aria-label={`Leave ${rangeText(l)}`} className="align-top">
                      <td className="px-3 py-3">
                        <div className="font-medium text-gray-900">{rangeText(l)}</div>
                        <div className="text-xs text-gray-400">Sent {when(l.created_at)}</div>
                      </td>
                      <td className="px-3 py-3 text-gray-700 break-words">
                        {l.reason || "No reason given"}
                        {l.evidence_ref?.trim() && <div className="text-xs text-gray-500">Evidence: {(({ label, url }) => <>{label}{url && <>{label ? " " : ""}<a href={url} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-600 hover:underline">View document</a></>}</>)(evidenceParts(l.evidence_ref))}</div>}
                      </td>
                      <td className="px-3 py-3">
                        <span className={`inline-flex text-xs font-medium px-2.5 py-1 rounded-full border ${STATUS_STYLE[l.status]}`}>
                          {STATUS_LABEL[l.status]}
                        </span>
                        {(l.status === "approved" || l.status === "rejected") && (
                          <div className="mt-1 text-xs text-gray-500">By {l.decided_by_name ?? "Your institution"} on {when(l.decided_at)}</div>
                        )}
                        {l.status === "withdrawn" && l.withdrawn_at && <div className="mt-1 text-xs text-gray-500">Withdrawn {when(l.withdrawn_at)}</div>}
                      </td>
                      <td className="px-3 py-3 text-right">
                        {l.status === "pending" && (confirmingId === l.id ? (
                          <div role="group" aria-label="Confirm withdraw" className="flex items-center justify-end gap-2 whitespace-nowrap text-xs">
                            <span className="text-gray-600">Withdraw?</span>
                            <button onClick={() => void withdraw(l.id)} disabled={busy} className="font-medium text-red-700 hover:underline disabled:opacity-50">Yes</button>
                            <button onClick={() => setConfirmingId(null)} disabled={busy} className="font-medium text-gray-700 hover:underline disabled:opacity-50">No</button>
                          </div>
                        ) : (
                          <button onClick={() => setConfirmingId(l.id)} disabled={busy} className="text-xs font-medium text-blue-700 hover:underline disabled:opacity-50">
                            Withdraw
                          </button>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        </div>
      </div>
    </div>

    </div>
  );
};

export default AttendanceLeaveTab;
