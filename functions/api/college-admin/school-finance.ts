/**
 * School Finance API
 * POST: Action-based dispatch for fee structures, ledgers, payments
 */
import { withAuth, getContextUser } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import type { AuthenticatedPagesContext as AuthenticatedContext } from '../../lib/types';
import { apiSuccess, apiDbError, apiError, apiMethodNotAllowed } from '../../lib/response';

/** Unpacks a `fee_structures` row back into the shape the school-admin UI expects. */
function toSchoolFeeStructure(row: any) {
  const meta = (Array.isArray(row.fee_heads) && row.fee_heads[0]) || {};
  return {
    id: row.id,
    school_id: row.college_id,
    class_id: meta.class_id,
    class_name: meta.class_name,
    academic_year: row.academic_year,
    fee_head: meta.fee_head,
    custom_fee_head: meta.custom_fee_head,
    amount: Number(row.total_amount),
    frequency: meta.frequency,
    late_fee_percentage: meta.late_fee_percentage,
    is_active: row.is_active,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export const onRequestPost = withAuth(async (context: AuthenticatedContext) => {
  const user = getContextUser(context);
  const env = context.env as Record<string, string>;
  const supabase = getServiceClient(env as any);

  let body: Record<string, any>;
  try {
    body = await context.request.json() as any;
  } catch {
    return apiError(400, 'VALIDATION_ERROR', 'Invalid JSON body', context.request);
  }

  const { action, ...params } = body;
  if (!action) return apiError(400, 'VALIDATION_ERROR', 'Missing action parameter', context.request);

  const startTime = Date.now();

  try {
    switch (action) {
      // ── Fee Structures ──
      // School-admin fee structures live in the same `fee_structures` table the
      // college-admin side uses (and that learner_ledgers.fee_structure_id has its
      // FK against) — there is no separate `school_fee_structures` table in the
      // schema. School-specific fields (class_id, class_name, fee_head,
      // custom_fee_head, frequency, late_fee_percentage) have no dedicated columns
      // here, so they're packed into the `fee_heads` jsonb column and unpacked on
      // read; `college_id` doubles as the owning organization id for either a
      // school or a college row.
      case 'get-fee-structures': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.from('fee_structures').select('*').eq('college_id', school_id).order('created_at', { ascending: false });
        if (error) return apiDbError(error, context.request, { startTime });
        const mapped = (data || []).map(toSchoolFeeStructure);
        return apiSuccess(mapped, context.request, { startTime });
      }

      case 'create-fee-structure': {
        const { school_id, class_id, class_name, academic_year, fee_head, custom_fee_head, amount, frequency, late_fee_percentage, is_active } = params;
        if (!school_id || !class_id || !fee_head) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request, { startTime });
        const { data, error } = await supabase.from('fee_structures').insert({
          college_id: school_id,
          program_name: class_name || fee_head,
          semester: 1,
          academic_year: academic_year || String(new Date().getFullYear()),
          category: 'General',
          fee_heads: [{ class_id, class_name, fee_head, custom_fee_head, frequency, late_fee_percentage }],
          total_amount: amount,
          effective_from: new Date().toISOString().split('T')[0],
          is_active: is_active ?? true,
          created_at: new Date().toISOString(),
        }).select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true, id: data.id }, context.request, { startTime });
      }

      case 'update-fee-structure': {
        const { id, school_id, class_id, class_name, academic_year, fee_head, custom_fee_head, amount, frequency, late_fee_percentage, is_active } = params;
        if (!id) return apiError(400, 'VALIDATION_ERROR', 'Missing id', context.request, { startTime });

        const { data: existing, error: fetchError } = await supabase.from('fee_structures').select('fee_heads').eq('id', id).maybeSingle();
        if (fetchError) return apiDbError(fetchError, context.request, { startTime });
        const existingMeta = (Array.isArray(existing?.fee_heads) && existing.fee_heads[0]) || {};
        const mergedMeta = {
          class_id: class_id ?? existingMeta.class_id,
          class_name: class_name ?? existingMeta.class_name,
          fee_head: fee_head ?? existingMeta.fee_head,
          custom_fee_head: custom_fee_head ?? existingMeta.custom_fee_head,
          frequency: frequency ?? existingMeta.frequency,
          late_fee_percentage: late_fee_percentage ?? existingMeta.late_fee_percentage,
        };

        const updates: Record<string, any> = { fee_heads: [mergedMeta], updated_at: new Date().toISOString() };
        if (school_id !== undefined) updates.college_id = school_id;
        if (mergedMeta.class_name !== undefined) updates.program_name = mergedMeta.class_name;
        if (academic_year !== undefined) updates.academic_year = academic_year;
        if (amount !== undefined) updates.total_amount = amount;
        if (is_active !== undefined) updates.is_active = is_active;

        const { error } = await supabase.from('fee_structures').update(updates).eq('id', id);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'delete-fee-structure': {
        const { id } = params;
        if (!id) return apiError(400, 'VALIDATION_ERROR', 'Missing id', context.request, { startTime });
        const { error } = await supabase.from('fee_structures').delete().eq('id', id);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      case 'toggle-fee-structure': {
        const { id, is_active } = params;
        if (!id) return apiError(400, 'VALIDATION_ERROR', 'Missing id', context.request, { startTime });
        const { error } = await supabase.from('fee_structures').update({ is_active, updated_at: new Date().toISOString() }).eq('id', id);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      // ── Learner Ledgers ──
      // learner_ledgers has no school_id column — it only relates to a school via
      // learner_record_id -> learners.id -> learners.school_id, so every handler
      // below resolves/verifies school scope through that join instead.
      case 'get-learner-ledgers': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data: schoolLearners, error: learnersError } = await supabase.from('learners').select('id').eq('school_id', school_id);
        if (learnersError) return apiDbError(learnersError, context.request, { startTime });
        const learnerRecordIds = (schoolLearners || []).map((l: any) => l.id);
        if (learnerRecordIds.length === 0) return apiSuccess([], context.request, { startTime });
        const { data, error } = await supabase.from('learner_ledgers').select('*').in('learner_record_id', learnerRecordIds).order('learner_name', { ascending: true });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'create-learner-ledger': {
        // Note: learner_ledgers also has no learner_email column — accepted here but
        // intentionally not written; the learner's email is already reachable via the
        // learner_record_id join if a future caller needs it.
        const { school_id, learner_id, learner_name, roll_number, fee_structure_id, fee_head_id, fee_head_name, due_amount, due_date } = params;
        if (!school_id || !learner_id) return apiError(400, 'VALIDATION_ERROR', 'Missing required fields', context.request, { startTime });

        // learner_id is a users.id (learner_ledgers_learner_id_fkey -> users(id), the
        // same convention college-admin/finance.ts relies on via `users!learner_id`) —
        // resolve the owning learners row by user_id to get learner_record_id and to
        // verify the learner actually belongs to school_id before writing anything.
        const { data: learner, error: learnerError } = await supabase.from('learners').select('id, school_id').eq('user_id', learner_id).maybeSingle();
        if (learnerError) return apiDbError(learnerError, context.request, { startTime });
        if (!learner || learner.school_id !== school_id) {
          return apiError(403, 'AUTH_ERROR', 'Learner does not belong to this school', context.request, { startTime });
        }

        // due_date is NOT NULL on learner_ledgers (and drives the overdue-status trigger
        // and the Fee Reminder sweep) — default to 30 days out, matching the fee
        // tracking UI's existing mock-data fallback, when the caller doesn't supply one.
        const resolvedDueDate = due_date || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

        const { data, error } = await supabase.from('learner_ledgers').insert({
          learner_id, learner_record_id: learner.id, learner_name, roll_number,
          fee_structure_id, fee_head_id, fee_head_name, due_amount, due_date: resolvedDueDate,
          // balance is a generated (due_amount - paid_amount) column — Postgres rejects
          // any insert that supplies it directly.
          paid_amount: 0, payment_status: 'pending',
          created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        }).select().single();
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data, context.request, { startTime });
      }

      case 'update-learner-ledger': {
        const { id, ...updates } = params;
        if (!id) return apiError(400, 'VALIDATION_ERROR', 'Missing ledger id', context.request, { startTime });
        const { error } = await supabase.from('learner_ledgers').update({ ...updates, updated_at: new Date().toISOString() }).eq('id', id);
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess({ success: true }, context.request, { startTime });
      }

      // ── Fee Payments ──
      case 'get-fee-payments': {
        const { learner_id } = params;
        let query = supabase.from('school_fee_payments').select('*').order('payment_date', { ascending: false });
        if (learner_id) query = query.eq('learner_id', learner_id);
        const { data, error } = await query;
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      case 'create-fee-payment': {
        const { ledger_id, learner_id, amount, mode, reference_number, transaction_id, bank_name, cheque_number, cheque_date, dd_number, receipt_number, payment_date, remarks, recorded_by } = params;
        if (!ledger_id || !learner_id || !amount) return apiError(400, 'VALIDATION_ERROR', 'Missing required payment fields', context.request, { startTime });
        const receipt = receipt_number || `SCH${new Date().getFullYear().toString().slice(-2)}${(new Date().getMonth() + 1).toString().padStart(2, '0')}${Math.floor(Math.random() * 10000).toString().padStart(4, '0')}`;
        const { data, error } = await supabase.from('school_fee_payments').insert({
          ledger_id, learner_id, amount, mode, reference_number, transaction_id,
          bank_name, cheque_number, cheque_date, dd_number, receipt_number: receipt,
          payment_date: payment_date || new Date().toISOString().split('T')[0],
          paid_at: new Date().toISOString(), status: 'completed',
          remarks, recorded_by: recorded_by || user.id,
          is_verified: false, is_reconciled: false,
        }).select().single();
        if (error) return apiDbError(error, context.request, { startTime });

        // Update ledger
        const { data: ledger } = await supabase.from('learner_ledgers').select('paid_amount, due_amount').eq('id', ledger_id).single();
        if (ledger) {
          const newPaid = (ledger.paid_amount || 0) + (amount || 0);
          const newBal = ledger.due_amount - newPaid;
          const newStatus = newBal <= 0 ? 'paid' : newBal < ledger.due_amount ? 'partial' : 'pending';
          await supabase.from('learner_ledgers').update({ paid_amount: newPaid, balance: newBal, payment_status: newStatus, updated_at: new Date().toISOString() }).eq('id', ledger_id);
        }

        return apiSuccess({ payment: data, receipt_number: receipt }, context.request, { startTime });
      }

      // ── Learners ──
      case 'get-school-learners': {
        const { school_id } = params;
        if (!school_id) return apiError(400, 'VALIDATION_ERROR', 'Missing school_id', context.request, { startTime });
        const { data, error } = await supabase.from('learners').select('id, user_id, name, roll_number, email, school_id, grade, section').eq('school_id', school_id).order('name', { ascending: true });
        if (error) return apiDbError(error, context.request, { startTime });
        return apiSuccess(data || [], context.request, { startTime });
      }

      default:
        return apiError(400, 'VALIDATION_ERROR', `Unknown action: ${action}`, context.request, { startTime });
    }
  } catch (error: any) {
    console.error(`[school-finance POST] action=${action}:`, error?.message || error);
    return apiDbError(error, context.request, { startTime });
  }
});

export const onRequestGet = withAuth(async (context: AuthenticatedContext) => {
  return apiMethodNotAllowed(context.request);
});
