import { ArrowPathIcon, CalendarIcon, ChatBubbleBottomCenterTextIcon, CheckIcon, ChevronDownIcon, ClockIcon, MagnifyingGlassIcon, MinusCircleIcon, PaperClipIcon, UserIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ApiError, apiPost } from "@/shared/api/apiClient";
import Pagination from "@/features/admin/ui/Pagination";
import { dayText, dateTimeText } from "./attendanceDates";
import { evidenceParts } from "@/shared/config/attendanceThreshold";

/* ==============================
   Attendance Leave (PRD v1.2 7.3, ATT-FR-10, section 12 "Leave/correction review")
   Used by college and school admins (POST /api/college-admin|school-admin/attendance-admin). A leave request for a learner is approved or rejected here.
   Approving records the decision only: it does not change any attendance mark and has no credit effect
   (the credit rules wait for Product, D-03 / D-04). The server refuses a decision by the person who asked.
   Nothing is decided on this screen without an explicit confirmation.
   ============================== */

type Institution = "college" | "school";

interface LeaveRequest {
  id: string;
  learner_id: string;
  requested_by: string;
  from_date: string;
  to_date: string;
  reason: string | null;
  evidence_ref: string | null;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  approver_id: string | null;
  decided_at: string | null;
  created_at: string;
}

interface LearnerInfo {
  name: string;
  rollNumber: string | null;
}

// One mark of the learner on a day of the leave (facts as they are today; nothing is calculated from them).
interface LeaveMark {
  id: string;
  date: string;
  subject_name: string | null;
  status: "present" | "absent" | "late" | "excused" | null; // null: the class exists but nobody has marked it yet
  clash: boolean; // marked present or late on a day of leave
}

interface MarksView {
  loading: boolean;
  error: string | null;
  marks: LeaveMark[];
  truncated: boolean;
}

type Filter = "pending" | "approved" | "rejected" | "withdrawn" | "all";

const FILTERS: Array<[Filter, string]> = [
  ["all", "All"],
  ["pending", "Pending"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["withdrawn", "Withdrawn"],
];
const STATUS_LABEL: Record<LeaveRequest["status"], string> = {
  pending: "Pending decision",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};
const STATUS_STYLE: Record<LeaveRequest["status"], string> = {
  pending: "bg-amber-50 text-amber-700 border-amber-200",
  approved: "bg-green-50 text-green-700 border-green-200",
  rejected: "bg-red-50 text-red-700 border-red-200",
  withdrawn: "bg-gray-50 text-gray-600 border-gray-200",
};

const STATUS_ICON: Record<LeaveRequest["status"], typeof CheckIcon> = { pending: ClockIcon, approved: CheckIcon, rejected: XMarkIcon, withdrawn: MinusCircleIcon };

const PAGE_SIZE = 10;
const errorText = (err: unknown, fallback: string) => (err instanceof ApiError && err.message ? err.message : fallback);
const parseDay = (value: string) => new Date(`${String(value).slice(0, 10)}T00:00:00`);
// Both the first and the last day count, so one day of leave has from = to.
const dayCount = (from: string, to: string) => Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / 86400000) + 1;
const rangeText = (l: LeaveRequest) => {
  const days = dayCount(l.from_date, l.to_date);
  const dates = l.from_date === l.to_date ? dayText(l.from_date) : `${dayText(l.from_date)} to ${dayText(l.to_date)}`;
  return `${dates} (${days} ${days === 1 ? "day" : "days"})`;
};
const MARK_TEXT: Record<string, string> = { present: "Present", absent: "Absent", late: "Late", excused: "Excused" };
const isDecided = (l: LeaveRequest) => l.status === "approved" || l.status === "rejected";
const matches = (l: LeaveRequest, filter: Filter) => filter === "all" || l.status === filter;

const AttendanceLeave = ({ institution = "college" }: { institution?: Institution }) => {
  const callApi = useCallback(async <T,>(body: Record<string, unknown>): Promise<T> => {
    const res = await apiPost<{ data: T }>(`/${institution}-admin/attendance-admin`, body);
    return res.data;
  }, [institution]);
  const [leave, setLeave] = useState<LeaveRequest[]>([]);
  const [people, setPeople] = useState<Record<string, string>>({});
  const [learners, setLearners] = useState<Record<string, LearnerInfo>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  // Which cards have their other requests open. Closed until clicked.
  const [openHistory, setOpenHistory] = useState<Record<string, boolean>>({});
  const [page, setPage] = useState(1);
  const listTop = useRef<HTMLDivElement>(null);
  const [deciding, setDeciding] = useState<{ request: LeaveRequest; decision: "approve" | "reject" } | null>(null);
  const [busy, setBusy] = useState(false);
  // Attendance marks on the leave days, per request. Only loaded when the admin clicks the button; undefined = closed.
  const [marksView, setMarksView] = useState<Record<string, MarksView | undefined>>({});

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await callApi<{ leave: LeaveRequest[]; people?: Record<string, string>; learners?: Record<string, LearnerInfo> }>({ action: "list-attendance-leave" });
      setLeave(data.leave ?? []);
      setPeople(data.people ?? {});
      setLearners(data.learners ?? {});
    } catch (err) {
      setLoadError(errorText(err, "Leave requests could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, [callApi]);

  useEffect(() => { void load(); }, [load]);

  const name = (id: string | null) => (id ? people[id] ?? "Unknown" : "");
  const learnerName = (l: LeaveRequest) => learners[l.learner_id]?.name ?? "Learner";
  // The search box narrows what was loaded; the pill counts follow it, as on the other attendance pages.
  const searched = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return leave;
    return leave.filter((l) => [learners[l.learner_id]?.name, learners[l.learner_id]?.rollNumber, l.reason, people[l.requested_by]]
      .some((value) => value?.toLowerCase().includes(needle)));
  }, [leave, learners, people, search]);
  const shown = useMemo(() => searched.filter((l) => matches(l, filter)), [searched, filter]);
  const count = (f: Filter) => searched.filter((l) => matches(l, f)).length;
  // A decision can shorten the list, so the page never points past the end.
  const totalPages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageItems = shown.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const goToPage = (next: number) => { setPage(next); listTop.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }); };
  useEffect(() => { setPage(1); }, [filter, search]);
  // Every other request for the same learner, so the pattern is visible in one place.
  const historyOf = (l: LeaveRequest) => leave
    .filter((other) => other.learner_id === l.learner_id && other.id !== l.id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  const loadMarks = async (l: LeaveRequest) => {
    setMarksView((prev) => ({ ...prev, [l.id]: { loading: true, error: null, marks: [], truncated: false } }));
    try {
      const data = await callApi<{ marks: LeaveMark[]; truncated?: boolean }>({ action: "list-leave-attendance", leaveId: l.id });
      // If the admin closed the panel while it was loading, keep it closed.
      setMarksView((prev) => (prev[l.id] ? { ...prev, [l.id]: { loading: false, error: null, marks: data.marks ?? [], truncated: Boolean(data.truncated) } } : prev));
    } catch (err) {
      setMarksView((prev) => (prev[l.id] ? { ...prev, [l.id]: { loading: false, error: errorText(err, "The attendance for these dates could not be loaded."), marks: [], truncated: false } } : prev));
    }
  };

  const toggleMarks = (l: LeaveRequest) => {
    if (marksView[l.id]) setMarksView((prev) => ({ ...prev, [l.id]: undefined }));
    else void loadMarks(l);
  };

  const confirmDecision = async () => {
    if (!deciding) return;
    const { request, decision } = deciding;
    setBusy(true);
    try {
      await callApi({ action: "decide-attendance-leave", leaveId: request.id, decision });
      toast.success(decision === "approve" ? "Leave approved. Attendance marks were not changed." : "Leave rejected.");
      setDeciding(null);
      await load();
    } catch (err) {
      // The server decides: for example it refuses a decision by the person who asked, or one already decided.
      toast.error(errorText(err, "That did not work. Please try again."));
      setDeciding(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="space-y-6 p-4 sm:p-6 lg:p-8 mx-auto">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 mb-1">Attendance Leave</h1>
          <p className="text-gray-600 text-sm sm:text-base">Review learner leave requests. Approving records the decision without changing attendance marks.</p>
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
              <label htmlFor="leave-search" className="sr-only">Search leave requests</label>
              <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" aria-hidden="true" />
              <input
                id="leave-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search learner, roll number, reason or requester"
                className="h-10 w-full rounded-lg border border-gray-300 pl-9 pr-3 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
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
                <ArrowPathIcon className="h-4 w-4 animate-spin" /> Loading leave requests...
              </div>
            ) : shown.length === 0 ? (
              !loadError && (
                <div className="text-center py-12 text-sm text-gray-500">
                  {search.trim() && leave.length > 0 ? "No requests match your search." : filter === "pending" ? "No pending leave requests." : leave.length === 0 ? "No leave requests yet." : "No requests in this view."}
                </div>
              )
            ) : (
              <div className="grid gap-4 sm:gap-6">
                {pageItems.map((l) => {
                  const history = historyOf(l);
                  const roll = learners[l.learner_id]?.rollNumber;
                  const StatusIcon = STATUS_ICON[l.status];
                  const evidence = l.evidence_ref?.trim() ? evidenceParts(l.evidence_ref) : null;
                  return (
                    <article key={l.id} aria-label={`Leave for ${learnerName(l)}`} className="bg-white border border-gray-200 rounded-xl p-4 sm:px-5 sm:py-4">
                      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-3">
                        <div>
                          <h2 className="font-bold text-gray-900 text-base sm:text-lg">{learnerName(l)}</h2>
                          <p className="text-sm text-gray-600">
                            {[roll ? `Roll no. ${roll}` : null, rangeText(l)].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                        <span className={`inline-flex items-center gap-1.5 self-start text-xs font-medium px-3 py-1.5 rounded-full border ${STATUS_STYLE[l.status]}`}>
                          <StatusIcon aria-hidden="true" className="h-3.5 w-3.5" />
                          {STATUS_LABEL[l.status]}
                        </span>
                      </div>

                      <dl className="space-y-1 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
                        <div className="flex items-start gap-2">
                          <ChatBubbleBottomCenterTextIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                          <div className="min-w-0 break-words"><dt className="inline text-gray-500">Reason: </dt><dd className="inline text-gray-900">{l.reason || "No reason given"}</dd></div>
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
                          <div className="min-w-0 break-words"><dt className="inline text-gray-500">Requested by: </dt><dd className="inline text-gray-900"><strong className="font-semibold">{name(l.requested_by)}</strong> on {dateTimeText(l.created_at)}</dd></div>
                        </div>
                        {isDecided(l) && (
                          <div className="flex items-start gap-2">
                            <StatusIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                            <div className="min-w-0 break-words">
                              <dt className="inline text-gray-500">{l.status === "rejected" ? "Rejected by: " : "Approved by: "}</dt>
                              <dd className="inline text-gray-900">{name(l.approver_id)} on {dateTimeText(l.decided_at)}</dd>
                            </div>
                          </div>
                        )}
                      </dl>

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => toggleMarks(l)}
                          aria-expanded={Boolean(marksView[l.id])}
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-900 hover:underline"
                        >
                          <CalendarIcon aria-hidden="true" className="h-4 w-4" />
                          {marksView[l.id] ? "Hide attendance for these dates" : "See attendance for these dates"}
                        </button>
                        {l.status === "pending" && (
                          <div className="ml-auto flex items-center gap-2">
                            <button
                              onClick={() => setDeciding({ request: l, decision: "reject" })}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100"
                            >
                              <XMarkIcon aria-hidden="true" className="h-4 w-4" />
                              Reject
                            </button>
                            <button
                              onClick={() => setDeciding({ request: l, decision: "approve" })}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-green-600 border border-green-600 rounded-lg hover:bg-green-700"
                            >
                              <CheckIcon aria-hidden="true" className="h-4 w-4" />
                              Approve
                            </button>
                          </div>
                        )}
                      </div>

                      {marksView[l.id] && (() => {
                        const view = marksView[l.id] as MarksView;
                        const byDay = new Map<string, LeaveMark[]>();
                        for (const m of view.marks) byDay.set(m.date, [...(byDay.get(m.date) ?? []), m]);
                        const clashes = view.marks.filter((m) => m.clash).length;
                        return (
                          <section aria-label={`Attendance for ${learnerName(l)}`} className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm">
                            {view.loading ? (
                              <div className="flex items-center gap-2 text-gray-500"><ArrowPathIcon className="h-4 w-4 animate-spin" /> Loading attendance...</div>
                            ) : view.error ? (
                              <div role="alert" className="flex items-center justify-between gap-3 text-red-700">
                                <span>{view.error}</span>
                                <button type="button" onClick={() => void loadMarks(l)} className="font-medium underline">Try again</button>
                              </div>
                            ) : view.marks.length === 0 ? (
                              <p className="text-gray-600">No attendance has been marked for these dates yet.</p>
                            ) : (
                              <>
                                <p className={`mb-2 font-medium ${clashes > 0 ? "text-amber-800" : "text-gray-700"}`}>
                                  {clashes > 0
                                    ? `${clashes} ${clashes === 1 ? "mark clashes" : "marks clash"} with this leave: the learner was marked present or late on a day of leave.`
                                    : "No mark clashes with this leave."}
                                </p>
                                <ul className="space-y-2">
                                  {[...byDay.entries()].map(([day, marks]) => (
                                    <li key={day}>
                                      <p className="text-xs font-semibold text-gray-500">{dayText(day)}</p>
                                      <ul className="mt-1 space-y-1">
                                        {marks.map((m) => (
                                          <li key={m.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-1 ${m.clash ? "border border-amber-300 bg-amber-50" : "bg-white border border-gray-200"}`}>
                                            <span className="text-gray-900">{m.subject_name || "Class"}</span>
                                            <span className={m.clash ? "font-medium text-amber-800" : "text-gray-600"}>
                                              {m.status ? (m.clash ? `Marked ${MARK_TEXT[m.status]} on a leave day` : MARK_TEXT[m.status]) : "Not marked yet"}
                                            </span>
                                          </li>
                                        ))}
                                      </ul>
                                    </li>
                                  ))}
                                </ul>
                                {view.truncated && <p className="mt-2 text-xs text-gray-500">Only the first marks are shown because the leave covers many classes.</p>}
                              </>
                            )}
                          </section>
                        );
                      })()}

                      <div className="-mx-4 -mb-4 mt-3 rounded-b-xl border-t border-gray-200 bg-gray-50 sm:-mx-5">
                        <button
                          type="button"
                          onClick={() => setOpenHistory((prev) => ({ ...prev, [l.id]: !prev[l.id] }))}
                          aria-expanded={Boolean(openHistory[l.id])}
                          disabled={history.length === 0}
                          className="flex w-full items-center justify-between gap-2 px-4 py-2 text-left text-xs font-medium text-gray-600 enabled:hover:text-gray-900 disabled:cursor-default disabled:text-gray-400 sm:px-5"
                        >
                          <span><span aria-hidden="true">{openHistory[l.id] ? "▾" : "▸"}</span> Other leave requests for this learner ({history.length})</span>
                          <ChevronDownIcon aria-hidden="true" className={`h-4 w-4 transition-transform ${openHistory[l.id] ? "rotate-180" : ""}`} />
                        </button>
                        {openHistory[l.id] && (
                          <ul className="space-y-1 px-4 pb-3 text-xs text-gray-600 sm:px-5">
                            {history.map((h) => (
                              <li key={h.id}>
                                {rangeText(h)}: {STATUS_LABEL[h.status]}
                                {" "}(requested {dateTimeText(h.created_at)}{isDecided(h) ? `, decided ${dateTimeText(h.decided_at)} by ${name(h.approver_id)}` : ""})
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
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
                {deciding.decision === "approve" ? "Approve this leave?" : "Reject this leave?"}
              </h2>
              <p className="mt-2 text-sm text-gray-600">
                {learnerName(deciding.request)}: {rangeText(deciding.request)}.
              </p>
              <p className="mt-2 text-sm text-gray-600">
                The decision is recorded. Attendance marks are not changed.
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

export default AttendanceLeave;
