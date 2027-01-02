import { withAuth, getContextUser } from '../../lib/auth';
import { getServiceClient } from '../../lib/supabase';
import { apiError, apiSuccess } from '../../lib/response';
import { parseTeachingRequest, PLATFORM_TEACHING_ADMIN_ACTIONS, teachingFailure, teachingRpcName } from '../../lib/teaching-contract';
import { markingErrorResponse } from '../../lib/attendance-marking';
import { correctionOutcomes, createCorrectionRequest, pendingCorrectionIds } from '../../lib/attendance-corrections';
import { approvedLeaveLearnerIds } from '../../lib/attendance-leave';

const CAN_EDIT_SUBMITTED_ROLES=['admin','super_admin','rm_admin','rm_manager','college_admin'];

export const onRequestPost = withAuth(async context => {
  let operation;
  try { operation = parseTeachingRequest(await context.request.json()); }
  catch { return apiError(400,'VALIDATION_ERROR','Invalid teaching request',context.request); }
  const user=getContextUser(context);
  // Platform teaching administration lives in sp-dash, not SkillPassport.
  if (PLATFORM_TEACHING_ADMIN_ACTIONS.has(operation.action)) {
    return apiError(403,'FORBIDDEN','Platform administration required',context.request);
  }
  const db=getServiceClient(context.env);
  // Once learner attendance is submitted, a trainer cannot send it again (PRD 8.3, ATT-FR-07). Changes go through an admin
  // correction. Admins keep their own route. The database's version check still stops two submits at the same moment.
  if((operation.action==='mark_learners'||operation.action==='mark_combined_learners')&&!user.roles?.some(role=>CAN_EDIT_SUBMITTED_ROLES.includes(role))){
    const ids=operation.action==='mark_learners'?[operation.payload.sessionId]:operation.payload.sessions.map((session:{sessionId:string})=>session.sessionId);
    const found=await db.from('college_attendance_sessions').select('id,status,state').in('id',ids);
    if(found.error)return apiError(503,'SESSION_UNAVAILABLE','The session could not be checked. Please try again.',context.request);
    if((found.data||[]).some((row:{status?:string;state?:string})=>row.status==='completed'||['submitted','locked','revised'].includes(row.state||''))){
      return apiError(409,'ALREADY_SUBMITTED','This attendance is already submitted. Ask an admin to make a correction.',context.request);
    }
  }
  if(operation.action==='request_correction'){
    // A trainer asks for a correction to a submitted mark of a session they teach. The roster call is the access check:
    // it refuses anyone who is not assigned to the session. Only the proposed status and the reason come from the request.
    const roster=await db.rpc('external_educator_action',{p_actor:user.id,p_action:'session_roster',p_payload:{sessionId:operation.payload.sessionId}});
    if(roster.error){const failure=teachingFailure(roster.error);return apiError(failure.status,failure.code,failure.message,context.request);}
    const session=roster.data?.session;
    const record=(roster.data?.learners||[]).find((row:{id:string})=>row.id===operation.payload.recordId);
    if(!session||!record)return apiError(404,'NOT_FOUND','Attendance record not found',context.request);
    try{
      const correction=await createCorrectionRequest(db,'college_record_id',{
        id:record.id,status:record.status??null,decision:record.decision_code??null,registerId:session.id,registerState:session.state??null,
      },{newStatus:operation.payload.newStatus,reason:operation.payload.reason,evidenceRef:operation.payload.evidenceRef},user.id);
      return apiSuccess({correction},context.request);
    }catch(error){
      const mapped=markingErrorResponse(error,context.request,Date.now());
      if(mapped)return mapped;
      console.error('[teaching] request_correction:',(error as Error)?.message||error);
      return apiError(503,'CORRECTION_UNAVAILABLE','The correction could not be saved. Please try again.',context.request);
    }
  }
  if(operation.action==='course_content'){
    const access=await db.rpc('external_educator_action',{p_actor:user.id,p_action:'courses',p_payload:{}});
    if(access.error||!access.data?.some((course:any)=>course.course_id===operation.payload.courseId))return apiError(403,'FORBIDDEN','Course is not assigned',context.request);
    const content=await db.from('course_modules').select('*,lessons(*,lesson_resources(*))').eq('course_id',operation.payload.courseId).order('order_index');
    if(content.error)return apiError(503,'CONTENT_UNAVAILABLE','Course content is unavailable',context.request);
    return apiSuccess(content.data||[],context.request);
  }
  const {data,error}=await db.rpc(teachingRpcName(operation.action),{
    p_actor:user.id,p_action:operation.action,p_payload:operation.payload,
  });
  if(error){const failure=teachingFailure(error);return apiError(failure.status,failure.code,failure.message,context.request);}
  if (operation.action === 'college_sessions' && Array.isArray(data) && data.length) {
    // Enrich only the session rows returned by the authorized RPC.
    const programIds = [...new Set(data.map(row => row.program_id).filter(Boolean))];
    const programs = await db.from('programs').select('id,specializations').in('id', programIds);
    if (programs.error) return apiError(503,'PROGRAMS_UNAVAILABLE','Session specializations could not be loaded',context.request);
    const specializations = new Map((programs.data || []).map(program => [program.id, program.specializations || []]));
    return apiSuccess(data.map(row => ({ ...row, specializations: specializations.get(row.program_id) || [] })),context.request);
  }
  // Tell the trainer what happened to their correction requests. The roster call above already refused anyone not
  // assigned to the session, and only that session's record ids are looked up. A failure here must not stop marking.
  if (operation.action === 'session_roster' && data?.learners?.length) {
    const ids = data.learners.map((row: { id?: string }) => row.id).filter(Boolean) as string[];
    // These rows are attendance records, so the learner is learner_id.
    const onLeaveLearnerIds = await approvedLeaveLearnerIds(db, data.learners.map((row: { learner_id?: string }) => row.learner_id) as string[], data.session?.date);
    try {
      const [pendingCorrectionRecordIds, outcomes] = await Promise.all([pendingCorrectionIds(db, 'college', ids), correctionOutcomes(db, 'college', ids)]);
      return apiSuccess({ ...data, pendingCorrectionRecordIds, correctionOutcomes: outcomes, onLeaveLearnerIds }, context.request);
    } catch (lookupError) {
      console.error('[teaching] correction lookup:', (lookupError as Error)?.message || lookupError);
      return apiSuccess({ ...data, onLeaveLearnerIds }, context.request);
    }
  }
  return apiSuccess(data,context.request);
});
