import { useState, useCallback } from "react";
import { apiPost } from '@/shared/api/apiClient';
import toast from "react-hot-toast";
import { EventRegistration, CollegeEvent } from '@/features/learner-profile/model';
import { collegeEventRegistrationsService } from "@/features/college-admin";

/** Registrations shown per page in the Registrations tab. */
export const REGISTRATIONS_PAGE_SIZE = 20;
/** Rows per request when exporting (Supabase max_rows). */
const EXPORT_PAGE_SIZE = 1000;

interface RegistrationPage {
  registrations: EventRegistration[];
  total: number;
}

async function fetchRegistrationPage(eventId: string, page: number, pageSize: number): Promise<RegistrationPage> {
  const response = await apiPost<{ data?: Partial<RegistrationPage> }>('/college-admin/events', {
    action: 'get-event-registrations',
    event_id: eventId,
    page,
    page_size: pageSize,
  });
  return { registrations: response?.data?.registrations ?? [], total: response?.data?.total ?? 0 };
}

export const useRegistrations = (onCountsChange: () => void) => {
  const [registrations, setRegistrations] = useState<EventRegistration[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);

  const loadRegistrations = useCallback(async (eventId: string, nextPage = 1) => {
    try {
      setLoading(true);
      const result = await fetchRegistrationPage(eventId, nextPage, REGISTRATIONS_PAGE_SIZE);
      const lastPage = Math.max(1, Math.ceil(result.total / REGISTRATIONS_PAGE_SIZE));
      // The page can become empty after a removal; show the last page that still has rows.
      if (result.registrations.length === 0 && nextPage > lastPage) {
        await loadRegistrations(eventId, lastPage);
        return;
      }
      setRegistrations(result.registrations);
      setTotal(result.total);
      setPage(nextPage);
    } catch { toast.error("Failed to load registrations"); }
    finally { setLoading(false); }
  }, []);

  const addRegistration = async (eventId: string, learnerId: string) => {
    try {
      await collegeEventRegistrationsService.createRegistration(eventId, learnerId);
      toast.success("Registered");
      loadRegistrations(eventId);
      onCountsChange();
    } catch (error: unknown) {
      const err = error as { code?: string };
      toast.error(err.code === "23505" ? "Already registered" : "Failed");
    }
  };

  const removeRegistration = async (regId: string, eventId: string) => {
    try {
      await collegeEventRegistrationsService.deleteRegistration(regId);
      // Reload the current page so the next learner moves up and the total stays correct.
      void loadRegistrations(eventId, page);
      onCountsChange();
      toast.success("Removed");
      return true;
    } catch { 
      toast.error("Failed"); 
      return false;
    }
  };


  const markAttendance = async (regId: string, attended: boolean) => {
    try {
      await collegeEventRegistrationsService.updateAttendance(regId, attended);
      setRegistrations((prev) => prev.map((r) => (r.id === regId ? { ...r, attended } : r)));
      toast.success(attended ? "Marked attended" : "Unmarked");
    } catch { toast.error("Failed"); }
  };

  const exportAttendeesCSV = useCallback(async (event: CollegeEvent) => {
    // The list only holds one page, so read every registration for the export.
    const all: EventRegistration[] = [];
    try {
      for (let exportPage = 1; ; exportPage++) {
        const result = await fetchRegistrationPage(event.id, exportPage, EXPORT_PAGE_SIZE);
        all.push(...result.registrations);
        if (result.registrations.length < EXPORT_PAGE_SIZE || all.length >= result.total) break;
      }
    } catch {
      toast.error("Failed to export registrations");
      return;
    }
    if (all.length === 0) {
      toast.error("No registrations to export");
      return;
    }
    const headers = ["Name", "Email", "Registered Date", "Attended"];
    const rows = all.map((r) => [
      r.learner?.name || "",
      r.learner?.email || "",
      new Date(r.registered_at).toLocaleDateString(),
      r.attended ? "Yes" : "No",
    ]);
    const csv = [headers, ...rows].map((row) => row.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${event.title.replace(/\s+/g, "_")}_attendees.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Exported successfully");
  }, []);

  return {
    registrations, loading, page, total,
    totalPages: Math.max(1, Math.ceil(total / REGISTRATIONS_PAGE_SIZE)),
    loadRegistrations, addRegistration, removeRegistration, markAttendance, exportAttendeesCSV,
  };
};
