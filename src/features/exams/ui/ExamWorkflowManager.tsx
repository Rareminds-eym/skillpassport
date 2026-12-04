import * as React from 'react';
import { useState, useCallback, useMemo } from 'react';
import { UIExam, UIlearnerMark, useExams } from '@/features/exams';
import { WorkflowStage } from './types';
import ModalWrapper from './ModalWrapper';
import WorkflowStepper from './WorkflowStepper';
import ExamCreationStep from './workflow/ExamCreationStep';
import TimetableStep from './workflow/TimetableStep';
import InvigilationStep from './workflow/InvigilationStep';
import MarksEntryStep from './workflow/MarksEntryStep';
import ModerationStep from './workflow/ModerationStep';
import PublishingStep from './workflow/PublishingStep';
import ResultsStep from './workflow/ResultsStep';
import { examReadiness, timetableHasUnpublishedChanges } from '../model/workflow';

type ExamWorkflowManagerProps = Pick<ReturnType<typeof useExams>,
  'teachers' | 'rooms' | 'allSchoolRooms' | 'loadlearners' | 'createTimetableEntry' |
  'deleteTimetableEntry' | 'createInvigilationAssignment' | 'deleteInvigilationAssignment' | 'saveInvigilation' |
  'saveMarks' | 'moderateMarks' | 'approveSubjectModeration' | 'getClassRoom' | 'loadData'> & {
  exam: UIExam;
  onUpdate: (exam: UIExam) => Promise<void>;
  onClose: () => void;
  learners: UIlearnerMark[];
  currentUserId?: string;
};

const ExamWorkflowManager: React.FC<ExamWorkflowManagerProps> = (props) => {
  const { exam, onUpdate, onClose } = props;

  // Determine the appropriate initial step based on exam state
  const getInitialStep = useCallback((): WorkflowStage => {
    const ready = examReadiness(exam);
    if (exam.status === 'published') return 'results';
    if (!ready.timetableComplete || !exam.timetablePublishedAt) return 'timetable';
    if (!ready.assignmentsComplete) return 'invigilation';
    if (!ready.marksEntryOpen) return 'marks';
    if (!ready.marksComplete) return 'marks';
    return ready.moderationComplete ? 'publishing' : 'moderation';
  }, [exam]);

  const [activeStep, setActiveStep] = useState<WorkflowStage>(() => getInitialStep());
  const [localExam, setLocalExam] = useState(exam);

  React.useEffect(() => {const timer=window.setInterval(()=>setLocalExam(current=>({...current})),30000);return ()=>window.clearInterval(timer);},[]);

  // Keep localExam in sync with the exam prop (which comes from global state)
  React.useEffect(() => {
    setLocalExam(exam);
  }, [exam]);

  const updateExam = useCallback(async (updates: Partial<UIExam>) => {
    const updated = { ...localExam, ...updates };
    await onUpdate(updated);
    setLocalExam(updated);
  }, [localExam, onUpdate]);

  const commonProps = useMemo(() => ({
    ...props,
    exam: localExam,
    updateExam,
    setActiveStep,
  }), [localExam, updateExam, props]);

  const renderStepContent = useCallback(() => {
    switch (activeStep) {
      case "creation":
        return <ExamCreationStep {...commonProps} />;
      case "timetable":
        return <TimetableStep {...commonProps} />;
      case "invigilation":
        return <InvigilationStep {...commonProps} />;
      case "marks":
        return examReadiness(localExam).marksEntryOpen ? <MarksEntryStep {...commonProps} /> : (
          <section className="space-y-5 rounded-xl border border-gray-200 bg-white p-4 sm:p-6">
            <div>
              <h3 className="text-lg font-semibold text-gray-900">Enter Learner Marks</h3>
              <p className="mt-1 text-sm text-gray-500">Enter and submit marks for each subject.</p>
            </div>
            <div role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm leading-6 text-blue-900">
              <p className="font-medium">Marks entry is not available yet</p>
              <p>{!localExam.timetablePublishedAt || timetableHasUnpublishedChanges(localExam)
                ? 'Publish the latest timetable first. Marks entry will be enabled after all scheduled exams have ended (IST).'
                : !examReadiness(localExam).assignmentsComplete
                  ? 'Assign invigilators first. Marks entry will be enabled after all scheduled exams have ended (IST).'
                  : 'You can enter learner marks after all scheduled exams have ended (IST). Marks entry will become available automatically.'}</p>
            </div>
            <button type="button" onClick={() => setActiveStep('invigilation')} className="min-h-11 rounded-lg bg-gray-100 px-4 text-sm font-medium text-gray-700 hover:bg-gray-200">Back to invigilation</button>
          </section>
        );
      case "moderation":
        return (
          <ModerationStep 
            exam={localExam}
            setActiveStep={setActiveStep}
            moderateMarks={props.moderateMarks}
            approveSubjectModeration={props.approveSubjectModeration}
            loadData={props.loadData}
            currentUserId={props.currentUserId}
          />
        );
      case "publishing":
        return (
          <PublishingStep 
            exam={localExam}
            setActiveStep={setActiveStep}
            updateExam={updateExam}
          />
        );
      case "results":
        return (
          <ResultsStep 
            exam={localExam}
            setActiveStep={setActiveStep}
          />
        );
      default:
        return <ExamCreationStep {...commonProps} />;
    }
  }, [activeStep, commonProps, localExam, updateExam, props]);

  return (
    <ModalWrapper
      isOpen={true}
      onClose={onClose}
      title={localExam.name}
      subtitle="Manage exam workflow"
      size="full"
    >
      <div className="flex flex-col h-full space-y-6">
        {/* Workflow Stepper */}
        <div className="flex-shrink-0">
          <WorkflowStepper exam={localExam} activeStep={activeStep} onStepClick={setActiveStep} />
        </div>

        {/* Content Area */}
        <div className="flex-1 bg-white border border-gray-200 rounded-xl overflow-hidden">
          <div className="h-full overflow-y-auto p-4 sm:p-6">
            {renderStepContent()}
          </div>
        </div>
      </div>
    </ModalWrapper>
  );
};

export default ExamWorkflowManager;
