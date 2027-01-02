import {
  ArrowPathIcon,
  CalendarIcon,
  CheckCircleIcon,
  ClockIcon,
  PaperAirplaneIcon,
  PencilSquareIcon,
  PlusCircleIcon,
  TrashIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { useCallback, useEffect, useState } from "react";
import { SHOW_OPTIONAL_RULES, SHOW_UNBUILT_UNITS } from "./attendancePolicyFlags";
import toast from "react-hot-toast";
import { ApiError, apiPost } from "@/shared/api/apiClient";
import { dayText } from "./attendanceDates";

/* ==============================
   Attendance Policy Master (PRD v1.2 FR-01)
   Used by college and school admins: POST /api/{college|school}-admin/attendance-policy. Nothing is assumed: no percentage, no lock rule and
   no unit is filled in for the admin. The institution comes from the login, never from this screen.
   ============================== */

type Institution = "college" | "school";

type PolicyState = "draft" | "in_review" | "approved" | "retired";
type StateFilter = "all" | PolicyState;

interface AttendancePolicy {
  id: string;
  scope_level: string;
  scope_ref_id: string | null;
  scope_ref_text: string | null;
  effective_from: string;
  effective_to: string | null;
  timezone: string | null;
  attendance_unit: "period" | "daily" | "am_pm" | null;
  status_rules: Record<string, unknown> | null;
  lock_rules: Record<string, unknown> | null;
  state: PolicyState;
  created_by: string;
  approved_by: string | null;
  approved_at: string | null;
}

interface FormValues {
  effectiveFrom: string;
  effectiveTo: string;
  timezone: string;
  attendanceUnit: "" | "period" | "daily" | "am_pm";
  // Optional rule values, kept as text so an empty box means "not decided".
  minimumPercent: string;
  lateAfterMinutes: string;
  markingWindowDays: string;
}

const EMPTY_FORM: FormValues = {
  effectiveFrom: "", effectiveTo: "", timezone: "", attendanceUnit: "",
  minimumPercent: "", lateAfterMinutes: "", markingWindowDays: "",
};

const ruleText = (rules: Record<string, unknown> | null, key: string) => {
  const value = rules?.[key];
  return typeof value === "number" ? String(value) : "";
};
const ruleNumber = (text: string): number | null => (text.trim() === "" ? null : Number(text));
// Puts the values this screen shows into the stored rules. Keys it does not show or know are kept as they are.
// "Mark absent after" (auto_absent_after_minutes) is deliberately not on the form: PRD 7.1 says an unmarked learner is
// never automatically present or absent, and 7.3 approves no auto-absence delay. A value already saved stays untouched.
const mergeRules = (stored: Record<string, unknown> | null, changes: Record<string, number | null>) => {
  const out: Record<string, unknown> = { ...(stored ?? {}) };
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete out[key]; else out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
};

const STATE_LABEL: Record<PolicyState, string> = {
  draft: "Draft",
  in_review: "In review",
  approved: "Approved",
  retired: "Retired",
};
const STATE_STYLE: Record<PolicyState, string> = {
  draft: "bg-gray-100 text-gray-700 border-gray-200",
  in_review: "bg-amber-50 text-amber-700 border-amber-200",
  approved: "bg-green-50 text-green-700 border-green-200",
  retired: "bg-red-50 text-red-700 border-red-200",
};
const UNIT_LABEL: Record<string, string> = { period: "Per period", daily: "Per day", am_pm: "Morning / afternoon" };
const UNIT_REQUIRED = "Choose how attendance is counted before publishing.";
// A unit saved earlier that cannot be marked yet. It is still shown, but cannot be picked or published.
const isUnbuiltUnit = (unit: string | null) => !SHOW_UNBUILT_UNITS && (unit === "daily" || unit === "am_pm");
const unbuiltMessage = (unit: string) => `"${UNIT_LABEL[unit]}" attendance is not available yet, so it cannot be published.`;

/** The API answers { success, data }. A failed call throws an ApiError whose message is already plain English. */
async function callPolicyApi<T>(institution: Institution, body: Record<string, unknown>): Promise<T> {
  const res = await apiPost<{ data: T }>(`/${institution}-admin/attendance-policy`, body);
  return res.data;
}
const errorText = (err: unknown, fallback: string) => (err instanceof ApiError && err.message ? err.message : fallback);

// PRD 7.1: a more specific level overrides a less specific one (offering, then cohort or program, then institution).
const LEVEL_LABEL: Record<string, string> = { institution: "Institution default", cohort: "Program or cohort", offering: "Offering (subject or class)" };
const LEVEL_STYLE: Record<string, string> = {
  institution: "bg-slate-50 text-slate-700 border-slate-200",
  cohort: "bg-violet-50 text-violet-700 border-violet-200",
  offering: "bg-sky-50 text-sky-700 border-sky-200",
};
const levelLabel = (level: string) => LEVEL_LABEL[level] ?? level;
const scopeLabel = (p: AttendancePolicy, institution: Institution) => {
  if (p.scope_level === "institution") return `Whole ${institution}`;
  const target = p.scope_ref_text ?? p.scope_ref_id;
  return target ? `${levelLabel(p.scope_level)}: ${target}` : levelLabel(p.scope_level);
};
const dateText = (value: string | null) => dayText(value) || "no end date";

/* ==============================
   MODAL WRAPPER
   ============================== */
const ModalWrapper = ({
  title,
  subtitle,
  children,
  isOpen,
  onClose,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  isOpen: boolean;
  onClose: () => void;
}) => {
  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm transition-opacity" onClick={onClose} />
        <div className="relative w-full max-w-2xl transform overflow-hidden rounded-2xl bg-white shadow-2xl transition-all">
          <div className="flex items-start justify-between border-b border-gray-100 px-6 py-5">
            <div className="flex-1">
              <h2 className="text-xl font-semibold text-gray-900">{title}</h2>
              {subtitle && <p className="mt-1 text-sm text-gray-500">{subtitle}</p>}
            </div>
            <button onClick={onClose} className="ml-4 rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors">
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>
          <div className="p-6 max-h-[calc(100vh-200px)] overflow-y-auto">{children}</div>
        </div>
      </div>
    </div>
  );
};

/* ==============================
   STATS CARD
   ============================== */
const StatsCard = ({ label, value, icon: Icon, color }: {
  label: string;
  value: number;
  icon: React.ComponentType<{ className?: string }>;
  color: "blue" | "gray" | "amber" | "green";
}) => {
  const colors = {
    blue: "bg-blue-50 text-blue-600 border-blue-200",
    gray: "bg-gray-50 text-gray-600 border-gray-200",
    amber: "bg-amber-50 text-amber-600 border-amber-200",
    green: "bg-green-50 text-green-600 border-green-200",
  };
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-5 shadow-sm">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">{label}</p>
          <p className="text-2xl font-bold text-gray-900">{value}</p>
        </div>
        <div className={`p-3 rounded-xl border ${colors[color]}`}>
          <Icon className="h-6 w-6" />
        </div>
      </div>
    </div>
  );
};

/* ==============================
   POLICY FORM (create a draft, or edit a draft)
   ============================== */
const PolicyModal = ({ institution, isOpen, policy, onClose, onSaved }: {
  institution: Institution;
  isOpen: boolean;
  policy: AttendancePolicy | null;
  onClose: () => void;
  onSaved: () => void;
}) => {
  const [form, setForm] = useState<FormValues>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setProblem(null);
    setForm(policy ? {
      effectiveFrom: policy.effective_from,
      effectiveTo: policy.effective_to ?? "",
      timezone: policy.timezone ?? "",
      attendanceUnit: policy.attendance_unit ?? "",
      minimumPercent: ruleText(policy.status_rules, "minimum_attendance_percent"),
      lateAfterMinutes: ruleText(policy.status_rules, "late_after_minutes"),
      markingWindowDays: ruleText(policy.lock_rules, "marking_window_days"),
    } : EMPTY_FORM);
  }, [isOpen, policy]);

  const handleSubmit = async (publish = false) => {
    if (!form.effectiveFrom) return setProblem("Choose the date this policy starts.");
    if (form.effectiveTo && form.effectiveTo < form.effectiveFrom) return setProblem("The end date cannot be before the start date.");
    if (publish && !form.attendanceUnit) return setProblem(UNIT_REQUIRED);
    if (publish && isUnbuiltUnit(form.attendanceUnit)) return setProblem(`${unbuiltMessage(form.attendanceUnit)} Choose per period.`);
    // A saved "mark absent after" value is no longer shown, but the server still requires it to be later than "Late after".
    const keptAbsent = policy?.status_rules?.["auto_absent_after_minutes"];
    const lateAfter = ruleNumber(form.lateAfterMinutes);
    if (SHOW_OPTIONAL_RULES && typeof keptAbsent === "number" && lateAfter !== null && lateAfter >= keptAbsent) {
      return setProblem(`This draft still holds a saved "mark absent after" value of ${keptAbsent} minutes that is not shown on this form. Late after must be less than ${keptAbsent}, or leave it empty.`);
    }

    setSubmitting(true);
    setProblem(null);
    try {
      const saved = await callPolicyApi<{ policy: AttendancePolicy }>(institution, {
        action: "save-attendance-policy",
        policyId: policy?.id,
        // A new policy covers the whole institution. An existing one keeps the target it already has.
        scopeLevel: policy?.scope_level ?? "institution",
        scopeRefId: policy?.scope_ref_id ?? null,
        scopeRefText: policy?.scope_ref_text ?? null,
        effectiveFrom: form.effectiveFrom,
        effectiveTo: form.effectiveTo || null,
        timezone: form.timezone.trim() || null,
        attendanceUnit: form.attendanceUnit || null,
        // The optional rules are hidden for now (attendancePolicyFlags.ts): stored rules are sent back exactly as they are.
        // When shown, an empty box removes that value and other stored rules are sent back unchanged.
        rules: SHOW_OPTIONAL_RULES
          ? {
            status_rules: mergeRules(policy?.status_rules ?? null, {
              minimum_attendance_percent: ruleNumber(form.minimumPercent),
              late_after_minutes: ruleNumber(form.lateAfterMinutes),
            }),
            lock_rules: mergeRules(policy?.lock_rules ?? null, { marking_window_days: ruleNumber(form.markingWindowDays) }),
          }
          : { status_rules: policy?.status_rules ?? null, lock_rules: policy?.lock_rules ?? null },
      });
      if (publish) {
        // Save first, then publish. If publishing is refused (for example an overlap), the draft is kept.
        try {
          await callPolicyApi(institution, { action: "publish-attendance-policy", policyId: saved.policy.id });
          toast.success("Policy published");
        } catch (err) {
          toast.error(`Saved as a draft, but not published: ${errorText(err, "please try again.")}`);
        }
      } else {
        toast.success(policy ? "Draft updated" : "Draft saved");
      }
      onSaved();
      onClose();
    } catch (err) {
      setProblem(errorText(err, "The policy could not be saved. Please try again."));
    } finally {
      setSubmitting(false);
    }
  };

  const input = "w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20";

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={onClose}
      title={policy ? "Edit draft policy" : "New attendance policy"}
      subtitle="Save it as a draft to finish later, or publish it so it applies from the start date."
    >
      <div className="space-y-5">
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-sm text-blue-900">
          <span className="font-semibold">Applies to: </span>
          {policy ? scopeLabel(policy, institution) : `Whole ${institution}`}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Starts on <span className="text-red-500">*</span></label>
            <input type="date" value={form.effectiveFrom} onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} className={input} />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Ends on</label>
            <input type="date" value={form.effectiveTo} onChange={(e) => setForm({ ...form, effectiveTo: e.target.value })} className={input} />
            <p className="text-xs text-gray-500 mt-1">Leave empty for no end date.</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">How attendance is counted</label>
            <select value={form.attendanceUnit} onChange={(e) => setForm({ ...form, attendanceUnit: e.target.value as FormValues["attendanceUnit"] })} className={input}>
              <option value="">Not set</option>
              <option value="period">Per period</option>
              {SHOW_UNBUILT_UNITS && <option value="daily">Per day</option>}
              {SHOW_UNBUILT_UNITS && <option value="am_pm">Morning / afternoon</option>}
              {policy?.attendance_unit && isUnbuiltUnit(policy.attendance_unit) && (
                <option value={policy.attendance_unit} disabled>{UNIT_LABEL[policy.attendance_unit]} (not available yet)</option>
              )}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Time zone</label>
            <input value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} className={input} placeholder="e.g. Asia/Kolkata" />
            <p className="text-xs text-gray-500 mt-1">Decides what “today” means when attendance is marked. Empty means India time (Asia/Kolkata).</p>
          </div>
        </div>

        {SHOW_OPTIONAL_RULES && (
          <div>
            <p className="text-sm font-medium text-gray-700">Optional rules</p>
            <p className="text-xs text-gray-500 mt-1 mb-3">
              Leave a box empty if it is not decided. Nothing is assumed. These are saved with the policy, but attendance is not calculated from them yet.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="rule-min" className="block text-sm font-medium text-gray-700 mb-2">Minimum attendance (%)</label>
                <input id="rule-min" type="number" min={0} max={100} step="any" value={form.minimumPercent} onChange={(e) => setForm({ ...form, minimumPercent: e.target.value })} className={input} />
              </div>
              <div>
                <label htmlFor="rule-window" className="block text-sm font-medium text-gray-700 mb-2">Marking allowed for (days after the class)</label>
                <input id="rule-window" type="number" min={0} max={365} step={1} value={form.markingWindowDays} onChange={(e) => setForm({ ...form, markingWindowDays: e.target.value })} className={input} />
              </div>
              <div>
                <label htmlFor="rule-late" className="block text-sm font-medium text-gray-700 mb-2">Late after (minutes)</label>
                <input id="rule-late" type="number" min={0} max={1440} step={1} value={form.lateAfterMinutes} onChange={(e) => setForm({ ...form, lateAfterMinutes: e.target.value })} className={input} />
              </div>
            </div>
          </div>
        )}

        {problem && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{problem}</div>}

        <div className="flex justify-end gap-3 border-t border-gray-100 pt-4">
          <button onClick={onClose} disabled={submitting} className="px-4 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-50 disabled:opacity-50">
            Cancel
          </button>
          <button onClick={() => void handleSubmit(false)} disabled={submitting} className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-xl hover:bg-blue-100 disabled:opacity-50">
            {policy ? "Save changes" : "Save draft"}
          </button>
          <button onClick={() => void handleSubmit(true)} disabled={submitting} className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 rounded-xl hover:bg-blue-700 disabled:opacity-50">
            {submitting && <ArrowPathIcon className="h-4 w-4 animate-spin" />}
            Save &amp; publish
          </button>
        </div>
      </div>
    </ModalWrapper>
  );
};

/* ==============================
   MAIN SCREEN
   ============================== */
const AttendancePolicyMaster = ({ institution = "college" }: { institution?: Institution }) => {
  const [policies, setPolicies] = useState<AttendancePolicy[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<StateFilter>("all");
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<AttendancePolicy | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<AttendancePolicy | null>(null);
  const [deleting, setDeleting] = useState<AttendancePolicy | null>(null);
  const [ending, setEnding] = useState<AttendancePolicy | null>(null);
  const [endDate, setEndDate] = useState("");
  const [endProblem, setEndProblem] = useState<string | null>(null);
  const [endBusy, setEndBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await callPolicyApi<{ policies: AttendancePolicy[] }>(institution, { action: "list-attendance-policies" });
      setPolicies(data.policies ?? []);
    } catch (err) {
      setLoadError(errorText(err, "Attendance policies could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, [institution]);

  useEffect(() => { void load(); }, [load]);

  const act = async (policy: AttendancePolicy, action: string, done: string) => {
    setBusyId(policy.id);
    try {
      await callPolicyApi(institution, { action, policyId: policy.id });
      toast.success(done);
      await load();
    } catch (err) {
      // The server decides: for example it refuses approval by the person who created the policy.
      toast.error(errorText(err, "That did not work. Please try again."));
    } finally {
      setBusyId(null);
    }
  };

  // Asks inside the page (not the browser's own alert box) before publishing.
  const publish = (policy: AttendancePolicy) => {
    if (!policy.attendance_unit) {
      toast.error(`${UNIT_REQUIRED} Use Edit draft.`);
      return;
    }
    if (isUnbuiltUnit(policy.attendance_unit)) {
      toast.error(unbuiltMessage(policy.attendance_unit));
      return;
    }
    setConfirming(policy);
  };
  const confirmPublish = () => {
    const policy = confirming;
    setConfirming(null);
    if (policy) void act(policy, "publish-attendance-policy", "Policy published");
  };

  // Only a draft can be deleted. The server refuses anything else.
  const confirmDelete = () => {
    const policy = deleting;
    setDeleting(null);
    if (policy) void act(policy, "delete-attendance-policy", "Draft deleted");
  };

  // The only change allowed on a published policy: bring its end date forward.
  const openEnd = (policy: AttendancePolicy) => { setEnding(policy); setEndDate(""); setEndProblem(null); };
  const saveEnd = async () => {
    if (!ending) return;
    if (!endDate) return setEndProblem("Choose the new end date.");
    if (endDate < ending.effective_from) return setEndProblem("The end date cannot be before the policy starts.");
    if (ending.effective_to && endDate >= ending.effective_to) return setEndProblem("Choose a date earlier than the current end date.");
    setEndBusy(true);
    setEndProblem(null);
    try {
      await callPolicyApi(institution, { action: "end-attendance-policy", policyId: ending.id, endDate });
      toast.success("End date saved");
      setEnding(null);
      await load();
    } catch (err) {
      setEndProblem(errorText(err, "The end date could not be saved. Please try again."));
    } finally {
      setEndBusy(false);
    }
  };

  const count = (state: PolicyState) => policies.filter((p) => p.state === state).length;
  const shown = filter === "all" ? policies : policies.filter((p) => p.state === filter);

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-center">
          <ArrowPathIcon className="h-8 w-8 animate-spin text-blue-600 mx-auto mb-4" />
          <p className="text-gray-600">Loading attendance policies...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="space-y-6 p-4 sm:p-6 lg:p-8 mx-auto">
        {/* Header */}
        <div>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex-1">
              <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 mb-1">Attendance Policy Master</h1>
              <p className="text-gray-600 text-sm sm:text-base">
                Set {institution} attendance rules. Drafts can be edited; approved policies are locked.
              </p>
            </div>
            <button
              onClick={() => { setEditing(null); setShowModal(true); }}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-blue-600 text-white rounded-xl hover:bg-blue-700 transition-all text-sm font-medium shadow-sm"
            >
              <PlusCircleIcon className="h-4 w-4" />
              New policy
            </button>
          </div>
        </div>

        {loadError && (
          <div role="alert" className="flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <span>{loadError}</span>
            <button onClick={() => { setLoading(true); void load(); }} className="font-medium underline">Try again</button>
          </div>
        )}

        {/* Stats */}
        {/* No "In review" card or filter: the screen only publishes. A policy left in review still shows under All. */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
          <StatsCard label="All policies" value={policies.length} icon={ClockIcon} color="blue" />
          <StatsCard label="Drafts" value={count("draft")} icon={PencilSquareIcon} color="gray" />
          <StatsCard label="Approved" value={count("approved")} icon={CheckCircleIcon} color="green" />
        </div>

        {/* List */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="p-4 sm:p-6 lg:p-8">
            <p className="text-xs text-gray-500 mb-4">
              Only whole-{institution} policies apply when marking attendance.
            </p>
            <div className="flex flex-wrap gap-2 mb-6">
              {([["all", "All"], ["draft", "Drafts"], ["approved", "Approved"]] as [StateFilter, string][]).map(([value, label]) => (
                <button
                  key={value}
                  onClick={() => setFilter(value)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-full border transition-colors ${
                    filter === value ? "bg-blue-600 text-white border-blue-600" : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                  }`}
                >
                  {label} ({value === "all" ? policies.length : count(value)})
                </button>
              ))}
            </div>

            {shown.length === 0 ? (
              <div className="text-center py-12 text-sm text-gray-500">
                {policies.length === 0 ? "No attendance policy has been set up yet. Until one is approved, no attendance rule applies." : "No policies in this view."}
              </div>
            ) : (
              <div className="grid gap-4 sm:gap-6">
                {shown.map((policy) => {
                  const busy = busyId === policy.id;
                  return (
                    <div key={policy.id} className="bg-white border border-gray-200 rounded-xl p-4 sm:p-6 hover:shadow-lg transition-all hover:border-blue-200">
                      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 mb-4">
                        <div className="flex-1">
                          <div className="flex items-center gap-3 mb-1">
                            <ClockIcon className="h-5 w-5 text-blue-600" />
                            <h3 className="font-bold text-gray-900 text-base sm:text-lg">{scopeLabel(policy, institution)}</h3>
                            <span className={`inline-flex items-center text-xs font-medium px-2 py-0.5 rounded-full border ${LEVEL_STYLE[policy.scope_level] ?? LEVEL_STYLE.institution}`}>
                              {levelLabel(policy.scope_level)}
                            </span>
                          </div>
                          <p className="text-sm text-gray-600">
                            {dateText(policy.effective_from)} – {dateText(policy.effective_to)}
                          </p>
                        </div>
                        <span className={`inline-flex items-center text-xs font-medium px-3 py-1.5 rounded-full border ${STATE_STYLE[policy.state]}`}>
                          {STATE_LABEL[policy.state]}
                        </span>
                      </div>

                      <div className={`grid grid-cols-1 gap-3 mb-4 text-sm ${SHOW_OPTIONAL_RULES ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
                        <div className="bg-gray-50 border border-gray-200 rounded-lg p-3">
                          <p className="text-xs text-gray-500">Counted</p>
                          <p className="font-medium text-gray-900">{policy.attendance_unit ? UNIT_LABEL[policy.attendance_unit] : "Not set"}</p>
                        </div>
                        <div className="bg-gray-50 border border-gray-200 rounded-lg p-3">
                          <p className="text-xs text-gray-500">Time zone</p>
                          <p className="font-medium text-gray-900">{policy.timezone ?? "India time (default)"}</p>
                        </div>
                        {SHOW_OPTIONAL_RULES && (
                          <div className="bg-gray-50 border border-gray-200 rounded-lg p-3">
                            <p className="text-xs text-gray-500">Rules</p>
                            <p className="font-medium text-gray-900">
                              {policy.status_rules || policy.lock_rules ? "Set" : "None set"}
                            </p>
                          </div>
                        )}
                      </div>

                      {policy.state === "approved" && policy.approved_at && (
                        <p className="text-xs text-gray-500 mb-3">Approved on {dayText(policy.approved_at)}</p>
                      )}

                      {policy.state !== "approved" && (
                      <div className="flex items-center gap-2">
                        {policy.state === "draft" && (
                          <>
                            <button
                              onClick={() => { setEditing(policy); setShowModal(true); }}
                              disabled={busy}
                              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 disabled:opacity-50"
                            >
                              <PencilSquareIcon className="h-3.5 w-3.5" />
                              Edit draft
                            </button>
                            <button
                              onClick={() => publish(policy)}
                              disabled={busy}
                              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 disabled:opacity-50"
                            >
                              <PaperAirplaneIcon className="h-3.5 w-3.5" />
                              Publish
                            </button>
                            <button
                              onClick={() => setDeleting(policy)}
                              disabled={busy}
                              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-50"
                            >
                              <TrashIcon className="h-3.5 w-3.5" />
                              Delete
                            </button>
                          </>
                        )}
                        {policy.state === "in_review" && (
                          <button
                            onClick={() => publish(policy)}
                            disabled={busy}
                            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-green-700 bg-green-50 border border-green-200 rounded-lg hover:bg-green-100 disabled:opacity-50"
                          >
                            <CheckCircleIcon className="h-3.5 w-3.5" />
                            Publish
                          </button>
                        )}
                      </div>
                      )}

                      {policy.state === "approved" && (
                        <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="flex items-center gap-2 text-sm font-medium text-gray-900">
                              <CalendarIcon className="h-4 w-4 text-gray-500" />
                              {policy.effective_to ? `End date: ${dayText(policy.effective_to)}` : "No end date"}
                            </p>
                            {ending?.id !== policy.id && (
                              <button
                                onClick={() => openEnd(policy)}
                                disabled={endBusy}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                              >
                                <PencilSquareIcon className="h-3.5 w-3.5" />
                                {policy.effective_to ? "Change end date" : "Set end date"}
                              </button>
                            )}
                          </div>
                          {ending?.id === policy.id && (
                            <div role="group" aria-label="Change the end date" className="mt-3 border-t border-gray-200 pt-3">
                              <div className="flex flex-wrap items-end gap-2">
                                <div>
                                  <label htmlFor="end-date" className="block text-xs font-medium text-gray-700 mb-1">New end date</label>
                                  <input
                                    id="end-date" type="date" value={endDate} min={policy.effective_from}
                                    onChange={(e) => setEndDate(e.target.value)}
                                    className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                                  />
                                </div>
                                <button onClick={() => void saveEnd()} disabled={endBusy} className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                                  Save
                                </button>
                                <button onClick={() => setEnding(null)} disabled={endBusy} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                                  Cancel
                                </button>
                              </div>
                              <p className="mt-2 text-xs text-gray-500">
                                The end date can only be brought forward, and not before the last day this policy was used for attendance.
                              </p>
                              {endProblem && <div role="alert" className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{endProblem}</div>}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {confirming && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm" onClick={() => setConfirming(null)} />
            <div role="dialog" aria-modal="true" aria-labelledby="publish-title" className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
              <h2 id="publish-title" className="text-lg font-semibold text-gray-900">Publish this policy?</h2>
              <p className="mt-2 text-sm text-gray-600">
                {scopeLabel(confirming, institution)}: {dateText(confirming.effective_from)} – {dateText(confirming.effective_to)}.
              </p>
              <p className="mt-2 text-sm text-gray-600">Once published it can no longer be edited.</p>
              <div className="mt-6 flex justify-end gap-3">
                <button onClick={() => setConfirming(null)} className="px-4 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-50">
                  Cancel
                </button>
                <button onClick={confirmPublish} className="px-4 py-2.5 text-sm font-medium text-white bg-blue-600 rounded-xl hover:bg-blue-700">
                  Yes, publish
                </button>
              </div>
            </div>
          </div>
        )}

        {deleting && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm" onClick={() => setDeleting(null)} />
            <div role="dialog" aria-modal="true" aria-labelledby="delete-title" className="relative w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
              <h2 id="delete-title" className="text-lg font-semibold text-gray-900">Delete this draft?</h2>
              <p className="mt-2 text-sm text-gray-600">
                {scopeLabel(deleting, institution)}: {dateText(deleting.effective_from)} – {dateText(deleting.effective_to)}.
              </p>
              <p className="mt-2 text-sm text-gray-600">The draft will be removed and cannot be brought back. Published policies are never deleted.</p>
              <div className="mt-6 flex justify-end gap-3">
                <button onClick={() => setDeleting(null)} className="px-4 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-50">
                  Cancel
                </button>
                <button onClick={confirmDelete} className="px-4 py-2.5 text-sm font-medium text-white bg-red-600 rounded-xl hover:bg-red-700">
                  Yes, delete
                </button>
              </div>
            </div>
          </div>
        )}

        <PolicyModal institution={institution}
          isOpen={showModal}
          policy={editing}
          onClose={() => { setShowModal(false); setEditing(null); }}
          onSaved={() => void load()}
        />
      </div>
    </div>
  );
};

export default AttendancePolicyMaster;
