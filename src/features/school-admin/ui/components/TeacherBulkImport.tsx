import { AlertCircle, CheckCircle, Download, FileText, Upload } from 'lucide-react';
import React, { useId, useRef } from 'react';
import { useTeacherBulkImport } from '../../model/useTeacherBulkImport';
import {
  buildErrorReportCsv,
  buildTeacherTemplateCsv,
  downloadCsv,
  MAX_TEACHER_ROWS,
  TEACHER_CSV_COLUMNS,
} from '../../lib/teacherCsv';

const primaryButton =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50';
const secondaryButton =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2';
const card = 'rounded-2xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6';
const th = 'whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase tracking-wider text-gray-600 sm:px-4';
const td = 'px-3 py-2 text-sm text-gray-700 sm:px-4';

function Alert({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
      <AlertCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <div>{children}</div>
    </div>
  );
}

/** Bulk-import teachers from a CSV file (School Admin -> Teacher Onboarding). */
const TeacherBulkImport: React.FC = () => {
  const state = useTeacherBulkImport();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileInputId = useId();

  const resetAll = () => {
    state.reset();
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const onFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void state.loadFile(file);
  };

  const { status } = state;
  // Stage 1: logins processed / total rows. Stage 2: teacher profiles ready / logins created.
  const [done, total] = state.isSyncingProfiles && status
    ? [status.profiles_ready ?? 0, status.success_count]
    : [status?.processed_rows ?? 0, status?.total_rows ?? 0];
  const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

  return (
    <section aria-labelledby="teacher-bulk-import-title" className="space-y-6">
      <div className={card}>
        <h2 id="teacher-bulk-import-title" className="text-lg font-semibold text-gray-900 sm:text-xl">
          Bulk import teachers
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          Add up to {MAX_TEACHER_ROWS} teachers at once from a CSV file. Each teacher gets a login and an email with a
          temporary password. Documents can be uploaded later from the Teachers list.
        </p>
      </div>

      {state.fileError && <Alert>{state.fileError}</Alert>}
      {state.queueError && <Alert>{state.queueError}</Alert>}

      {/* Step 1 + 2: template and file */}
      {!state.batchId && !state.rows && (
        <div className={`${card} space-y-6`}>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-base font-semibold text-gray-900">Step 1: Download the template</h3>
              <p className="mt-1 text-sm text-gray-500">Replace the 2 example rows with your teachers. Keep the header row.</p>
            </div>
            <button type="button" className={primaryButton} onClick={() => downloadCsv('teacher-import-template.csv', buildTeacherTemplateCsv())}>
              <Download aria-hidden="true" className="h-4 w-4" />
              Download template
            </button>
          </div>

          <details className="rounded-lg border border-gray-200 p-3">
            <summary className="cursor-pointer text-sm font-medium text-indigo-700">Column guide</summary>
            <div className="mt-3 overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className={th}>Column</th>
                    <th scope="col" className={th}>Required</th>
                    <th scope="col" className={th}>Format</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {TEACHER_CSV_COLUMNS.map((column) => (
                    <tr key={column.field}>
                      <td className={`${td} font-mono`}>{column.field}</td>
                      <td className={td}>{column.required ? 'Yes' : 'No'}</td>
                      <td className={td}>{column.hint}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>

          <div className="flex flex-col gap-4 rounded-xl border-2 border-dashed border-gray-300 bg-gray-50 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-6">
            <div>
              <h3 className="text-base font-semibold text-gray-900">Step 2: Upload your completed CSV</h3>
              <p className="mt-1 text-sm text-gray-500">.csv only, up to 1 MB and {MAX_TEACHER_ROWS} rows.</p>
            </div>
            <div>
              <label htmlFor={fileInputId} className={`${secondaryButton} cursor-pointer focus-within:ring-2 focus-within:ring-indigo-600`}>
                <Upload aria-hidden="true" className="h-4 w-4" />
                {state.parsing ? 'Reading file...' : 'Choose CSV file'}
              </label>
              <input
                id={fileInputId}
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={onFileChange}
                disabled={state.parsing}
              />
            </div>
          </div>
        </div>
      )}

      {/* Step 3: preview */}
      {!state.batchId && state.rows && (
        <div className={`${card} space-y-4`}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="text-base font-semibold text-gray-900">Step 3: Review</h3>
              <p className="mt-1 flex items-center gap-1 text-sm text-gray-600">
                <FileText aria-hidden="true" className="h-4 w-4" />
                {state.fileName}: {state.validCount} ready, {state.invalidCount} with errors
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button type="button" className={secondaryButton} onClick={resetAll}>
                Choose another file
              </button>
              <button type="button" className={primaryButton} onClick={state.startImport} disabled={state.validCount === 0 || state.isQueueing}>
                {state.isQueueing ? 'Starting import...' : `Import ${state.validCount} teacher${state.validCount === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
          {state.precheckWarning && <p className="rounded-lg bg-yellow-50 p-3 text-sm text-yellow-800">{state.precheckWarning}</p>}
          {state.invalidCount > 0 && (
            <p className="text-sm text-gray-600">Rows with errors are skipped. Fix them in the file and import them later.</p>
          )}
          <div className="max-h-96 overflow-auto rounded-lg border border-gray-200">
            <table className="min-w-full divide-y divide-gray-200">
              <caption className="sr-only">Teacher rows found in the file</caption>
              <thead className="sticky top-0 bg-gray-50">
                <tr>
                  {['Row', 'Name', 'Email', 'Role', 'Subjects', 'Status'].map((h) => (
                    <th key={h} scope="col" className={th}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {state.rows.map((row) => (
                  <tr key={row.rowNumber} className={row.errors.length ? 'bg-red-50' : undefined}>
                    <td className={td}>{row.rowNumber}</td>
                    <td className={`${td} whitespace-nowrap`}>{`${row.firstName} ${row.lastName}`.trim() || '-'}</td>
                    <td className={td}>{row.email || '-'}</td>
                    <td className={`${td} whitespace-nowrap`}>{row.teacherRole.replace(/_/g, ' ')}</td>
                    <td className={td}>{row.subjects.map((s) => s.name).join(', ') || '-'}</td>
                    <td className={td}>
                      {row.errors.length === 0 ? (
                        <span className="inline-flex items-center gap-1 text-green-700">
                          <CheckCircle aria-hidden="true" className="h-4 w-4" /> Ready
                        </span>
                      ) : (
                        <ul className="list-disc space-y-0.5 pl-4 text-xs text-red-700">
                          {row.errors.map((error) => <li key={error}>{error}</li>)}
                        </ul>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Step 4: processing */}
      {state.isProcessing && (
        <div className={`${card} space-y-3`}>
          <h3 className="text-base font-semibold text-gray-900">
            {state.isSyncingProfiles ? 'Setting up teacher profiles...' : 'Importing teachers...'}
          </h3>
          {state.statusError ? (
            <>
              <Alert>{state.statusError}</Alert>
              <p className="text-sm text-gray-600">Checking the status again will not import the file twice.</p>
              <button type="button" className={primaryButton} onClick={state.checkStatus}>Check status</button>
            </>
          ) : (
            <>
              <div
                role="progressbar"
                aria-label="Import progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="h-3 w-full overflow-hidden rounded-full bg-gray-100"
              >
                <div className="h-3 rounded-full bg-indigo-600 transition-all duration-500" style={{ width: `${percent}%` }} />
              </div>
              <p aria-live="polite" className="text-sm text-gray-600">
                {!status
                  ? 'Starting...'
                  : state.isSyncingProfiles
                    ? `${done} of ${total} teachers ready in the Teachers list.`
                    : `${done} of ${total} processed.`}{' '}
                You can leave this page and come back later.
              </p>
            </>
          )}
        </div>
      )}

      {/* Step 5: result */}
      {state.isFinished && status && (
        <div className={`${card} space-y-4`}>
          <h3 className="text-base font-semibold text-gray-900">
            {status.status === 'failed' ? 'Import failed' : status.failed_count > 0 ? 'Import finished with errors' : 'Import complete'}
          </h3>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-green-200 bg-green-50 p-4">
              <dt className="text-sm text-green-700">Imported</dt>
              <dd className="text-2xl font-bold text-green-800">{status.success_count}</dd>
            </div>
            <div className="rounded-xl border border-red-200 bg-red-50 p-4">
              <dt className="text-sm text-red-700">Failed</dt>
              <dd className="text-2xl font-bold text-red-800">{status.failed_count}</dd>
            </div>
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-4">
              <dt className="text-sm text-gray-600">Total</dt>
              <dd className="text-2xl font-bold text-gray-800">{status.total_rows}</dd>
            </div>
          </dl>

          {state.failuresError && (
            <div className="space-y-2">
              <Alert>{state.failuresError}</Alert>
              <button type="button" className={secondaryButton} onClick={state.retryFailures}>Try again</button>
            </div>
          )}

          {state.failures.length > 0 && (
            <>
              <div className="max-h-64 overflow-auto rounded-lg border border-gray-200">
                <table className="min-w-full divide-y divide-gray-200">
                  <caption className="sr-only">Rows that could not be imported</caption>
                  <thead className="bg-gray-50">
                    <tr>
                      {['Row', 'Email', 'Error'].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {state.failures.map((failure) => (
                      <tr key={`${failure.row}-${failure.email}`}>
                        <td className={td}>{failure.row}</td>
                        <td className={td}>{failure.email}</td>
                        <td className={`${td} text-red-700`}>{failure.error}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button type="button" className={secondaryButton} onClick={() => downloadCsv('teacher-import-errors.csv', buildErrorReportCsv(state.failures))}>
                <Download aria-hidden="true" className="h-4 w-4" />
                Download error report (.csv)
              </button>
            </>
          )}

          {state.profilesStillPending > 0 && (
            <p role="status" className="rounded-lg bg-yellow-50 p-3 text-sm text-yellow-800">
              {state.profilesStillPending} teacher{state.profilesStillPending === 1 ? ' is' : 's are'} still being set up and will appear in the Teachers list in a few minutes.
            </p>
          )}

          <div className="flex flex-col gap-2 sm:flex-row">
            {status.success_count > 0 && (
              <a href="/school-admin/teachers/list" className={secondaryButton}>View teachers</a>
            )}
            <button type="button" className={primaryButton} onClick={resetAll}>Import another file</button>
          </div>
        </div>
      )}
    </section>
  );
};

export default TeacherBulkImport;
