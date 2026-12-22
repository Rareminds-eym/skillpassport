import type { SupabaseClient } from '@supabase/supabase-js';

const denied = () => Object.assign(new Error('Conversation access denied'), { code: '42501' });
type Participant = { type: string; id: string; login: string; aliases: string[]; organization?: string | null };
type AdminProfile = { id: string; user_id: string | null; role?: string; account_status?: string; accountStatus?: string };

/** Resolve participants from persisted records, never from claimed message identities. */
export async function authorizeMessageParticipants(db: SupabaseClient, actorId: string, params: {
  conversationId: string; senderId: string; senderType: string; receiverId: string; receiverType: string;
}) {
  const { data: conversation, error } = await db.from('conversations').select('*').eq('id', String(params.conversationId)).maybeSingle();
  if (error) throw error;
  if (!conversation || !actorId) throw denied();
  const profile = async (type: string, table: string, value: unknown): Promise<Participant> => {
    if (!value) throw denied();
    const key = String(value);
    let result = await db.from(table).select('*').eq('id', key).maybeSingle();
    if (result.error) throw result.error;
    if (!result.data) result = await db.from(table).select('*').eq('user_id', key).maybeSingle();
    if (result.error) throw result.error;
    const row = result.data;
    if (!row?.user_id) throw denied();
    // Both links are supported by the college recipient list. Match the actual
    // conversation college rather than preferring one link over the other.
    const learnerCollege = conversation.college_id && [row.college_id, row.university_college_id].includes(conversation.college_id)
      ? conversation.college_id : null;
    return { type, id: type === 'recruiter' ? row.id : row.user_id, login: row.user_id, aliases: [row.id, row.user_id], organization: type === 'educator' ? row.school_id : type === 'college_educator' ? row.collegeId : type === 'learner' ? (conversation.college_id ? learnerCollege : row.school_id) : null };
  };
  const admin = async (type: string, orgId: unknown): Promise<Participant> => {
    if (!orgId) throw denied();
    const organization = String(orgId);
    const { data: org, error: orgError } = await db.from('organizations').select('admin_id').eq('id', organization).maybeSingle();
    if (orgError) throw orgError;
    if (!org) throw denied();
    // Bind outgoing admin identity to the authenticated caller; resolve an
    // incoming admin only after checking the requested recipient in this org.
    const candidate = type === params.senderType ? actorId : String(params.receiverId || '');
    if (!candidate) throw denied();
    if (candidate === org.admin_id) {
      return { type, id: candidate, login: candidate, aliases: [candidate], organization };
    }
    const school = type === 'school_admin';
    const table = school ? 'school_educators' : 'college_lecturers';
    const orgColumn = school ? 'school_id' : 'collegeId';
    const columns = school ? 'id,user_id,role,account_status' : 'id,user_id,accountStatus';
    let result = await db.from(table).select(columns).eq(orgColumn, organization).eq('user_id', candidate).maybeSingle<AdminProfile>();
    if (result.error) throw result.error;
    if (!result.data) result = await db.from(table).select(columns).eq(orgColumn, organization).eq('id', candidate).maybeSingle<AdminProfile>();
    if (result.error) throw result.error;
    const row = result.data;
    const login = row?.user_id || candidate;
    if (row && (school ? row.account_status : row.accountStatus) !== 'active') throw denied();
    const { data: membership, error: membershipError } = await db.from('organization_members')
      .select('role,status').eq('organization_id', organization).eq('user_id', login).maybeSingle();
    if (membershipError) throw membershipError;
    if (membership) {
      if (membership.status !== 'active' || !['owner', 'admin', type].includes(membership.role)) throw denied();
    } else if (!(school && row?.role === 'school_admin' && row?.account_status === 'active')) {
      // Legacy school admins can be represented by an active admin profile.
      // A college lecturer profile by itself does not confer admin privileges.
      throw denied();
    }
    return { type, id: login, login, aliases: row ? [row.id, login] : [login], organization };
  };
  let pair: Participant[];
  switch (conversation.conversation_type) {
    case 'learner_educator':
      pair = [await profile('learner', 'learners', conversation.learner_id), await profile('educator', 'school_educators', conversation.educator_id)]; break;
    case 'learner_college_educator':
      pair = [await profile('learner', 'learners', conversation.learner_id), await profile('college_educator', 'college_lecturers', conversation.educator_id)]; break;
    case 'learner_admin':
      pair = [await profile('learner', 'learners', conversation.learner_id), await admin('school_admin', conversation.school_id)]; break;
    case 'learner_college_admin':
      pair = [await profile('learner', 'learners', conversation.learner_id), await admin('college_admin', conversation.college_id)]; break;
    case 'educator_admin':
      pair = [await profile('educator', 'school_educators', conversation.educator_id), await admin('school_admin', conversation.school_id)]; break;
    case 'college_educator_admin':
      pair = [await profile('college_educator', 'college_lecturers', conversation.educator_id), await admin('college_admin', conversation.college_id)]; break;
    case 'educator_recruiter':
      pair = [await profile('educator', 'school_educators', conversation.educator_id), await profile('learner', 'learners', conversation.learner_id), await profile('recruiter', 'recruiters', conversation.recruiter_id)]; break;
    case null: case undefined: case 'learner_recruiter':
      pair = [await profile('learner', 'learners', conversation.learner_id), await profile('recruiter', 'recruiters', conversation.recruiter_id)]; break;
    default: throw denied();
  }
  const organizationId = conversation.school_id || conversation.college_id;
  if (organizationId && pair.some(p => p.organization !== organizationId)) throw denied();
  if (conversation.conversation_type === 'learner_educator' && (!pair[0].organization || pair[0].organization !== pair[1].organization)) throw denied();
  const sender = pair.find(p => p.login === actorId && p.type === params.senderType);
  const receiver = pair.find(p => p !== sender && p.type === params.receiverType && p.aliases.includes(String(params.receiverId)));
  if (!sender || !receiver || !sender.aliases.includes(String(params.senderId)) ||
      receiver.type !== params.receiverType || !receiver.aliases.includes(String(params.receiverId))) throw denied();
  return { senderId: sender.id, senderType: sender.type, receiverId: receiver.id, receiverType: receiver.type, conversation };
}
