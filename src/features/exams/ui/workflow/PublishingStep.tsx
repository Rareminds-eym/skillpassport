/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useState, useEffect } from 'react';
import { apiPost } from '@/shared/api/apiClient';
import WorkflowNotice from '../WorkflowNotice';
import { getLogger } from '@/shared/config/logging';
import {
  ArrowLeftIcon,
  BellAlertIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  DocumentTextIcon,
  ClockIcon,
  UserGroupIcon,
  AcademicCapIcon,
  ChartBarIcon,
  ShieldCheckIcon,
  CalendarIcon
} from '@heroicons/react/24/outline';
import { UIExam } from '@/features/exams';
import { WorkflowStage } from '../types';
import { examReadiness } from '../../model/workflow';
import ModalWrapper from '../ModalWrapper';

const logger = getLogger('PublishingStep');

interface PublishingStepProps {
  exam: UIExam;
  setActiveStep: (step: WorkflowStage) => void;
  updateExam: (updates: Partial<UIExam>) => Promise<void>;
  // Add other props as needed
}

const PublishingStep: React.FC<PublishingStepProps> = ({ exam, setActiveStep, updateExam }) => {
  const [publishError, setPublishError] = useState('');
  const [showPublishConfirm, setShowPublishConfirm] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const [notificationStatus,setNotificationStatus]=useState<'loading'|'enabled'|'disabled'|'error'>('loading');
  const [notificationRetry,setNotificationRetry]=useState(0);
  useEffect(()=>{
    if(!showPublishConfirm)return;
    let cancelled=false;setNotificationStatus('loading');
    apiPost<{data:{id:string;enabled:boolean}[]|null}>('/school-admin/settings',{action:'fetchNotificationSettings'})
      .then(response=>{if(!cancelled)setNotificationStatus(response.data?.some(setting=>setting.id==='4'&&setting.enabled===false)?'disabled':'enabled');})
      .catch(()=>{if(!cancelled)setNotificationStatus('error');});
    return ()=>{cancelled=true;};
  },[showPublishConfirm,notificationRetry]);

  const publishResults = async () => {
    if (!confirmed || publishing || notificationStatus==='loading' || notificationStatus==='error') return;
    setPublishError('');
    if (!examReadiness(exam).moderationComplete) {
      setPublishError('Complete scheduling, invigilation, every learner mark and moderation approval before publishing.');
      return;
    }
    // Smart validation logic: Check if all subjects are ready for publishing
    const subjectsReadyForPublishing = exam.marks.filter(subjectMark => {
      // A subject is ready if:
      // 1. It has no moderation (clean marks) - automatically ready
      // 2. OR it has moderation and is approved (isModerated = true)
      
      // Count learners with moderation (original_marks different from current marks)
      const moderationCount = subjectMark.learnerMarks.filter(s => 
        (s.moderatedBy || (s.originalMarks != null && s.originalMarks !== s.marks)) && !s.isAbsent
      ).length;
      
      const hasModeration = moderationCount > 0;
      
      // If no moderation needed, it's automatically ready
      if (!hasModeration) return true;
      
      // If has moderation, check if it's approved
      return subjectMark.isModerated;
    }).length;

    if (exam.marks.length < exam.subjects.length) {
      setPublishError('Cannot publish: All subjects must have marks entered.');
      return;
    }

    if (subjectsReadyForPublishing < exam.marks.length) {
      const pendingSubjects = exam.marks.filter(subjectMark => {
        const moderationCount = subjectMark.learnerMarks.filter(s => 
          (s.moderatedBy || (s.originalMarks != null && s.originalMarks !== s.marks)) && !s.isAbsent
        ).length;
        const hasModeration = moderationCount > 0;
        return hasModeration && !subjectMark.isModerated;
      });
      
      setPublishError(`Cannot publish: The following subjects need moderation approval:\n${pendingSubjects.map(s => `• ${s.subjectName}`).join('\n')}`);
      return;
    }

    try {
      setPublishing(true);
      
      // Update exam status to published
      const updatedExam = {
        ...exam,
        status: "published" as const,
        publishedAt: new Date().toISOString()
      };
      
      await updateExam(updatedExam);
      setShowPublishConfirm(false);
      
      // Move to results view
      setActiveStep("results");
      
    } catch (error) {
      logger.error('Failed to publish results', error as Error);
      setPublishError(error instanceof Error && error.message.trim() ? error.message : 'Failed to publish results. Please try again.');
    } finally {
      setPublishing(false);
    }
  };

  // Calculate subjects ready for publishing using the same logic as publishResults
  const subjectsReadyForPublishing = exam.marks.filter(subjectMark => {
    const moderationCount = subjectMark.learnerMarks.filter(s => 
      (s.moderatedBy || (s.originalMarks != null && s.originalMarks !== s.marks)) && !s.isAbsent
    ).length;
    const hasModeration = moderationCount > 0;
    
    // Ready if: no moderation needed OR has moderation and is approved
    return !hasModeration || subjectMark.isModerated;
  }).length;
  
  const canPublish = examReadiness(exam).moderationComplete;

  return (
    <>
      {showPublishConfirm && (
        <ModalWrapper isOpen onClose={() => { if (!publishing) setShowPublishConfirm(false); }}
          title="Publish Exam Results" subtitle={`Review results for ${exam.name}`} size="lg"
          footer={<div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <button type="button" disabled={publishing} onClick={() => setShowPublishConfirm(false)} className="min-h-11 rounded-lg border border-gray-300 bg-white px-4 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
            <button type="button" onClick={publishResults} disabled={publishing || !confirmed || notificationStatus==='loading' || notificationStatus==='error'} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-green-600 px-4 text-sm font-medium text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:bg-gray-300">
              {publishing?<span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent"/>:<BellAlertIcon aria-hidden="true" className="h-4 w-4"/>}
              {publishing?'Publishing...':'Publish Results'}
            </button>
          </div>}
        >
          <div className="space-y-5">
            <WorkflowNotice message={publishError}/>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm leading-5">
              {[['Learners',String(exam.marks[0]?.learnerMarks.length||0)],['Subjects',String(exam.marks.length)],['Class',`${exam.grade}${exam.section?` ${exam.section}`:''}`],['Academic year',exam.academicYear]].map(([label,value])=><div key={label} className="min-w-0"><dt className="text-xs font-normal text-gray-500">{label}</dt><dd className="mt-1 break-words text-sm font-semibold text-gray-900">{value}</dd></div>)}
            </dl>
            <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4">
              <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-amber-600"/>
              <div className="space-y-1 text-sm leading-5 text-amber-900"><span className="block font-medium">Publishing locks these marks</span><span className="block">Learners will be able to view their results. Published marks cannot be edited, and this action cannot be undone.</span></div>
            </div>
            <div role="status" className={`rounded-lg border p-3 text-sm leading-5 ${notificationStatus==='disabled'||notificationStatus==='error'?'border-amber-200 bg-amber-50 text-amber-900':'border-gray-200 bg-gray-50 text-gray-700'}`}>
              {notificationStatus==='loading'&&'Checking result notification settings...'}
              {notificationStatus==='enabled'&&'Result Publishing is enabled. Learners in the selected classes will receive a notification when you publish.'}
              {notificationStatus==='disabled'&&'Result Publishing is turned off. Learners can view their results, but no notifications will be sent. To send notifications, enable and save Result Publishing in Settings > System Config before publishing.'}
              {notificationStatus==='error'&&<>Could not check result notification settings. <button type="button" onClick={()=>setNotificationRetry(value=>value+1)} className="underline underline-offset-2">Try again</button></>}
            </div>
            <label className="flex cursor-pointer items-start gap-3 text-sm leading-6 text-gray-700">
              <input type="checkbox" checked={confirmed} disabled={publishing} onChange={event=>setConfirmed(event.target.checked)} className="mt-1 h-4 w-4 shrink-0 rounded border-gray-300 text-green-600 focus:ring-green-600" required/>
              <span>I have reviewed all results and confirm they are ready to publish.</span>
            </label>
          </div>
        </ModalWrapper>
      )}

      <div className="space-y-8">
      {/* Enhanced Header */}
      <div className="bg-gradient-to-r from-green-50 to-blue-50 border border-green-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="p-3 bg-green-100 rounded-xl">
              <BellAlertIcon className="h-8 w-8 text-green-600" />
            </div>
            <div>
              <h3 className="text-xl sm:text-2xl font-bold text-gray-900">Publish Results</h3>
              <p className="text-sm text-gray-600 mt-1">
                Final step: Review and publish exam results to assigned learners
              </p>
              <div className="flex flex-wrap items-center gap-2 mt-2 text-xs text-gray-500">
                <span className="flex items-center gap-1">
                  <CalendarIcon className="h-3 w-3" />
                  {exam.name}
                </span>
                <span className="flex items-center gap-1">
                  <AcademicCapIcon className="h-3 w-3" />
                  Grade {exam.grade}{exam.section ? `-${exam.section}` : ''}
                </span>
                <span className="flex items-center gap-1">
                  <UserGroupIcon className="h-3 w-3" />
                  {exam.marks[0]?.learnerMarks.length || 0} Learners
                </span>
              </div>
            </div>
          </div>
          {exam.status === "published" ? (
            <div className="text-center">
              <span className="inline-flex items-center gap-2 px-4 py-2 bg-green-100 text-green-800 text-sm font-semibold rounded-full">
                <CheckCircleIcon className="h-5 w-5" />
                Published
              </span>
              <p className="text-xs text-gray-500 mt-1">
                {exam.publishedAt ? new Date(exam.publishedAt).toLocaleDateString() : 'N/A'}
              </p>
            </div>
          ) : (
            <div className="text-center">
              <span className="inline-flex items-center gap-2 px-4 py-2 bg-amber-100 text-amber-800 text-sm font-semibold rounded-full">
                <ClockIcon className="h-5 w-5" />
                Ready to Publish
              </span>
              <p className="text-xs text-gray-500 mt-1">
                Awaiting final approval
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Enhanced Pre-publish Checklist */}
      <div className="bg-white border border-gray-200 rounded-xl shadow-sm">
        <div className="p-6 border-b border-gray-100">
          <div className="flex items-center gap-3">
            <ShieldCheckIcon className="h-6 w-6 text-blue-600" />
            <div>
              <h4 className="text-lg font-semibold text-gray-900">Pre-Publication Checklist</h4>
              <p className="text-sm text-gray-500">Ensure all requirements are met before publishing</p>
            </div>
          </div>
        </div>
        
        <div className="p-6 space-y-4">
          {/* Marks Entry Check */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-gray-50 rounded-lg">
            <div className="flex items-center gap-3">
              {exam.marks.length === exam.subjects.length ? (
                <div className="p-2 bg-green-100 rounded-full">
                  <CheckCircleIcon className="h-5 w-5 text-green-600" />
                </div>
              ) : (
                <div className="p-2 bg-amber-100 rounded-full">
                  <ExclamationTriangleIcon className="h-5 w-5 text-amber-600" />
                </div>
              )}
              <div>
                <p className="font-medium text-gray-900">Marks Entry Complete</p>
                <p className="text-sm text-gray-500">All subjects must have marks entered</p>
              </div>
            </div>
            <div className="text-right">
              <p className="text-lg font-bold text-gray-900">{exam.marks.length}/{exam.subjects.length}</p>
              <p className="text-xs text-gray-500">Subjects</p>
            </div>
          </div>

          {/* Moderation Check */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-gray-50 rounded-lg">
            <div className="flex items-center gap-3">
              {subjectsReadyForPublishing === exam.marks.length ? (
                <div className="p-2 bg-green-100 rounded-full">
                  <CheckCircleIcon className="h-5 w-5 text-green-600" />
                </div>
              ) : (
                <div className="p-2 bg-amber-100 rounded-full">
                  <ExclamationTriangleIcon className="h-5 w-5 text-amber-600" />
                </div>
              )}
              <div>
                <p className="font-medium text-gray-900">Moderation Complete</p>
                <p className="text-sm text-gray-500">All subjects ready for publishing</p>
              </div>
            </div>
            <div className="text-right">
              <p className="text-lg font-bold text-gray-900">{subjectsReadyForPublishing}/{exam.marks.length}</p>
              <p className="text-xs text-gray-500">Ready</p>
            </div>
          </div>

          {/* Timetable Check */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-gray-50 rounded-lg">
            <div className="flex items-center gap-3">
              {exam.timetable.length > 0 ? (
                <div className="p-2 bg-green-100 rounded-full">
                  <CheckCircleIcon className="h-5 w-5 text-green-600" />
                </div>
              ) : (
                <div className="p-2 bg-amber-100 rounded-full">
                  <ExclamationTriangleIcon className="h-5 w-5 text-amber-600" />
                </div>
              )}
              <div>
                <p className="font-medium text-gray-900">Timetable Configured</p>
                <p className="text-sm text-gray-500">Exam schedule is set up</p>
              </div>
            </div>
            <div className="text-right">
              <p className="text-lg font-bold text-gray-900">{exam.timetable.length}</p>
              <p className="text-xs text-gray-500">Sessions</p>
            </div>
          </div>

          {/* Overall Status */}
          <div className={`p-4 rounded-lg border-2 ${canPublish ? 'bg-green-50 border-green-200' : 'bg-amber-50 border-amber-200'}`}>
            <div className="flex items-center gap-3">
              {canPublish ? (
                <CheckCircleIcon className="h-6 w-6 text-green-600" />
              ) : (
                <ExclamationTriangleIcon className="h-6 w-6 text-amber-600" />
              )}
              <div>
                <p className={`font-semibold ${canPublish ? 'text-green-900' : 'text-amber-900'}`}>
                  {canPublish ? '✅ Ready to Publish' : '⏳ Pending Requirements'}
                </p>
                <p className={`text-sm ${canPublish ? 'text-green-700' : 'text-amber-700'}`}>
                  {canPublish 
                    ? 'All requirements met. You can now publish the results.'
                    : 'Please complete all requirements before publishing.'
                  }
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Enhanced Results Preview */}
      <div className="bg-white border border-gray-200 rounded-xl shadow-sm">
        <div className="p-6 border-b border-gray-100">
          <div className="flex items-center gap-3">
            <ChartBarIcon className="h-6 w-6 text-purple-600" />
            <div>
              <h4 className="text-lg font-semibold text-gray-900">Results Preview</h4>
              <p className="text-sm text-gray-500">Performance summary across all subjects</p>
            </div>
          </div>
        </div>
        
        <div className="p-6">
          {exam.marks.length > 0 ? (
            <>
              {/* Overall Statistics */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                {(() => {
                  const totallearners = exam.marks[0]?.learnerMarks.length || 0;
                  const totalPresent = exam.marks.reduce((sum, subject) => 
                    sum + subject.learnerMarks.filter(s => !s.isAbsent).length, 0) / exam.marks.length;
                  const overallPassRate = exam.marks.reduce((sum, subject) => {
                    const subjectData = exam.subjects.find(s => s.id === subject.subjectId);
                    const presentlearners = subject.learnerMarks.filter(s => !s.isAbsent);
                    const passedlearners = presentlearners.filter(s => s.marks !== null && s.marks >= (subjectData?.passingMarks || 0));
                    return sum + (presentlearners.length > 0 ? (passedlearners.length / presentlearners.length) * 100 : 0);
                  }, 0) / exam.marks.length;
                  
                  return (
                    <>
                      <div className="text-center p-4 bg-blue-50 rounded-lg">
                        <p className="text-2xl font-bold text-blue-600">{totallearners}</p>
                        <p className="text-xs text-gray-600">Total Learners</p>
                      </div>
                      <div className="text-center p-4 bg-green-50 rounded-lg">
                        <p className="text-2xl font-bold text-green-600">{Math.round(totalPresent)}</p>
                        <p className="text-xs text-gray-600">Present</p>
                      </div>
                      <div className="text-center p-4 bg-purple-50 rounded-lg">
                        <p className="text-2xl font-bold text-purple-600">{Math.round(overallPassRate)}%</p>
                        <p className="text-xs text-gray-600">Pass Rate</p>
                      </div>
                      <div className="text-center p-4 bg-amber-50 rounded-lg">
                        <p className="text-2xl font-bold text-amber-600">{exam.marks.length}</p>
                        <p className="text-xs text-gray-600">Subjects</p>
                      </div>
                    </>
                  );
                })()}
              </div>

              {/* Subject-wise Performance */}
              <div className="space-y-4">
                <h5 className="font-medium text-gray-900">Subject-wise Performance</h5>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {exam.marks.map(subjectMark => {
                    const subject = exam.subjects.find(s => s.id === subjectMark.subjectId);
                    const presentlearners = subjectMark.learnerMarks.filter(s => !s.isAbsent);
                    const passedlearners = presentlearners.filter(s => s.marks !== null && s.marks >= (subject?.passingMarks || 0));
                    const passRate = presentlearners.length > 0 ? Math.round((passedlearners.length / presentlearners.length) * 100) : 0;
                    const avgMarks = presentlearners.length > 0 ? 
                      Math.round(presentlearners.reduce((sum, s) => sum + (s.marks || 0), 0) / presentlearners.length) : 0;
                    
                    // Check if subject has moderation
                    const moderationCount = subjectMark.learnerMarks.filter(s => 
                      (s.moderatedBy || (s.originalMarks != null && s.originalMarks !== s.marks)) && !s.isAbsent
                    ).length;
                    
                    return (
                      <div key={subjectMark.subjectId} className="bg-gradient-to-br from-gray-50 to-gray-100 rounded-lg p-4 border border-gray-200">
                        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                          <h6 className="font-semibold text-gray-900 text-sm">{subjectMark.subjectName}</h6>
                          {moderationCount > 0 && (
                            <span className="px-2 py-1 bg-purple-100 text-purple-700 text-xs rounded-full">
                              {moderationCount} moderated
                            </span>
                          )}
                        </div>
                        
                        <div className="grid grid-cols-2 gap-3 mb-3">
                          <div className="text-center">
                            <p className="text-xl font-bold text-gray-900">{passRate}%</p>
                            <p className="text-xs text-gray-500">Pass Rate</p>
                          </div>
                          <div className="text-center">
                            <p className="text-xl font-bold text-gray-900">{avgMarks}</p>
                            <p className="text-xs text-gray-500">Avg Marks</p>
                          </div>
                        </div>
                        
                        <div className="space-y-2 text-xs text-gray-600">
                          <div className="flex justify-between">
                            <span>Present:</span>
                            <span className="font-medium">{presentlearners.length}</span>
                          </div>
                          <div className="flex justify-between">
                            <span>Passed:</span>
                            <span className="font-medium text-green-600">{passedlearners.length}</span>
                          </div>
                          <div className="flex justify-between">
                            <span>Failed:</span>
                            <span className="font-medium text-red-600">{presentlearners.length - passedlearners.length}</span>
                          </div>
                        </div>
                        
                        <div className="mt-3 w-full bg-gray-200 rounded-full h-2">
                          <div 
                            className={`h-2 rounded-full transition-all ${
                              passRate >= 75 ? "bg-green-500" : 
                              passRate >= 50 ? "bg-amber-500" : "bg-red-500"
                            }`}
                            style={{ width: `${passRate}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <div className="text-center py-8 text-gray-500">
              <ChartBarIcon className="h-12 w-12 mx-auto mb-3 text-gray-300" />
              <p>No results data available</p>
            </div>
          )}
        </div>
      </div>

      {/* Enhanced Published Status */}
      {exam.status === "published" && (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm">
          <div className="p-6 border-b border-gray-100">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-100 rounded-full">
                <CheckCircleIcon className="h-6 w-6 text-green-600" />
              </div>
              <div>
                <h4 className="text-lg font-semibold text-green-900">Results Successfully Published</h4>
                <p className="text-sm text-gray-500">Results are now available to assigned learners</p>
              </div>
            </div>
          </div>
          
          <div className="p-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Publication Details */}
              <div className="space-y-4">
                <h5 className="font-medium text-gray-900">Publication Details</h5>
                <div className="space-y-3 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-600">Published Date:</span>
                    <span className="font-medium text-gray-900">
                      {exam.publishedAt ? new Date(exam.publishedAt).toLocaleDateString('en-US', {
                        year: 'numeric',
                        month: 'long',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit'
                      }) : 'N/A'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600">Total Learners:</span>
                    <span className="font-medium text-gray-900">{exam.marks[0]?.learnerMarks.length || 0}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600">Subjects Published:</span>
                    <span className="font-medium text-gray-900">{exam.marks.length}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-600">Status:</span>
                    <span className="inline-flex items-center gap-1 px-2 py-1 bg-green-100 text-green-800 text-xs font-medium rounded-full">
                      <CheckCircleIcon className="h-3 w-3" />
                      Live
                    </span>
                  </div>
                </div>
              </div>

              {/* Quick Actions */}
              <div className="space-y-4">
                <h5 className="font-medium text-gray-900">Quick Actions</h5>
                <div className="space-y-3">
                  <button 
                    onClick={() => setActiveStep("results")}
                    className="w-full px-4 py-3 text-sm font-medium text-green-700 bg-green-50 border border-green-200 rounded-lg hover:bg-green-100 inline-flex items-center justify-center gap-2"
                  >
                    <EyeIcon className="h-4 w-4" />
                    View Detailed Results
                  </button>
                  <button 
                    onClick={() => {
                      setActiveStep("results");
                    }}
                    className="w-full px-4 py-3 text-sm font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 inline-flex items-center justify-center gap-2"
                  >
                    <DocumentTextIcon className="h-4 w-4" />
                    View Report Cards
                  </button>
                  <button 
                    onClick={() => {
                      setActiveStep("results");
                    }}
                    className="w-full px-4 py-3 text-sm font-medium text-purple-700 bg-purple-50 border border-purple-200 rounded-lg hover:bg-purple-100 inline-flex items-center justify-center gap-2"
                  >
                    <ChartBarIcon className="h-4 w-4" />
                    View Analytics
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}



      {/* Enhanced Navigation */}
      <div className="bg-white border-t border-gray-200 p-6 mt-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button 
            onClick={() => setActiveStep("moderation")} 
            className="px-6 py-3 bg-gray-100 text-gray-700 rounded-xl hover:bg-gray-200 font-medium inline-flex items-center gap-2 transition-colors"
          >
            <ArrowLeftIcon className="h-5 w-5" />
            Back to Moderation
          </button>
          
          {exam.status === "published" ? (
            <div className="flex gap-3">
              <button
                onClick={() => setActiveStep("results")}
                className="px-6 py-3 bg-green-600 text-white rounded-xl hover:bg-green-700 font-medium inline-flex items-center gap-2 transition-colors"
              >
                <EyeIcon className="h-5 w-5" />
                View Detailed Results
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              {!canPublish && (
                <div className="text-right">
                  <p className="text-sm text-amber-600 font-medium">⏳ Pending Requirements</p>
                  <p className="text-xs text-gray-500">Complete checklist to publish</p>
                </div>
              )}
              <button
                onClick={() => { setConfirmed(false); setPublishError(''); setNotificationStatus('loading'); setShowPublishConfirm(true); }}
                disabled={!canPublish}
                className={`px-8 py-3 rounded-xl font-semibold inline-flex items-center gap-2 transition-all ${
                  canPublish 
                    ? 'bg-green-600 text-white hover:bg-green-700 shadow-lg hover:shadow-xl' 
                    : 'bg-gray-300 text-gray-500 cursor-not-allowed'
                }`}
              >
                <BellAlertIcon className="h-5 w-5" />
                {canPublish ? 'Publish Results' : 'Cannot Publish Yet'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
    </>
  );
};

export default PublishingStep;
