import React, { useMemo, useState } from 'react';
import { Download, Search, Users, X, CheckCircle2, XCircle } from 'lucide-react';
import type { ConnectAttendanceItem } from '../api/connectClient';
import { downloadCsvFile } from '@/shared/lib/csvExport';

interface ConnectAttendanceModalProps {
  sessionTitle: string;
  rows: ConnectAttendanceItem[];
  onClose: () => void;
}

function formatDuration(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

export const ConnectAttendanceModal: React.FC<ConnectAttendanceModalProps> = ({
  sessionTitle,
  rows,
  onClose,
}) => {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'joined' | 'absent'>('all');

  const stats = useMemo(() => {
    const total = rows.length;
    const joined = rows.filter(
      (r) => Boolean(r.connect_attendance_summary?.first_join) || (r.connect_attendance_summary?.connected_seconds || 0) > 0,
    ).length;
    const absent = total - joined;
    const rate = total > 0 ? Math.round((joined / total) * 100) : 0;
    return { total, joined, absent, rate };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      const hasJoined =
        Boolean(row.connect_attendance_summary?.first_join) ||
        (row.connect_attendance_summary?.connected_seconds || 0) > 0;
      if (statusFilter === 'joined' && !hasJoined) return false;
      if (statusFilter === 'absent' && hasJoined) return false;
      if (!q) return true;
      return (
        (row.user_name || '').toLowerCase().includes(q) ||
        (row.user_email || '').toLowerCase().includes(q) ||
        row.role.toLowerCase().includes(q)
      );
    });
  }, [rows, search, statusFilter]);

  const handleExportCsv = () => {
    const exportRows = filteredRows.map((row) => {
      const summary = row.connect_attendance_summary;
      const totalSec = summary?.connected_seconds || 0;
      const hasJoined = Boolean(summary?.first_join) || totalSec > 0;
      return {
        Name: row.user_name || row.user_id,
        Email: row.user_email || '',
        Role: row.role.toUpperCase(),
        Status: hasJoined ? 'Joined' : 'Not Joined',
        State: summary?.reconciliation_state || 'pending',
        'Joined At': summary?.first_join ? new Date(summary.first_join).toLocaleString() : 'N/A',
        'Left At': summary?.last_leave
          ? new Date(summary.last_leave).toLocaleString()
          : summary?.first_join
            ? 'In session'
            : 'N/A',
        'Connected Seconds': totalSec,
        Duration: formatDuration(totalSec),
      };
    });
    const safeName = sessionTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'session';
    downloadCsvFile(exportRows, `${safeName}-attendance.csv`);
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 bg-gray-50/70 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-100 text-indigo-600">
              <Users className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-gray-900">
                Session Attendance &mdash; {sessionTitle}
              </h3>
              <p className="text-xs text-gray-500">Live participation and duration summary</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={filteredRows.length === 0}
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-200/70 hover:text-gray-700"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 gap-3 border-b border-gray-100 px-6 py-4 sm:grid-cols-4">
          <div className="rounded-xl border border-gray-200 bg-white p-3">
            <p className="text-[11px] font-medium uppercase tracking-wide text-gray-500">Total</p>
            <p className="mt-1 text-xl font-bold text-gray-900">{stats.total}</p>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
            <p className="text-[11px] font-medium uppercase tracking-wide text-emerald-700">Joined</p>
            <p className="mt-1 text-xl font-bold text-emerald-700">{stats.joined}</p>
          </div>
          <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3">
            <p className="text-[11px] font-medium uppercase tracking-wide text-rose-700">Not Joined</p>
            <p className="mt-1 text-xl font-bold text-rose-700">{stats.absent}</p>
          </div>
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3">
            <p className="text-[11px] font-medium uppercase tracking-wide text-indigo-700">Attendance</p>
            <p className="mt-1 text-xl font-bold text-indigo-700">{stats.rate}%</p>
          </div>
        </div>

        {/* Search & Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-6 py-3">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, email, or role..."
              className="w-full rounded-lg border border-gray-300 py-1.5 pl-8 pr-3 text-xs focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <div className="flex gap-1.5">
            {(['all', 'joined', 'absent'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition ${
                  statusFilter === tab
                    ? 'bg-indigo-600 text-white'
                    : 'border border-gray-200 bg-white text-gray-600 hover:bg-gray-50'
                }`}
              >
                {tab === 'all' ? 'All' : tab === 'joined' ? 'Joined' : 'Not Joined'}
              </button>
            ))}
          </div>
        </div>

        {/* Table */}
        <div className="flex-1 overflow-auto px-6 py-4">
          {filteredRows.length === 0 ? (
            <div className="py-10 text-center text-sm text-gray-500">
              No matching attendance records found.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-gray-200 text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                  <th className="pb-2.5 pr-3">Participant</th>
                  <th className="pb-2.5 pr-3">Role</th>
                  <th className="pb-2.5 pr-3">Status</th>
                  <th className="pb-2.5 pr-3">Joined</th>
                  <th className="pb-2.5 pr-3">Left</th>
                  <th className="pb-2.5 text-right">Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filteredRows.map((row) => {
                  const summary = row.connect_attendance_summary;
                  const totalSec = summary?.connected_seconds || 0;
                  const hasJoined = Boolean(summary?.first_join) || totalSec > 0;
                  return (
                    <tr key={row.id} className="hover:bg-gray-50/80">
                      <td className="py-3 pr-3">
                        <p className="font-medium text-gray-900">{row.user_name || row.user_id}</p>
                        {row.user_email && row.user_email !== row.user_name && (
                          <p className="text-[11px] text-gray-500">{row.user_email}</p>
                        )}
                      </td>
                      <td className="py-3 pr-3">
                        <span className="rounded-md bg-gray-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-gray-700">
                          {row.role}
                        </span>
                      </td>
                      <td className="py-3 pr-3">
                        {hasJoined ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" /> Joined
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-semibold text-gray-600">
                            <XCircle className="h-3 w-3" /> Not Joined
                          </span>
                        )}
                      </td>
                      <td className="py-3 pr-3 text-gray-600">
                        {summary?.first_join ? new Date(summary.first_join).toLocaleTimeString() : '—'}
                      </td>
                      <td className="py-3 pr-3 text-gray-600">
                        {summary?.last_leave
                          ? new Date(summary.last_leave).toLocaleTimeString()
                          : summary?.first_join
                            ? 'In session'
                            : '—'}
                      </td>
                      <td className="py-3 text-right font-semibold text-gray-900">
                        {formatDuration(totalSec)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
