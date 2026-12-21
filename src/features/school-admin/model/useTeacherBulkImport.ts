import { useMutation, useQuery } from '@tanstack/react-query';
import Papa from 'papaparse';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useAuthStore } from '@/shared/model/authStore';
import { teacherBulkImportService, type TeacherBatchStatus } from '../api/teacherBulkImportService';
import {
  applyExistingConflicts,
  findMissingColumns,
  mapImportedRowNumber,
  MAX_TEACHER_ROWS,
  serializeTeacherRows,
  validateTeacherRecords,
  type TeacherImportRow,
} from '../lib/teacherCsv';

export const MAX_TEACHER_CSV_BYTES = 1024 * 1024;
const POLL_INTERVAL_MS = 2000;

const FINAL_STATES: ReadonlyArray<TeacherBatchStatus['status']> = ['completed', 'failed'];
/** How long to keep waiting for teacher profiles after the logins are created. */
export const PROFILE_SYNC_WAIT_MS = 2 * 60 * 1000;

/** Logins are done but some teacher profiles (Teachers list rows) are not created yet. */
function profilesPending(status: TeacherBatchStatus | undefined): boolean {
  return status?.status === 'completed'
    && status.success_count > 0
    && typeof status.profiles_ready === 'number'
    && status.profiles_ready < status.success_count;
}

/** File -> text; falls back to FileReader where Blob.text() is unavailable (older Safari, jsdom). */
function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('File could not be read'));
    reader.readAsText(file);
  });
}

function readStoredBatch(key: string): string | null {
  try { return sessionStorage.getItem(key); } catch { return null; }
}
function writeStoredBatch(key: string, value: string | null): void {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch { /* Storage unavailable: tracking stays in memory. */ }
}

export function useTeacherBulkImport() {
  const userId = useAuthStore((state) => state.user?.id);
  const storageKey = `teacher-import:${userId ?? 'anonymous'}`;

  const [rows, setRows] = useState<TeacherImportRow[] | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [precheckWarning, setPrecheckWarning] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [batchId, setBatchId] = useState<string | null>(() => readStoredBatch(storageKey));
  // Spreadsheet line of each sent row, so worker row numbers map back to the admin's file.
  const rowsKey = `${storageKey}:rows`;
  const [sentRowNumbers, setSentRowNumbers] = useState<number[] | null>(() => {
    try {
      const parsed: unknown = JSON.parse(readStoredBatch(rowsKey) ?? 'null');
      return Array.isArray(parsed) && parsed.every((n) => typeof n === 'number') ? parsed : null;
    } catch { return null; }
  });

  // When the logins finished but profiles were still pending; used to stop waiting eventually.
  const profileWaitStartedAt = useRef<number | null>(null);
  const stillWaitingForProfiles = (data: TeacherBatchStatus | undefined) => {
    if (!profilesPending(data)) return false;
    if (profileWaitStartedAt.current === null) profileWaitStartedAt.current = Date.now();
    return Date.now() - profileWaitStartedAt.current < PROFILE_SYNC_WAIT_MS;
  };

  const statusQuery = useQuery({
    queryKey: ['teacher-bulk-import', 'status', batchId],
    queryFn: () => teacherBulkImportService.getStatus(batchId as string),
    enabled: Boolean(batchId),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data || !FINAL_STATES.includes(data.status)) return POLL_INTERVAL_MS;
      return stillWaitingForProfiles(data) ? POLL_INTERVAL_MS : false;
    },
    retry: 4,
    retryDelay: POLL_INTERVAL_MS,
  });

  const status = statusQuery.data;
  const isSyncingProfiles = stillWaitingForProfiles(status);
  const isFinished = Boolean(status && FINAL_STATES.includes(status.status)) && !isSyncingProfiles;
  /** Teachers whose profile was still missing when we stopped waiting. */
  const profilesStillPending = isFinished && profilesPending(status)
    ? (status as TeacherBatchStatus).success_count - ((status as TeacherBatchStatus).profiles_ready ?? 0)
    : 0;

  const errorsQuery = useQuery({
    queryKey: ['teacher-bulk-import', 'errors', batchId],
    queryFn: () => teacherBulkImportService.getErrors(batchId as string),
    enabled: Boolean(batchId) && isFinished && (status?.failed_count ?? 0) > 0,
    retry: 2,
  });

  const queueMutation = useMutation({
    mutationFn: ({ csv }: { csv: string; rowNumbers: number[] }) => teacherBulkImportService.queue(csv),
    onSuccess: (id, { rowNumbers }) => {
      writeStoredBatch(storageKey, id);
      writeStoredBatch(rowsKey, JSON.stringify(rowNumbers));
      setSentRowNumbers(rowNumbers);
      setBatchId(id);
    },
  });

  const failures = useMemo(
    () => (errorsQuery.data?.errors ?? []).map((f) => ({ ...f, row: mapImportedRowNumber(f.row, sentRowNumbers) })),
    [errorsQuery.data, sentRowNumbers],
  );

  const { validRows, invalidCount } = useMemo(() => {
    const valid = (rows ?? []).filter((r) => r.errors.length === 0);
    return { validRows: valid, invalidCount: (rows?.length ?? 0) - valid.length };
  }, [rows]);

  const reset = useCallback(() => {
    writeStoredBatch(storageKey, null);
    writeStoredBatch(rowsKey, null);
    setSentRowNumbers(null);
    profileWaitStartedAt.current = null;
    setBatchId(null);
    setRows(null);
    setFileName(null);
    setFileError(null);
    setPrecheckWarning(null);
    queueMutation.reset();
  }, [storageKey, rowsKey, queueMutation]);

  const loadFile = useCallback(async (file: File) => {
    setRows(null);
    setFileError(null);
    setPrecheckWarning(null);
    setFileName(file.name);
    if (!/\.csv$/i.test(file.name)) {
      setFileError('Please choose a .csv file. In Excel use File -> Save As -> CSV.');
      return;
    }
    if (file.size > MAX_TEACHER_CSV_BYTES) {
      setFileError('The file is larger than 1 MB. Split it into smaller files.');
      return;
    }
    setParsing(true);
    try {
      const parsed = Papa.parse<Record<string, string>>(await readFileText(file), { header: true, skipEmptyLines: 'greedy' });
      const headers = parsed.meta.fields ?? [];
      const missing = findMissingColumns(headers);
      if (missing.length > 0) {
        setFileError(`Missing required columns: ${missing.join(', ')}. Download the template to see the expected columns.`);
        return;
      }
      if (parsed.data.length === 0) {
        setFileError('The file has no teacher rows.');
        return;
      }
      if (parsed.data.length > MAX_TEACHER_ROWS) {
        setFileError(`The file has ${parsed.data.length} rows. The limit is ${MAX_TEACHER_ROWS} per import.`);
        return;
      }
      let validated = validateTeacherRecords(parsed.data);
      const candidates = validated.filter((r) => r.errors.length === 0);
      if (candidates.length > 0) {
        try {
          const existing = await teacherBulkImportService.precheck(
            candidates.map((r) => r.email),
            candidates.map((r) => r.employeeId).filter(Boolean),
          );
          validated = applyExistingConflicts(validated, { emails: existing.existing_emails, employeeIds: existing.existing_employee_ids });
        } catch {
          setPrecheckWarning('Could not check for existing teachers. Duplicates will still be rejected during the import.');
        }
      }
      setRows(validated);
    } catch {
      setFileError('The file could not be read. Make sure it is a valid CSV.');
    } finally {
      setParsing(false);
    }
  }, []);

  const startImport = useCallback(() => {
    if (batchId || queueMutation.isPending || validRows.length === 0) return;
    queueMutation.mutate({ csv: serializeTeacherRows(validRows), rowNumbers: validRows.map((r) => r.rowNumber) });
  }, [batchId, queueMutation, validRows]);

  return {
    // file + preview
    rows,
    fileName,
    fileError,
    precheckWarning,
    parsing,
    validCount: validRows.length,
    invalidCount,
    loadFile,
    // import
    startImport,
    queueError: queueMutation.error instanceof Error ? queueMutation.error.message : null,
    isQueueing: queueMutation.isPending,
    batchId,
    status,
    isProcessing: Boolean(batchId) && !isFinished,
    isSyncingProfiles,
    isFinished,
    profilesStillPending,
    statusError: statusQuery.isError ? 'Could not check the import status. The import may still be running.' : null,
    checkStatus: () => { void statusQuery.refetch(); },
    failures,
    failuresError: errorsQuery.isError ? 'The import finished, but the failed rows could not be loaded.' : null,
    retryFailures: () => { void errorsQuery.refetch(); },
    reset,
  };
}

export type TeacherBulkImportState = ReturnType<typeof useTeacherBulkImport>;
