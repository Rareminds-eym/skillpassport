/**
 * Asking for a correction (PRD v1.2 9.1, ATT-FR-10), shared by the admin route, the educator route and the trainer
 * route. The caller works out WHO may ask for WHICH record; this file checks the request itself and writes it.
 * Identity always comes from the verified token. The decision (approve or reject) is made elsewhere, by an admin,
 * through the database function decide_correction.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { MarkingError } from './attendance-marking';

export const CORRECTION_STATUSES = ['present', 'absent', 'late', 'excused'];
// Only accepted attendance is corrected (PRD 8.3).
export const ACCEPTED_STATES = ['submitted', 'locked', 'revised'];

/** Optional text: undefined/null/'' become null; a non-string or an over-long string is a 400. */
export function optionalText(value: unknown, label: string, max: number): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > max) throw new MarkingError(400, 'VALIDATION_ERROR', `${label} must be text of at most ${max} characters`);
  return value.trim() || null;
}

export function requiredText(value: unknown, label: string, max: number): string {
  const text = optionalText(value, label, max);
  if (!text) throw new MarkingError(400, 'VALIDATION_ERROR', `${label} is required`);
  return text;
}

/** The attendance record being corrected, and the register it belongs to. */
export interface CorrectionTarget {
  id: string;
  status: string | null;
  decision: string | null;
  registerId: string | null;
  registerState: string | null;
}

/**
 * Checks the request (a real change, a reason, accepted attendance, no other pending request for the record)
 * and stores it with the old value. Returns the new correction row. Throws MarkingError for a refusal.
 */
export async function createCorrectionRequest(
  db: SupabaseClient,
  recordColumn: 'school_record_id' | 'college_record_id',
  record: CorrectionTarget,
  params: Record<string, unknown>,
  requestedBy: string,
): Promise<Record<string, any>> {
  const reason = requiredText(params.reason, 'reason', 1000);
  const evidenceRef = optionalText(params.evidenceRef, 'evidenceRef', 500);
  const newDecision = optionalText(params.newDecisionCode, 'newDecisionCode', 50);
  let newStatus: string | null = null;
  if (params.newStatus !== undefined && params.newStatus !== null) {
    if (typeof params.newStatus !== 'string' || !CORRECTION_STATUSES.includes(params.newStatus)) {
      throw new MarkingError(400, 'VALIDATION_ERROR', 'newStatus must be present, absent, late or excused');
    }
    newStatus = params.newStatus;
  }
  if (newStatus === null && newDecision === null) throw new MarkingError(400, 'VALIDATION_ERROR', 'Send newStatus or newDecisionCode');
  if ((newStatus === null || newStatus === record.status) && (newDecision === null || newDecision === record.decision)) {
    throw new MarkingError(400, 'VALIDATION_ERROR', 'The request does not change the record');
  }
  if (record.status === null) throw new MarkingError(409, 'INVALID_STATE', 'The record has no attendance status yet');
  // Old rows with no register are allowed, as in decide_correction.
  if (record.registerId && !(record.registerState && ACCEPTED_STATES.includes(record.registerState))) {
    throw new MarkingError(409, 'INVALID_STATE', `A ${record.registerState ?? 'missing'} register cannot be corrected`);
  }
  const pending = await db.from('attendance_corrections').select('id').eq(recordColumn, record.id).eq('status', 'pending').maybeSingle();
  if (pending.error) throw pending.error;
  if (pending.data) throw new MarkingError(409, 'INVALID_STATE', 'A correction for this record is already pending');

  const { data, error } = await db.from('attendance_corrections').insert({
    [recordColumn]: record.id,
    old_status: record.status, new_status: newStatus,
    old_decision: record.decision, new_decision: newDecision,
    reason, evidence_ref: evidenceRef, requested_by: requestedBy,
  }).select().single();
  // The database allows one waiting request per record; this is the second of two sent at the same moment.
  if (error?.code === '23505') throw new MarkingError(409, 'INVALID_STATE', 'A correction for this record is already pending');
  if (error) throw error;
  return data as Record<string, any>;
}

/** Ids of the given attendance records that already have a correction waiting for a decision. */
export async function pendingCorrectionIds(db: SupabaseClient, kind: 'school' | 'college', recordIds: string[]): Promise<string[]> {
  const ids = recordIds.filter(Boolean);
  if (ids.length === 0) return [];
  const column = kind === 'school' ? 'school_record_id' : 'college_record_id';
  const { data, error } = await db.from('attendance_corrections').select(column).in(column, ids).eq('status', 'pending');
  if (error) throw error;
  return (data ?? []).map((row: any) => row[column] as string);
}

export interface CorrectionOutcome {
  status: 'approved' | 'applied' | 'rejected';
  oldStatus: string | null;
  newStatus: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
}

/**
 * The latest DECIDED correction (approved or rejected) of each given record, so the screen can say what happened to a
 * request. Waiting requests are reported by pendingCorrectionIds. Only the approver's name is returned, never ids.
 */
export async function correctionOutcomes(db: SupabaseClient, kind: 'school' | 'college', recordIds: string[]): Promise<Record<string, CorrectionOutcome>> {
  const ids = recordIds.filter(Boolean);
  if (ids.length === 0) return {};
  const column = kind === 'school' ? 'school_record_id' : 'college_record_id';
  const { data, error } = await db.from('attendance_corrections')
    .select(`${column}, status, old_status, new_status, decided_at, approver_id, requested_at`)
    .in(column, ids).neq('status', 'pending').order('requested_at', { ascending: false });
  if (error) throw error;
  const latest = new Map<string, Record<string, any>>();
  for (const row of (data ?? []) as Array<Record<string, any>>) {
    if (!latest.has(row[column])) latest.set(row[column], row); // rows are newest first
  }
  const approverIds = [...new Set([...latest.values()].map(row => row.approver_id).filter((id): id is string => typeof id === 'string'))];
  const names: Record<string, string> = {};
  if (approverIds.length > 0) {
    const users = await db.from('users').select('id, firstName, lastName, email').in('id', approverIds);
    if (users.error) throw users.error;
    for (const u of (users.data ?? []) as Array<Record<string, any>>) {
      names[u.id] = `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email || 'An admin';
    }
  }
  const outcomes: Record<string, CorrectionOutcome> = {};
  for (const [recordId, row] of latest) {
    outcomes[recordId] = {
      status: row.status, oldStatus: row.old_status ?? null, newStatus: row.new_status ?? null,
      decidedAt: row.decided_at ?? null, decidedBy: row.approver_id ? names[row.approver_id] ?? 'An admin' : null,
    };
  }
  return outcomes;
}
