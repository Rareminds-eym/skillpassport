import React, { useEffect, useRef } from 'react';
import {
  DocumentCheckIcon,
  CalendarIcon,
  UserGroupIcon,
  ClipboardDocumentListIcon,
  ShieldCheckIcon,
  BellAlertIcon,
  EyeIcon,
  CheckIcon,
} from '@heroicons/react/24/outline';
import { UIExam } from '@/features/exams';
import { WorkflowStage } from './types';
import { examReadiness } from '../model/workflow';

interface WorkflowStepperProps {
  exam: UIExam;
  onStepClick: (step: WorkflowStage) => void;
  activeStep: WorkflowStage;
}

const WorkflowStepper: React.FC<WorkflowStepperProps> = ({ exam, onStepClick, activeStep }) => {
  const selectedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const align = () => selectedButton.current?.scrollIntoView({ block: 'nearest', inline: 'center' });
    align();
    window.addEventListener('resize', align);
    return () => window.removeEventListener('resize', align);
  }, [activeStep]);
  const steps = [
    { key: "creation" as WorkflowStage, label: "Exam Setup", icon: DocumentCheckIcon, description: "Basic details & subjects" },
    { key: "timetable" as WorkflowStage, label: "Timetable", icon: CalendarIcon, description: "Schedule exam sessions" },
    { key: "invigilation" as WorkflowStage, label: "Invigilation", icon: UserGroupIcon, description: "Assign teachers" },
    { key: "marks" as WorkflowStage, label: "Marks Entry", icon: ClipboardDocumentListIcon, description: "Enter learner marks" },
    { key: "moderation" as WorkflowStage, label: "Moderation", icon: ShieldCheckIcon, description: "Review & approve" },
    { key: "publishing" as WorkflowStage, label: "Publish", icon: BellAlertIcon, description: "Release results" },
    { key: "results" as WorkflowStage, label: "View Results", icon: EyeIcon, description: "View published results" },
  ];

  const ready = examReadiness(exam);
  const isStepClickable = (step: WorkflowStage) => exam.status === 'published' ||
    ['creation', 'timetable'].includes(step) ||
    (step === 'invigilation' && ready.timetableComplete) ||
    (step === 'marks' && ready.assignmentsComplete) ||
    (['moderation', 'publishing'].includes(step) && ready.marksComplete);
  const getStepStatus = (step: WorkflowStage) => {
    if (step === activeStep) return 'current';
    if (exam.status === 'published') return step === 'results' ? 'current' : 'completed';
    if (step === 'creation' || (step === 'timetable' && ready.timetableComplete) ||
      (step === 'invigilation' && ready.assignmentsComplete) ||
      (step === 'marks' && ready.marksComplete) || (step === 'moderation' && ready.moderationComplete)) return 'completed';
    return 'locked';
  };

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-6 shadow-sm">
      <h3 className="text-sm font-semibold text-gray-700 mb-4">Exam Workflow Progress</h3>
      <div className="flex gap-2 overflow-x-auto py-2 sm:grid sm:grid-cols-3 lg:grid-cols-7 sm:gap-3 sm:overflow-visible">
        {steps.map((step) => {
          const status = getStepStatus(step.key);
          const Icon = step.icon;
          const isClickable = isStepClickable(step.key);

          return (
            <button
              key={step.key}
              ref={step.key === activeStep ? selectedButton : undefined}
              aria-current={step.key === activeStep ? 'step' : undefined}
              onClick={() => isClickable && onStepClick(step.key)}
              disabled={!isClickable}
              className={`
                relative min-w-[8.5rem] shrink-0 p-3 sm:min-w-0 sm:p-4 rounded-xl border-2 transition-all text-left
                ${status === "completed" ? "bg-green-50 border-green-500 hover:bg-green-100" : ""}
                ${status === "current" ? "bg-indigo-50 border-indigo-500 hover:bg-indigo-100" : ""}
                ${status === "locked" && !isClickable ? "bg-gray-50 border-gray-200 opacity-50 cursor-not-allowed" : ""}
                ${isClickable ? "cursor-pointer" : ""}
              `}
            >
              {status === "completed" && (
                <div className="absolute -top-2 -right-2 w-6 h-6 bg-green-500 rounded-full flex items-center justify-center">
                  <CheckIcon className="h-4 w-4 text-white" />
                </div>
              )}
              <div className={`
                w-10 h-10 rounded-lg flex items-center justify-center mb-2
                ${status === "completed" ? "bg-green-100" : ""}
                ${status === "current" ? "bg-indigo-100" : ""}
                ${status === "locked" ? "bg-gray-100" : ""}
              `}>
                <Icon className={`h-5 w-5 ${
                  status === "completed" ? "text-green-600" : 
                  status === "current" ? "text-indigo-600" : 
                  "text-gray-400"
                }`} />
              </div>
              <p className={`text-sm font-semibold mb-1 ${
                status === "completed" ? "text-green-900" : 
                status === "current" ? "text-indigo-900" : 
                "text-gray-500"
              }`}>
                {step.label}
              </p>
              <p className="hidden text-xs text-gray-500 sm:block">{step.description}</p>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default WorkflowStepper;
