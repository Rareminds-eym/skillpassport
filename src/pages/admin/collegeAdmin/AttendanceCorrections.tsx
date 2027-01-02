import { ArrowPathIcon, ChatBubbleBottomCenterTextIcon, CheckIcon, ClockIcon, MagnifyingGlassIcon, PaperClipIcon, UserIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ApiError, apiPost } from "@/shared/api/apiClient";
import Pagination from "@/features/admin/ui/Pagination";
import { dayText, dateTimeText } from "./attendanceDates";
import { evidenceParts } from "@/shared/config/attendanceThreshold";

/* ==============================
   Attendance Corrections (PRD v1.2 9.1, ATT-FR-10, section 12 "Leave/correction review")
   Used by college and school admins (POST /api/college-admin|school-admin/attendance-admin). An educator or trainer asks for a change to a submitted mark;
   an admin approves or rejects it here. The server keeps the old value, applies an approved change, and refuses
   a decision by the person who asked. Nothing is decided on this screen without an explicit confirmation.
   ============================== */

type Institution = "college" | "school";

interface Correction {
  id: string;
  college_record_id?: string | null;
  school_record_id?: string | null;
  old_status: string | null;
  new_status: string | null;
  old_decision: string | null;
  new_decision: string | null;
  reason: string;
  evidence_ref: string | null;
  requested_by: string;
  requested_at: string;
  approver_id: string | null;
  decided_at: string | null;
  status: "pending" | "approved" | "rejected" | "applied";
  college_attendance_records?: { learner_id: string; learner_name: string | null; date: string | null; subject_name: string | null } | null;
  // School attendance is daily, so there is no subject.
  attendance_records?: { learner_id: string; learner_name: string | null; date: string | null; subject_name?: string | null } | null;
}

type Filter = "pending" | "approved" | "rejected" | "all";

const FILTERS: Array<[Filter, string]> = [["all", "All"], ["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"]];
const STATUS_NAME: Record<string, string> = { present: "Present", absent: "Absent", late: "Late", excused: "Excused" };
const STATUS_LABEL: Record<Correction["status"], string> = { pending: "Pending decision", approved: "Approved", applied: "Approved and applied", rejected: "Rejected" };
const STATUS_STYLE: Record<Correction["status"], string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  approved: "bg-green-50 text-green-700 border-green-200",
  applied: "bg-green-50 text-green-700 border-green-200",
  rejected: "bg-red-50 text-red-700 border-red-200",
};
const STATUS_ICON: Record<Correction["status"], typeof CheckIcon> = { pending: ClockIcon, approved: CheckIcon, applied: CheckIcon, rejected: XMarkIcon };

const PAGE_SIZE = 10;
const errorText = (err: unknown, fallback: string) => (err instanceof ApiError && err.message ? err.message : fallback);
const statusName = (value: string | null) => (value ? STATUS_NAME[value] ?? value : "not set");
const isDecided = (c: Correction) => c.status !== "pending";
const recordOf = (c: Correction) => c.college_attendance_records ?? c.attendance_records;
const recordIdOf = (c: Correction) => c.school_record_id ?? c.college_record_id;
const matches = (c: Correction, filter: Filter) => {
  if (filter === "all") return true;
  if (filter === "approved") return c.status === "approved" || c.status === "applied";
  return c.status === filter;
};

const AttendanceCorrections = ({ institution = "college" }: { institution?: Institution }) => {
  const callApi = useCallback(async <T,>(body: Record<string, unknown>): Promise<T> => {
    const res = await apiPost<{ data: T }>(`/${institution}-admin/attendance-admin`, body);
    return res.data;
  }, [institution]);
  const [corrections, setCorrections] = useState<Correction[]>([]);
  const [people, setPeople] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const listTop = useRef<HTMLDivElement>(null);
  const [deciding, setDeciding] = useState<{ correction: Correction; decision: "approve" | "reject" } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await callApi<{ corrections: Correction[]; people?: Record<string, string> }>({ action: "list-attendance-corrections" });
      setCorrections(data.corrections ?? []);
      setPeople(data.people ?? {});
    } catch (err) {
      setLoadError(errorText(err, "Correction requests could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, [callApi]);

  useEffect(() => { void load(); }, [load]);

  const name = (id: string | null) => (id ? people[id] ?? "Unknown" : "");
  // The search box narrows what was loaded; the pill counts follow it, as on the Registers page.
  const searched = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return corrections;
    return corrections.filter((c) => {
      const record = recordOf(c);
      return [record?.learner_name, record?.subject_name, c.reason, people[c.requested_by]]
        .some((value) => value?.toLowerCase().includes(needle));
    });
  }, [corrections, people, search]);
  const shown = useMemo(() => searched.filter((c) => matches(c, filter)), [searched, filter]);
  const count = (f: Filter) => searched.filter((c) => matches(c, f)).length;
  // A decision can shorten the list, so the page never points past the end.
  const totalPages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const goToPage = (next: number) => { setPage(next); listTop.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }); };
  useEffect(() => { setPage(1); }, [filter, search]);
  // Every request ever made for the same attendance record, so the history of a record is visible in one place.
  const historyOf = (c: Correction) => corrections
    .filter((other) => recordIdOf(other) === recordIdOf(c) && other.id !== c.id)
    .sort((a, b) => b.requested_at.localeCompare(a.requested_at));

  const confirmDecision = async () => {
    if (!deciding) return;
    const { correction, decision } = deciding;
    setBusy(true);
    try {
      await callApi({ action: "decide-attendance-correction", correctionId: correction.id, decision });
      toast.success(decision === "approve" ? "Correction approved. The attendance record was updated." : "Correction rejected. The attendance record is unchanged.");
      setDeciding(null);
      await load();
    } catch (err) {
      // The server decides: for example it refuses a decision by the person who asked.
      toast.error(errorText(err, "That did not work. Please try again."));
      setDeciding(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="space-y-6 p-4 sm:p-6 lg:p-8 mx-auto">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 mb-1">Attendance Corrections</h1>
          <p className="text-gray-600 text-sm sm:text-base">Review educator requests to change submitted attendance. Original values stay saved.</p>
        </div>

        {loadError && (
          <div role="alert" className="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <span>{loadError}</span>
            <button onClick={() => { setLoading(true); void load(); }} className="font-medium underline">Try again</button>
          </div>
        )}

        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="p-4 sm:p-6 lg:p-8">
            <div className="relative mb-4">
              <label htmlFor="correction-search" className="sr-only">Search correction requests</label>
              <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" aria-hidden="true" />
              <input
                id="correction-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={institution === "school" ? "Search learner, reason or requester" : "Search learner, subject, reason or requester"}
                className="w-full rounded-lg border border-gray-300 pl-9 pr-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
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
                <ArrowPathIcon className="h-4 w-4 animate-spin" /> Loading correction requests...
              </div>
            ) : shown.length === 0 ? (
              !loadError && (
                <div className="text-center py-12 text-sm text-gray-500">
                  {search.trim() && corrections.length > 0 ? "No requests match your search." : filter === "pending" ? "No pending correction requests." : corrections.length === 0 ? "No one has asked for a correction yet." : "No requests in this view."}
                </div>
              )
            ) : (
              <div className="grid gap-4 sm:gap-6">
                {pageItems.map((c) => {
                  const record = recordOf(c);
                  const history = historyOf(c);
                  const StatusIcon = STATUS_ICON[c.status];
                  const evidence = c.evidence_ref?.trim() ? evidenceParts(c.evidence_ref) : null;
                  return (
                    <article key={c.id} aria-label={`Correction for ${record?.learner_name ?? "a learner"}`} className="bg-white border border-gray-200 rounded-xl p-4 sm:px-5 sm:py-4">
                      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-3">
                        <div>
                          <h2 className="font-bold text-gray-900 text-base sm:text-lg">{record?.learner_name ?? "Learner"}</h2>
                          <p className="text-sm text-gray-600">
                            {[record?.subject_name, dayText(record?.date)].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                        <span className={`inline-flex items-center gap-1.5 self-start text-xs font-medium px-3 py-1.5 rounded-full border ${STATUS_STYLE[c.status]}`}>
                          <StatusIcon aria-hidden="true" className="h-3.5 w-3.5" />
                          {STATUS_LABEL[c.status]}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3 text-sm">
                        <div className="bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                          <p className="text-xs text-gray-500">Original value</p>
                          <p className="font-medium text-gray-900">
                            {statusName(c.old_status)}
                            {c.new_decision !== null && <span className="block text-xs text-gray-600">Decision code: {c.old_decision ?? "none"}</span>}
                          </p>
                        </div>
                        <div className="bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                          <p className="text-xs text-blue-600">Proposed value</p>
                          <p className="font-medium text-gray-900">
                            {c.new_status !== null ? statusName(c.new_status) : statusName(c.old_status)}
                            {c.new_decision !== null && <span className="block text-xs text-gray-600">Decision code: {c.new_decision}</span>}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
                        <dl className="min-w-0 space-y-1 text-sm">
                          <div className="flex items-start gap-2">
                            <ChatBubbleBottomCenterTextIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                            <div className="min-w-0 break-words"><dt className="inline text-gray-500">Reason: </dt><dd className="inline text-gray-900">{c.reason}</dd></div>
                          </div>
                          {evidence && (
                            <div className="flex items-start gap-2">
                              <PaperClipIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                              <div className="min-w-0 break-words">
                                <dt className="inline text-gray-500">Evidence: </dt>
                                <dd className="inline-block rounded-full border border-gray-300 bg-white px-2.5 py-0.5 text-xs font-medium text-gray-900">
                                  {evidence.label}
                                  {evidence.url && (
                                    <a href={evidence.url} target="_blank" rel="noopener noreferrer" className={`font-medium text-blue-600 hover:underline ${evidence.label ? "ml-1" : ""}`}>View document</a>
                                  )}
                                </dd>
                              </div>
                            </div>
                          )}
                          <div className="flex items-start gap-2">
                            <UserIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                            <div className="min-w-0 break-words">
                              <dt className="inline text-gray-500">Requested by: </dt>
                              <dd className="inline text-gray-900"><strong className="font-semibold">{name(c.requested_by)}</strong> · {dateTimeText(c.requested_at)}</dd>
                            </div>
                          </div>
                          {isDecided(c) && (
                            <div className="flex items-start gap-2">
                              <StatusIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                              <div className="min-w-0 break-words">
                                <dt className="inline text-gray-500">{c.status === "rejected" ? "Rejected by: " : "Approved by: "}</dt>
                                <dd className="inline text-gray-900">{name(c.approver_id)} · {dateTimeText(c.decided_at)}</dd>
                              </div>
                            </div>
                          )}
                        </dl>

                        {c.status === "pending" && (
                          <div className="flex shrink-0 items-center justify-end gap-2">
                            <button
                              onClick={() => setDeciding({ correction: c, decision: "reject" })}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100"
                            >
                              <XMarkIcon aria-hidden="true" className="h-4 w-4" />
                              Reject
                            </button>
                            <button
                              onClick={() => setDeciding({ correction: c, decision: "approve" })}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-green-600 border border-green-600 rounded-lg hover:bg-green-700"
                            >
                              <CheckIcon aria-hidden="true" className="h-4 w-4" />
                              Approve
                            </button>
                          </div>
                        )}
                      </div>

                      {history.length > 0 && (
                        <div className="mt-3 border-t border-gray-100 pt-3">
                          <p className="flex items-center gap-1.5 text-xs font-medium text-gray-500 mb-2"><ClockIcon className="h-3.5 w-3.5" /> Other requests for this record</p>
                          <ul className="space-y-1 text-xs text-gray-600">
                            {history.map((h) => (
                              <li key={h.id}>
                                {statusName(h.old_status)} to {statusName(h.new_status ?? h.old_status)}: {STATUS_LABEL[h.status]}
                                {" "}(requested {dateTimeText(h.requested_at)}{isDecided(h) ? `, decided ${dateTimeText(h.decided_at)} by ${name(h.approver_id)}` : ""})
                              </li>
                            ))}
                          </ul>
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

        {deciding && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm" onClick={() => !busy && setDeciding(null)} />
            <div role="dialog" aria-modal="true" aria-labelledby="decide-title" className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
              <h2 id="decide-title" className="text-lg font-semibold text-gray-900">
                {deciding.decision === "approve" ? "Approve this correction?" : "Reject this correction?"}
              </h2>
              <p className="mt-2 text-sm text-gray-600">
                {recordOf(deciding.correction)?.learner_name ?? "Learner"}: {statusName(deciding.correction.old_status)} to{" "}
                {statusName(deciding.correction.new_status ?? deciding.correction.old_status)}.
              </p>
              <p className="mt-2 text-sm text-gray-600">
                {deciding.decision === "approve"
                  ? "The attendance record will be changed. The original value is kept in the history."
                  : "The attendance record stays as it is."}
              </p>
              <div className="mt-6 flex justify-end gap-3">
                <button onClick={() => setDeciding(null)} disabled={busy} className="px-4 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-50 disabled:opacity-50">
                  Cancel
                </button>
                <button
                  onClick={() => void confirmDecision()}
                  disabled={busy}
                  className={`px-4 py-2.5 text-sm font-medium text-white rounded-xl disabled:opacity-50 ${deciding.decision === "approve" ? "bg-green-600 hover:bg-green-700" : "bg-red-600 hover:bg-red-700"}`}
                >
                  {deciding.decision === "approve" ? "Yes, approve" : "Yes, reject"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default AttendanceCorrections;
