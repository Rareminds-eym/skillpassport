/* eslint-disable @typescript-eslint/no-explicit-any */
import { useAuthStore } from '@/shared/model/authStore';
import { apiPost } from '@/shared/api/apiClient';
import { exportCurriculum } from "@/features/college-admin";
import { curriculumService } from "@/features/school-admin";
import {
    AcademicCapIcon,
    ArchiveBoxIcon,
    ArrowDownTrayIcon,
    ArrowPathIcon,
    ArrowUpIcon,
    BookOpenIcon,
    CheckCircleIcon,
    CheckIcon,
    ClockIcon,
    DocumentCheckIcon,
    DocumentDuplicateIcon,
    ExclamationTriangleIcon,
    InformationCircleIcon,
    PencilSquareIcon,
    PlusCircleIcon,
    TrashIcon,
    XMarkIcon
} from "@heroicons/react/24/outline";
import React, { useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { SearchBar } from '@/shared/ui';
import { getLogger } from '@/shared/config/logging';


const logger = getLogger('school-admin-curriculum-builder');

function AddSchoolConfiguration({ label, onCreate, onCreated }: {
  label: string; onCreate: (name: string) => Promise<any>; onCreated?: (value: any) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const create = async () => {
    if (name.trim().length < 2) { setError('Enter at least 2 characters.'); return; }
    setSaving(true); setError('');
    try { const value = await onCreate(name.trim()); onCreated?.(value); setName(''); setOpen(false); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not save. Try again.'); }
    finally { setSaving(false); }
  };
  return <div className="mt-2 mb-3">
    {!open ? <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-9 items-center gap-1 text-sm font-medium text-indigo-600 hover:text-indigo-800">
      <PlusCircleIcon className="h-4 w-4" />Add {label}
    </button> : <div className="space-y-2">
      <label className="block text-sm text-gray-700">New {label}
        <input autoFocus value={name} maxLength={100} disabled={saving} onChange={e => setName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void create(); } }}
          className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
      </label>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={saving} onClick={() => void create()} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">{saving ? 'Saving...' : 'Save'}</button>
        <button type="button" disabled={saving} onClick={() => { setOpen(false); setError(''); setName(''); }} className="px-2 py-2 text-sm text-gray-600">Cancel</button>
      </div>
    </div>}
  </div>;
}

/* ==============================
   TYPES & INTERFACES
   ============================== */
interface Chapter {
  id: string;
  name: string;
  code?: string; // Chapter Code/Number
  description: string;
  order: number;
  estimatedDuration?: number; // Duration in hours
  durationUnit?: "hours" | "weeks"; // Unit for duration
}

interface AssessmentMapping {
  assessmentType: string;
  weightage?: number; // Weightage percentage for this assessment type
}

interface LearningOutcome {
  id: string;
  chapterId: string;
  outcome: string;
  assessmentMappings: AssessmentMapping[]; // Multiple assessment type mappings
  bloomLevel?: string; // Bloom's Taxonomy level
}

interface AssessmentType {
  id: string;
  name: string;
  description: string;
}

interface Curriculum {
  id: string;
  subject: string;
  class: string;
  academicYear: string; // Academic Year
  chapters: Chapter[];
  learningOutcomes: LearningOutcome[];
  assessmentTypes: AssessmentType[];
  status: "draft" | "pending_approval" | "approved" | "rejected";
  lastModified: string;
  createdBy: string; // Teacher ID (required)
  approvedBy?: string; // Academic Coordinator ID
  approvalDate?: string;
  rejectionReason?: string;
}

/* ==============================
   MODAL WRAPPER COMPONENT
   ============================== */
const ModalWrapper = ({
  title,
  subtitle,
  children,
  isOpen,
  onClose,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  isOpen: boolean;
  onClose: () => void;
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex min-h-screen items-center justify-center p-4">
        <div
          className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm transition-opacity"
          onClick={onClose}
          aria-hidden="true"
        />
        <div className="relative w-full max-w-2xl transform overflow-hidden rounded-2xl bg-white shadow-2xl transition-all">
          <div className="flex items-start justify-between border-b border-gray-100 px-6 py-5">
            <div className="flex-1">
              <h2 className="text-xl font-semibold text-gray-900">{title}</h2>
              {subtitle && (
                <p className="mt-1 text-sm text-gray-500">{subtitle}</p>
              )}
            </div>
            <button
              onClick={onClose}
              className="ml-4 rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
              aria-label="Close"
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>
          <div className="p-6">{children}</div>
        </div>
      </div>
    </div>
  );
};

/* ==============================
   STATS CARD COMPONENT
   ============================== */
const StatsCard = ({
  label,
  value,
  icon: Icon,
  color = "blue",
}: {
  label: string;
  value: number | string;
  icon: any;
  color?: "blue" | "green" | "purple" | "amber" | "red";
}) => {
  const colorClasses = {
    blue: "bg-blue-50 text-blue-600 border-blue-200",
    green: "bg-green-50 text-green-600 border-green-200",
    purple: "bg-purple-50 text-purple-600 border-purple-200",
    amber: "bg-amber-50 text-amber-600 border-amber-200",
    red: "bg-red-50 text-red-600 border-red-200",
  };

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <div className="flex-1">
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">
            {label}
          </p>
          <p className="text-2xl font-bold text-gray-900">{value}</p>
        </div>
        <div
          className={`p-3 rounded-xl border ${colorClasses[color]} transition-colors`}
        >
          <Icon className="h-5 w-5" />
        </div>
      </div>
    </div>
  );
};

/* ==============================
   ADD CHAPTER MODAL
   ============================== */
const AddChapterModal = ({
  isOpen,
  onClose,
  onCreated,
  editChapter,
}: {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (chapter: Chapter) => void | Promise<void>;
  editChapter?: Chapter | null;
}) => {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [description, setDescription] = useState("");
  const [estimatedDuration, setEstimatedDuration] = useState("");
  const [durationUnit, setDurationUnit] = useState<"hours" | "weeks">("hours");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (editChapter) {
      setName(editChapter.name);
      setCode(editChapter.code || "");
      setDescription(editChapter.description);
      setEstimatedDuration(editChapter.estimatedDuration?.toString() || "");
      setDurationUnit(editChapter.durationUnit || "hours");
    } else {
      setName("");
      setCode("");
      setDescription("");
      setEstimatedDuration("");
      setDurationUnit("hours");
    }
  }, [editChapter, isOpen]);

  const resetForm = () => {
    setName("");
    setCode("");
    setDescription("");
    setEstimatedDuration("");
    setDurationUnit("hours");
    setError(null);
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleSubmit = async () => {
    if (!name || name.length < 3) {
      setError("Chapter name must be at least 3 characters long");
      return;
    }

    setError(null);
    setSubmitting(true);

    try {
      await onCreated({
        id: editChapter?.id || Date.now().toString(),
        name: name.trim(),
        code: code.trim() || undefined,
        description: description.trim(),
        order: editChapter?.order || 0,
        estimatedDuration: estimatedDuration ? parseInt(estimatedDuration) : undefined,
        durationUnit: estimatedDuration ? durationUnit : undefined,
      });
      handleClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={handleClose}
      title={editChapter ? "Edit Chapter" : "Add New Chapter"}
      subtitle={
        editChapter
          ? "Update chapter details"
          : "Add a new chapter to your curriculum"
      }
    >
      {error && (
        <div className="mb-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4">
          <ExclamationTriangleIcon className="h-5 w-5 flex-shrink-0 text-red-600 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm font-medium text-red-800">{error}</p>
          </div>
        </div>
      )}

      <div className="space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="md:col-span-2">
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Chapter Name <span className="text-red-500">*</span>
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={`w-full rounded-lg border ${
                error ? "border-red-300" : "border-gray-300"
              } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors`}
              placeholder="e.g., Introduction to Algebra"
            />
            <p className="mt-1 text-xs text-gray-500">Minimum 3 characters</p>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Chapter Code/Number
            </label>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
              placeholder="e.g., CH-01 or 1.1"
            />
            <p className="mt-1 text-xs text-gray-500">Optional identifier</p>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Estimated Duration
            </label>
            <div className="flex gap-2">
              <input
                type="number"
                value={estimatedDuration}
                onChange={(e) => setEstimatedDuration(e.target.value)}
                className="flex-1 rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
                placeholder="e.g., 8"
                min="1"
              />
              <select
                value={durationUnit}
                onChange={(e) => setDurationUnit(e.target.value as "hours" | "weeks")}
                className="rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
              >
                <option value="hours">Hours</option>
                <option value="weeks">Weeks</option>
              </select>
            </div>
            <p className="mt-1 text-xs text-gray-500">Optional teaching time</p>
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Description
          </label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={4}
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors resize-none"
            placeholder="Brief description of what this chapter covers..."
          />
        </div>
      </div>

      <div className="mt-8 flex justify-end gap-3">
        <button
          onClick={handleClose}
          disabled={submitting}
          className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={submitting}
          className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:bg-indigo-400 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-2"
        >
          {submitting ? (
            <>
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              {editChapter ? "Updating..." : "Adding..."}
            </>
          ) : (
            <>
              <CheckIcon className="h-4 w-4" />
              {editChapter ? "Update Chapter" : "Add Chapter"}
            </>
          )}
        </button>
      </div>
    </ModalWrapper>
  );
};

/* ==============================
   ADD LEARNING OUTCOME MODAL
   ============================== */
const AddLearningOutcomeModal = ({
  isOpen,
  onClose,
  onCreated,
  chapters,
  editOutcome,
  assessmentTypes,
  onCreateAssessmentType,
  selectedChapterForOutcome,
}: {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (outcome: LearningOutcome) => void | Promise<void>;
  chapters: Chapter[];
  editOutcome?: LearningOutcome | null;
  assessmentTypes: AssessmentType[];
  onCreateAssessmentType?: (name: string) => Promise<AssessmentType>;
  selectedChapterForOutcome?: string | null;
}) => {
  const bloomLevels = [
    "Remember",
    "Understand",
    "Apply",
    "Analyze",
    "Evaluate",
    "Create",
  ];

  const [chapterId, setChapterId] = useState("");
  const [outcome, setOutcome] = useState("");
  const [bloomLevel, setBloomLevel] = useState("");
  const [assessmentMappings, setAssessmentMappings] = useState<AssessmentMapping[]>([]);
  const [currentAssessmentType, setCurrentAssessmentType] = useState("");
  const [currentWeightage, setCurrentWeightage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (editOutcome) {
      setChapterId(editOutcome.chapterId);
      setOutcome(editOutcome.outcome);
      setBloomLevel(editOutcome.bloomLevel || "");
      setAssessmentMappings(editOutcome.assessmentMappings || []);
    } else {
      // If opened from a specific chapter, pre-select it
      setChapterId(selectedChapterForOutcome || "");
      setOutcome("");
      setBloomLevel("");
      setAssessmentMappings([]);
    }
    setCurrentAssessmentType("");
    setCurrentWeightage("");
  }, [editOutcome, isOpen, selectedChapterForOutcome]);

  const resetForm = () => {
    setChapterId("");
    setOutcome("");
    setBloomLevel("");
    setAssessmentMappings([]);
    setCurrentAssessmentType("");
    setCurrentWeightage("");
    setError(null);
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleAddAssessmentMapping = () => {
    if (!currentAssessmentType) {
      setError("Please select an assessment type");
      return;
    }

    // Check if already added
    if (assessmentMappings.some(m => m.assessmentType === currentAssessmentType)) {
      setError("This assessment type is already added");
      return;
    }

    if (currentWeightage && (!Number.isFinite(Number(currentWeightage)) || Number(currentWeightage) < 0 || Number(currentWeightage) > 100)) {
      setError('Weightage must be between 0 and 100.'); return;
    }
    const newMapping: AssessmentMapping = {
      assessmentType: currentAssessmentType,
      weightage: currentWeightage ? parseFloat(currentWeightage) : undefined,
    };

    setAssessmentMappings([...assessmentMappings, newMapping]);
    setCurrentAssessmentType("");
    setCurrentWeightage("");
    setError(null);
  };

  const handleRemoveAssessmentMapping = (assessmentType: string) => {
    setAssessmentMappings(assessmentMappings.filter(m => m.assessmentType !== assessmentType));
  };

  const handleSubmit = async () => {
    if (!chapterId) {
      setError("Please select a chapter");
      return;
    }
    if (!outcome.trim()) {
      setError("Learning Outcome required.");
      return;
    }
    if (assessmentMappings.length === 0) {
      setError("Please add at least one assessment type mapping");
      return;
    }

    setError(null);
    setSubmitting(true);

    try {
      await onCreated({
        id: editOutcome?.id || Date.now().toString(),
        chapterId,
        outcome: outcome.trim(),
        assessmentMappings,
        bloomLevel: bloomLevel || undefined,
      });
      handleClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={handleClose}
      title={editOutcome ? "Edit Learning Outcome" : "Add Learning Outcome"}
      subtitle={
        editOutcome
          ? "Update learning outcome details"
          : "Define what learners should achieve"
      }
    >
      {error && (
        <div className="mb-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4">
          <ExclamationTriangleIcon className="h-5 w-5 flex-shrink-0 text-red-600 mt-0.5" />
          <div className="flex-1">
            <p className="text-sm font-medium text-red-800">{error}</p>
          </div>
        </div>
      )}

      <div className="space-y-5">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Select Chapter <span className="text-red-500">*</span>
          </label>
          <select
            value={chapterId}
            onChange={(e) => setChapterId(e.target.value)}
            className={`w-full rounded-lg border ${
              error && !chapterId ? "border-red-300" : "border-gray-300"
            } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors`}
          >
            <option value="">Choose a chapter</option>
            {chapters.map((chapter) => (
              <option key={chapter.id} value={chapter.id}>
                {chapter.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Learning Outcome <span className="text-red-500">*</span>
          </label>
          <textarea
            value={outcome}
            onChange={(e) => setOutcome(e.target.value)}
            rows={4}
            className={`w-full rounded-lg border ${
              error && !outcome.trim() ? "border-red-300" : "border-gray-300"
            } px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors resize-none`}
            placeholder="Describe what learners should be able to do after this chapter..."
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Bloom's Taxonomy Level
          </label>
          <select
            value={bloomLevel}
            onChange={(e) => setBloomLevel(e.target.value)}
            className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
          >
            <option value="">Select Bloom's Level (Optional)</option>
            {bloomLevels.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-gray-500">
            Cognitive complexity level for this outcome
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Assessment Type Mappings <span className="text-red-500">*</span>
          </label>
          <p className="text-xs text-gray-500 mb-3">
            Map this learning outcome to one or more assessment types
          </p>

          {onCreateAssessmentType && <AddSchoolConfiguration label="assessment type" onCreate={onCreateAssessmentType}
            onCreated={type => setCurrentAssessmentType(type.name)} />}
          {assessmentTypes.length === 0 && <p className="mb-3 text-sm text-gray-600">No assessment types are configured for this school. Add a type to map this learning outcome.</p>}

          {/* Add Assessment Mapping */}
          <div className="p-4 bg-gray-50 rounded-lg border border-gray-200 mb-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">
                  Assessment Type
                </label>
                <select
                  value={currentAssessmentType}
                  onChange={(e) => setCurrentAssessmentType(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
                >
                  <option value="">{assessmentTypes.length ? "Select Type" : "No assessment types configured"}</option>
                  {assessmentTypes.map((type) => (
                    <option key={type.id} value={type.name}>
                      {type.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-600 mb-1">
                  Weightage % (Optional)
                </label>
                <input
                  type="number"
                  value={currentWeightage}
                  onChange={(e) => setCurrentWeightage(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
                  placeholder="e.g., 20"
                  min="0"
                  max="100"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={handleAddAssessmentMapping}
              disabled={!currentAssessmentType}
              className="w-full px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm font-medium inline-flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <PlusCircleIcon className="h-4 w-4" />
              Add Assessment Mapping
            </button>
          </div>

          {/* Display Added Mappings */}
          {assessmentMappings.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-gray-600 mb-2">
                Added Mappings ({assessmentMappings.length}):
              </p>
              {assessmentMappings.map((mapping, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between p-3 bg-indigo-50 border border-indigo-200 rounded-lg"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex items-center justify-center w-6 h-6 bg-indigo-600 text-white rounded-full text-xs font-bold">
                      {idx + 1}
                    </span>
                    <div>
                      <p className="text-sm font-medium text-gray-900">
                        {mapping.assessmentType}
                      </p>
                      {mapping.weightage && (
                        <p className="text-xs text-gray-600">
                          Weightage: {mapping.weightage}%
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveAssessmentMapping(mapping.assessmentType)}
                    className="p-1.5 text-red-600 hover:bg-red-100 rounded-lg transition-colors"
                    title="Remove mapping"
                  >
                    <XMarkIcon className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {assessmentMappings.length === 0 && (
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg">
              <p className="text-sm text-amber-800">
                ⚠️ Please add at least one assessment type mapping
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="mt-8 flex justify-end gap-3">
        <button
          onClick={handleClose}
          disabled={submitting}
          className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={submitting}
          className="rounded-lg bg-green-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:bg-green-400 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-2"
        >
          {submitting ? (
            <>
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              {editOutcome ? "Updating..." : "Adding..."}
            </>
          ) : (
            <>
              <CheckIcon className="h-4 w-4" />
              {editOutcome ? "Update Outcome" : "Add Outcome"}
            </>
          )}
        </button>
      </div>
    </ModalWrapper>
  );
};

/* ==============================
   CHAPTER CARD COMPONENT
   ============================== */
const ChapterCard = ({
  chapter,
  index,
  outcomesCount,
  onEdit,
  onDelete,
  onAddOutcome,
}: {
  chapter: Chapter;
  index: number;
  outcomesCount: number;
  onEdit: () => void;
  onDelete: () => void;
  onAddOutcome: () => void;
}) => {
  return (
    <div className="group relative rounded-lg border-2 border-gray-200 bg-white p-5 transition-all duration-200 hover:border-indigo-300 hover:shadow-md">
      <div className="flex items-start justify-between gap-4 mb-3">
        <div className="flex items-start gap-3 flex-1">
          <div className="flex-shrink-0 flex items-center justify-center h-10 w-10 rounded-lg bg-indigo-100 text-indigo-600 font-bold text-sm">
            {index + 1}
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-base font-semibold text-gray-900 mb-1 line-clamp-1">
              {chapter.name}
            </h3>
            {chapter.description && (
              <p className="text-sm text-gray-600 line-clamp-2">
                {chapter.description}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-between mt-4 pt-4 border-t border-gray-100">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-600">
          <AcademicCapIcon className="h-4 w-4" />
          {outcomesCount} Outcome{outcomesCount !== 1 ? "s" : ""}
        </span>

        <div className="flex items-center gap-1">
          <button
            onClick={onAddOutcome}
            className="p-2 text-green-600 hover:bg-green-50 rounded-lg transition-colors"
            title="Add Learning Outcome"
          >
            <PlusCircleIcon className="h-4 w-4" />
          </button>
          <button
            onClick={onEdit}
            className="p-2 text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
            title="Edit Chapter"
          >
            <PencilSquareIcon className="h-4 w-4" />
          </button>
          <button
            onClick={onDelete}
            className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
            title="Delete Chapter"
          >
            <TrashIcon className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
};



/* ==============================
   COPY CURRICULUM MODAL
   ============================== */
const CopyCurriculumModal = ({
  isOpen,
  onClose,
  onCopy,
  currentSubject,
  currentClass,
  currentAcademicYear,
  subjects,
  classes,
  academicYears,
  educatorData,
}: {
  isOpen: boolean;
  onClose: () => void;
  onCopy: (sourceCurriculumId: string, targetSubject: string, targetClass: string, targetAcademicYear: string, overwriteExisting?: boolean) => Promise<void>;
  currentSubject: string;
  currentClass: string;
  currentAcademicYear: string;
  subjects: string[];
  classes: string[];
  academicYears: string[];
  educatorData: any;
}) => {
  const [sourceAcademicYear, setSourceAcademicYear] = useState("");
  const [sourceClass, setSourceClass] = useState("");
  const [sourceSubject, setSourceSubject] = useState("");
  const [targetAcademicYear, setTargetAcademicYear] = useState(currentAcademicYear);
  const [targetClass, setTargetClass] = useState(currentClass);
  const [targetSubject, setTargetSubject] = useState(currentSubject);
  const [availableCurriculums, setAvailableCurriculums] = useState<any[]>([]);
  const [selectedCurriculumId, setSelectedCurriculumId] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [curriculumPreview, setCurriculumPreview] = useState<any>(null);
  const [showOverwriteConfirm, setShowOverwriteConfirm] = useState(false);
  const [existingCurriculumInfo, setExistingCurriculumInfo] = useState<any>(null);
  const [availableSourceClasses, setAvailableSourceClasses] = useState<string[]>([]);
  const [availableTargetClasses, setAvailableTargetClasses] = useState<string[]>([]);
  const [loadingSourceClasses, setLoadingSourceClasses] = useState(false);
  const [loadingTargetClasses, setLoadingTargetClasses] = useState(false);

  // Reset form when modal opens
  useEffect(() => {
    if (isOpen) {
      setSourceAcademicYear("");
      setSourceClass("");
      setSourceSubject("");
      setTargetAcademicYear(currentAcademicYear);
      setTargetClass(currentClass);
      setTargetSubject(currentSubject);
      setAvailableCurriculums([]);
      setSelectedCurriculumId("");
      setError(null);
      setCurriculumPreview(null);
      setAvailableSourceClasses([]);
      setAvailableTargetClasses([]);
    }
  }, [isOpen, currentAcademicYear, currentClass, currentSubject]);

  // Fetch available source classes when source academic year changes
  useEffect(() => {
    const fetchSourceClasses = async () => {
      if (!sourceAcademicYear || !educatorData) {
        setAvailableSourceClasses([]);
        return;
      }

      setLoadingSourceClasses(true);
      try {

        const normalizedYear = sourceAcademicYear.replace(/\s+/g, '');
        
        const classResp: any = await apiPost('/school-admin/curriculum', {
          action: 'getClassesBySchool',
          schoolId: educatorData.school_id,
        });
        const classData = classResp.data || [];

        const filteredData = classData.filter((c: any) => 
          c.academic_year.replace(/\s+/g, '') === normalizedYear
        );

        if (!filteredData || filteredData.length === 0) {
          logger.info('No source classes found', { academicYear: sourceAcademicYear });
          setAvailableSourceClasses([]);
          return;
        }

        const uniqueGrades = [...new Set(filteredData.map((c: any) => c.grade))]
          .sort((a: any, b: any) => parseInt(a) - parseInt(b));
        logger.info('Found source classes', { count: uniqueGrades.length, academicYear: sourceAcademicYear });
        setAvailableSourceClasses(uniqueGrades);
      } catch (err) {
        logger.error('Error fetching source classes', err as Error);
        setAvailableSourceClasses([]);
      } finally {
        setLoadingSourceClasses(false);
      }
    };

    fetchSourceClasses();
  }, [sourceAcademicYear, classes, educatorData]);

  // Fetch available target classes when target academic year changes
  useEffect(() => {
    const fetchTargetClasses = async () => {
      if (!targetAcademicYear || !educatorData) {
        setAvailableTargetClasses([]);
        return;
      }

      setLoadingTargetClasses(true);
      try {

        const normalizedYear = targetAcademicYear.replace(/\s+/g, '');
        
        const classResp: any = await apiPost('/school-admin/curriculum', {
          action: 'getClassesBySchool',
          schoolId: educatorData.school_id,
        });
        const classData = classResp.data || [];

        const filteredData = classData.filter((c: any) => 
          c.academic_year.replace(/\s+/g, '') === normalizedYear
        );

        if (!filteredData || filteredData.length === 0) {
          logger.info('No target classes found', { academicYear: targetAcademicYear });
          setAvailableTargetClasses([]);
          return;
        }

        const uniqueGrades = [...new Set(filteredData.map((c: any) => c.grade))]
          .sort((a: any, b: any) => parseInt(a) - parseInt(b));
        logger.info('Found target classes', { count: uniqueGrades.length, academicYear: targetAcademicYear });
        setAvailableTargetClasses(uniqueGrades);
      } catch (err) {
        logger.error('Error fetching target classes', err as Error);
        setAvailableTargetClasses([]);
      } finally {
        setLoadingTargetClasses(false);
      }
    };

    fetchTargetClasses();
  }, [targetAcademicYear, classes, educatorData]);

  // Fetch available curriculums when source filters change
  useEffect(() => {
    const fetchCurriculums = async () => {
      if (!sourceAcademicYear || !sourceClass || !sourceSubject) {
        setAvailableCurriculums([]);
        return;
      }

      // Wait for educator data to be available
      if (!educatorData) {
        return;
      }

      setLoading(true);
      setError(null);

      try {
        const currResp: any = await apiPost('/school-admin/curriculum', {
          action: 'getAvailableCurriculums',
          schoolId: educatorData.school_id,
          academicYear: sourceAcademicYear,
          classGrade: sourceClass,
          subject: sourceSubject,
        });
        const data = currResp.data || [];

        setAvailableCurriculums(data);
        
        if (data.length === 0) {
          setError(`No curriculum found for Class ${sourceClass} - ${sourceSubject} (${sourceAcademicYear})`);
        }
      } catch (err: any) {
        logger.error('Error fetching curriculums', err);
        setError(err.message || 'Failed to fetch curriculums');
      } finally {
        setLoading(false);
      }
    };

    fetchCurriculums();
  }, [sourceAcademicYear, sourceClass, sourceSubject, educatorData]);

  // Fetch curriculum preview when selected
  useEffect(() => {
    const fetchPreview = async () => {
      if (!selectedCurriculumId) {
        setCurriculumPreview(null);
        return;
      }

      try {
        const previewResp: any = await apiPost('/school-admin/curriculum', {
          action: 'getCurriculumPreview',
          curriculumId: selectedCurriculumId,
        });
        const data = previewResp.data;
        if (!data) {
          logger.error('Curriculum not found');
          return;
        }

        setCurriculumPreview(data);
      } catch (err: any) {
        logger.error('Error fetching preview', err);
      }
    };

    fetchPreview();
  }, [selectedCurriculumId]);

  const handleCopy = async (overwrite: boolean = false) => {
    if (!selectedCurriculumId) {
      setError("Please select a curriculum to copy");
      return;
    }

    if (!targetAcademicYear || !targetClass || !targetSubject) {
      setError("Please fill in all target fields");
      return;
    }

    // Check if target already exists
    if (
      sourceAcademicYear === targetAcademicYear &&
      sourceClass === targetClass &&
      sourceSubject === targetSubject
    ) {
      setError("Source and target cannot be the same");
      return;
    }

    setError(null);
    setSubmitting(true);

    try {
      await onCopy(selectedCurriculumId, targetSubject, targetClass, targetAcademicYear, overwrite);
      setShowOverwriteConfirm(false);
      setExistingCurriculumInfo(null);
      onClose();
    } catch (err: any) {
      // Check if it's a curriculum exists error
      try {
        const errorData = JSON.parse(err.message);
        if (errorData.type === 'CURRICULUM_EXISTS') {
          setExistingCurriculumInfo(errorData);
          setShowOverwriteConfirm(true);
          setError(null);
        } else {
          setError(err.message || 'Failed to copy curriculum');
        }
      } catch {
        // Not a JSON error, display as is
        setError(err.message || 'Failed to copy curriculum');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleOverwriteConfirm = () => {
    setShowOverwriteConfirm(false);
    handleCopy(true);
  };

  const handleOverwriteCancel = () => {
    setShowOverwriteConfirm(false);
    setExistingCurriculumInfo(null);
    setError(null);
  };

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={onClose}
      title="Copy Curriculum Template"
      subtitle="Copy chapters and learning outcomes from another curriculum"
    >
      <div className="space-y-5">
        {error && (
          <div className="p-4 bg-red-50 border border-red-200 rounded-lg">
            <p className="text-sm text-red-800">{error}</p>
          </div>
        )}

        {showOverwriteConfirm && existingCurriculumInfo && (
          <div className="p-4 bg-amber-50 border-2 border-amber-300 rounded-lg">
            <div className="flex items-start gap-3">
              <ExclamationTriangleIcon className="h-6 w-6 text-amber-600 flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <h4 className="text-sm font-semibold text-amber-900 mb-2">
                  ⚠️ Curriculum Already Exists
                </h4>
                <p className="text-sm text-amber-800 mb-3">
                  {existingCurriculumInfo.message}
                </p>
                <p className="text-sm text-amber-700 mb-3">
                  <strong>Status:</strong> {existingCurriculumInfo.existingStatus}
                </p>
                <p className="text-sm text-amber-800 mb-4">
                  Do you want to <strong>delete the existing curriculum</strong> and replace it with the copied one? This action cannot be undone.
                </p>
                <div className="flex gap-3">
                  <button
                    onClick={handleOverwriteCancel}
                    disabled={submitting}
                    className="flex-1 px-4 py-2 bg-white border border-amber-300 text-amber-900 rounded-lg hover:bg-amber-50 transition-colors text-sm font-medium disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleOverwriteConfirm}
                    disabled={submitting}
                    className="flex-1 px-4 py-2 bg-amber-600 text-white rounded-lg hover:bg-amber-700 transition-colors text-sm font-medium disabled:opacity-50 inline-flex items-center justify-center gap-2"
                  >
                    {submitting ? (
                      <>
                        <ArrowPathIcon className="h-4 w-4 animate-spin" />
                        Replacing...
                      </>
                    ) : (
                      <>
                        <TrashIcon className="h-4 w-4" />
                        Delete & Replace
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {!showOverwriteConfirm && (
          <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg">
            <p className="text-sm text-blue-800">
              Select a source curriculum to copy from, then specify where to copy it to. All chapters, learning outcomes, and assessment mappings will be copied.
            </p>
          </div>
        )}

        {/* SOURCE SECTION */}
        {!showOverwriteConfirm && (
        <div className="border-t border-gray-200 pt-4">
          <h3 className="text-sm font-semibold text-gray-900 mb-3">📚 Copy From (Source)</h3>
          
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Academic Year <span className="text-red-500">*</span>
              </label>
              <select
                value={sourceAcademicYear}
                onChange={(e) => {
                  setSourceAcademicYear(e.target.value);
                  setSelectedCurriculumId("");
                }}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
              >
                <option value="">Select Year</option>
                {academicYears.map((year) => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Class <span className="text-red-500">*</span>
              </label>
              <select
                value={sourceClass}
                onChange={(e) => {
                  setSourceClass(e.target.value);
                  setSelectedCurriculumId("");
                }}
                disabled={!sourceAcademicYear || loadingSourceClasses}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors disabled:bg-gray-100 disabled:cursor-not-allowed"
              >
                <option value="">
                  {!sourceAcademicYear 
                    ? "Select Year first" 
                    : loadingSourceClasses 
                    ? "Loading..." 
                    : availableSourceClasses.length === 0
                    ? "No classes"
                    : "Select Class"}
                </option>
                {availableSourceClasses.map((cls) => (
                  <option key={cls} value={cls}>
                    Class {cls}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Subject <span className="text-red-500">*</span>
              </label>
              <select
                value={sourceSubject}
                onChange={(e) => {
                  setSourceSubject(e.target.value);
                  setSelectedCurriculumId("");
                }}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
              >
                <option value="">Select Subject</option>
                {subjects.map((subject) => (
                  <option key={subject} value={subject}>
                    {subject}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Available Curriculums */}
          {loading && (
            <div className="flex items-center justify-center py-4">
              <ArrowPathIcon className="h-5 w-5 animate-spin text-indigo-600" />
              <span className="ml-2 text-sm text-gray-600">Loading curriculums...</span>
            </div>
          )}

          {!loading && availableCurriculums.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Select Curriculum <span className="text-red-500">*</span>
              </label>
              <select
                value={selectedCurriculumId}
                onChange={(e) => setSelectedCurriculumId(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
              >
                <option value="">Choose a curriculum</option>
                {availableCurriculums.map((curr) => (
                  <option key={curr.id} value={curr.id}>
                    {curr.subject} - Class {curr.class} ({curr.academic_year}) - {curr.curriculum_chapters?.length || 0} chapters - {curr.status}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        )}

        {/* PREVIEW SECTION */}
        {!showOverwriteConfirm && curriculumPreview && (
          <div className="border border-gray-200 rounded-lg p-4 bg-gray-50">
            <h4 className="text-xs font-semibold text-gray-900 mb-2">📋 Preview</h4>
            <div className="space-y-1 text-xs text-gray-700">
              <p><strong>Chapters:</strong> {curriculumPreview.curriculum_chapters?.length || 0}</p>
              <p><strong>Total Outcomes:</strong> {
                curriculumPreview.curriculum_chapters?.reduce((sum: number, ch: any) => 
                  sum + (ch.curriculum_learning_outcomes?.length || 0), 0
                ) || 0
              }</p>
            </div>
          </div>
        )}

        {/* TARGET SECTION */}
        {!showOverwriteConfirm && (
        <div className="border-t border-gray-200 pt-4">
          <h3 className="text-sm font-semibold text-gray-900 mb-3">🎯 Copy To (Target)</h3>
          
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Academic Year <span className="text-red-500">*</span>
              </label>
              <select
                value={targetAcademicYear}
                onChange={(e) => setTargetAcademicYear(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
              >
                <option value="">Select Year</option>
                {academicYears.map((year) => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Class <span className="text-red-500">*</span>
              </label>
              <select
                value={targetClass}
                onChange={(e) => setTargetClass(e.target.value)}
                disabled={!targetAcademicYear || loadingTargetClasses}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors disabled:bg-gray-100 disabled:cursor-not-allowed"
              >
                <option value="">
                  {!targetAcademicYear 
                    ? "Select Year first" 
                    : loadingTargetClasses 
                    ? "Loading..." 
                    : availableTargetClasses.length === 0
                    ? "No classes"
                    : "Select Class"}
                </option>
                {availableTargetClasses.map((cls) => (
                  <option key={cls} value={cls}>
                    Class {cls}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Subject <span className="text-red-500">*</span>
              </label>
              <select
                value={targetSubject}
                onChange={(e) => setTargetSubject(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors"
              >
                <option value="">Select Subject</option>
                {subjects.map((subject) => (
                  <option key={subject} value={subject}>
                    {subject}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        )}
      </div>

      {!showOverwriteConfirm && (
        <div className="mt-8 flex justify-end gap-3">
          <button
            onClick={onClose}
            disabled={submitting}
            className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={() => handleCopy(false)}
            disabled={submitting || !selectedCurriculumId}
            className="rounded-lg bg-purple-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-purple-700 disabled:bg-purple-400 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-2"
          >
            {submitting ? (
              <>
                <ArrowPathIcon className="h-4 w-4 animate-spin" />
                Copying...
              </>
            ) : (
              <>
                <DocumentDuplicateIcon className="h-4 w-4" />
                Copy Curriculum
              </>
            )}
          </button>
        </div>
      )}
    </ModalWrapper>
  );
};

/* ==============================
   EXPORT CURRICULUM MODAL
   ============================== */
const ExportCurriculumModal = ({
  isOpen,
  onClose,
  onExport,
}: {
  isOpen: boolean;
  onClose: () => void;
  onExport: (format: "pdf" | "excel") => Promise<void>;
}) => {
  const [selectedFormat, setSelectedFormat] = useState<"pdf" | "excel">("pdf");
  const [exporting, setExporting] = useState(false);

  const handleExport = async () => {
    setExporting(true);
    try {
      await onExport(selectedFormat);
      onClose();
    } catch (error) {
      logger.error('Export failed', error as Error);
    } finally {
      setExporting(false);
    }
  };

  return (
    <ModalWrapper
      isOpen={isOpen}
      onClose={onClose}
      title="Export Curriculum"
      subtitle="Download curriculum in your preferred format"
    >
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-4">
          <button
            onClick={() => setSelectedFormat("pdf")}
            className={`p-6 rounded-xl border-2 transition-all ${
              selectedFormat === "pdf"
                ? "border-indigo-500 bg-indigo-50"
                : "border-gray-200 hover:border-gray-300"
            }`}
          >
            <div className="flex flex-col items-center gap-3">
              <div
                className={`p-3 rounded-lg ${
                  selectedFormat === "pdf"
                    ? "bg-indigo-100 text-indigo-600"
                    : "bg-gray-100 text-gray-600"
                }`}
              >
                <DocumentCheckIcon className="h-8 w-8" />
              </div>
              <div className="text-center">
                <h3 className="font-semibold text-gray-900">PDF</h3>
                <p className="text-xs text-gray-500 mt-1">
                  Formatted document
                </p>
              </div>
            </div>
          </button>

          <button
            onClick={() => setSelectedFormat("excel")}
            className={`p-6 rounded-xl border-2 transition-all ${
              selectedFormat === "excel"
                ? "border-green-500 bg-green-50"
                : "border-gray-200 hover:border-gray-300"
            }`}
          >
            <div className="flex flex-col items-center gap-3">
              <div
                className={`p-3 rounded-lg ${
                  selectedFormat === "excel"
                    ? "bg-green-100 text-green-600"
                    : "bg-gray-100 text-gray-600"
                }`}
              >
                <ArrowDownTrayIcon className="h-8 w-8" />
              </div>
              <div className="text-center">
                <h3 className="font-semibold text-gray-900">Excel</h3>
                <p className="text-xs text-gray-500 mt-1">
                  Spreadsheet format
                </p>
              </div>
            </div>
          </button>
        </div>

        <div className="p-4 bg-gray-50 border border-gray-200 rounded-lg">
          <h4 className="text-sm font-semibold text-gray-900 mb-2">
            Export will include:
          </h4>
          <ul className="text-sm text-gray-700 space-y-1">
            <li>✓ All chapters with descriptions</li>
            <li>✓ Learning outcomes per chapter</li>
            <li>✓ Assessment type mappings</li>
            <li>✓ Bloom's taxonomy levels</li>
            <li>✓ Duration estimates</li>
          </ul>
        </div>
      </div>

      <div className="mt-8 flex justify-end gap-3">
        <button
          onClick={onClose}
          disabled={exporting}
          className="rounded-lg border border-gray-300 px-5 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          Cancel
        </button>
        <button
          onClick={handleExport}
          disabled={exporting}
          className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:bg-blue-400 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-2"
        >
          {exporting ? (
            <>
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              Exporting...
            </>
          ) : (
            <>
              <ArrowDownTrayIcon className="h-4 w-4" />
              Export as {selectedFormat.toUpperCase()}
            </>
          )}
        </button>
      </div>
    </ModalWrapper>
  );
};

/* ==============================
   MAIN CURRICULUM BUILDER COMPONENT
   ============================== */
interface CurriculumBuilderProps {
  // Optional props for wrapper integration
  selectedSubject?: string;
  setSelectedSubject?: (value: string) => void;
  selectedClass?: string;
  setSelectedClass?: (value: string) => void;
  selectedAcademicYear?: string;
  setSelectedAcademicYear?: (value: string) => void;
  // Configuration data
  subjects?: string[];
  classes?: string[];
  academicYears?: string[];
  // Data
  curriculumId?: string | null;
  chapters?: Chapter[];
  learningOutcomes?: LearningOutcome[];
  assessmentTypes?: AssessmentType[];
  status?: "draft" | "pending_approval" | "approved" | "rejected";
  rejectionReason?: string;
  loading?: boolean;
  saveStatus?: "idle" | "saving" | "saved";
  searchQuery?: string;
  setSearchQuery?: (value: string) => void;
  // Handlers
  onAddChapter?: (chapter: Chapter) => Promise<void>;
  onDeleteChapter?: (id: string) => Promise<void>;
  onAddOutcome?: (outcome: LearningOutcome) => Promise<void>;
  onDeleteOutcome?: (id: string) => Promise<void>;
  onSubmitForApproval?: () => Promise<void>;
  onApprove?: () => Promise<void>;
  onReject?: () => Promise<void>;
  onCreateSubject?: () => void;
  onCreateAcademicYear?: () => void;
  onCreateAssessmentType?: (name: string) => Promise<AssessmentType>;
  onCurriculumCopied?: () => void;
}

const CurriculumBuilder: React.FC<CurriculumBuilderProps> = (props) => {
  // Check if current user is school_admin
  const [isSchoolAdmin, setIsSchoolAdmin] = React.useState(false);
  const [currentUser, setCurrentUser] = React.useState<any>(null);
  const [educatorData, setEducatorData] = React.useState<any>(null);

  // Fetch user and educator data once on mount
  React.useEffect(() => {
    const initializeUser = async () => {
      try {
        const { data: { user } } = { data: { user: useAuthStore.getState().user } };
        if (user) {
          setCurrentUser(user);
          
          const initResp: any = await apiPost('/school-admin/curriculum', {
            action: 'initUser',
          });
          const initData = initResp.data;
          setIsSchoolAdmin(initData?.isSchoolAdmin || false);
          if (initData?.educatorData) {
            setEducatorData(initData.educatorData);
          }
        }
      } catch (error) {
        logger.error('Error initializing user', error as Error);
      }
    };
    initializeUser();
  }, []);

  // Configuration data - use props or fallback to hardcoded defaults
  const subjects = props.subjects ?? [
    "Mathematics",
    "Physics",
    "Chemistry",
    "Biology",
    "English",
    "History",
    "Computer Science",
    "Economics",
  ];

  const classes = props.classes ?? ["9", "10", "11", "12"];
  
  const academicYears = props.academicYears ?? [
    "2024-2025",
    "2025-2026",
    "2026-2027",
  ];

  const bloomLevels = [
    "Remember",
    "Understand",
    "Apply",
    "Analyze",
    "Evaluate",
    "Create",
  ];

  // Assessment Types (as per requirements) - use props or default
  const defaultAssessmentTypes: AssessmentType[] = [
    { id: "1", name: "Written Test", description: "Traditional written examination" },
    { id: "2", name: "Practical Exam", description: "Hands-on practical assessment" },
    { id: "3", name: "Project", description: "Project-based evaluation" },
    { id: "4", name: "Assignment", description: "Take-home assignments" },
    { id: "5", name: "Presentation", description: "Oral presentation" },
    { id: "6", name: "Quiz", description: "Short quiz assessment" },
    { id: "7", name: "Lab Work", description: "Laboratory work evaluation" },
    { id: "8", name: "Class Participation", description: "Active participation in class" },
  ];
  const assessmentTypes = props.assessmentTypes ?? defaultAssessmentTypes;

  // State - use props if provided, otherwise use local state
  const [localSelectedSubject, localSetSelectedSubject] = useState("");
  const [localSelectedClass, localSetSelectedClass] = useState("");
  const [localSelectedAcademicYear, localSetSelectedAcademicYear] = useState("");
  const [localChapters, localSetChapters] = useState<Chapter[]>([]);
  const [localLearningOutcomes, localSetLearningOutcomes] = useState<LearningOutcome[]>([]);
  const [localStatus, localSetStatus] = useState<"draft" | "pending_approval" | "approved" | "rejected">("draft");
  const [localSearchQuery, localSetSearchQuery] = useState("");
  const [localSaveStatus, localSetSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [localRejectionReason, localSetRejectionReason] = useState<string | undefined>();
  
  // Use props or local state
  const selectedSubject = props.selectedSubject ?? localSelectedSubject;
  const setSelectedSubject = props.setSelectedSubject ?? localSetSelectedSubject;
  const selectedClass = props.selectedClass ?? localSelectedClass;
  const setSelectedClass = props.setSelectedClass ?? localSetSelectedClass;
  const selectedAcademicYear = props.selectedAcademicYear ?? localSelectedAcademicYear;
  const setSelectedAcademicYear = props.setSelectedAcademicYear ?? localSetSelectedAcademicYear;
  const chapters = props.chapters ?? localChapters;
  const setChapters = localSetChapters;
  const learningOutcomes = props.learningOutcomes ?? localLearningOutcomes;
  const setLearningOutcomes = localSetLearningOutcomes;
  const status = props.status ?? localStatus;
  const setStatus = localSetStatus;
  const searchQuery = props.searchQuery ?? localSearchQuery;
  const setSearchQuery = props.setSearchQuery ?? localSetSearchQuery;
  const saveStatus = props.saveStatus ?? localSaveStatus;
  const setSaveStatus = localSetSaveStatus;
  const rejectionReason = props.rejectionReason ?? localRejectionReason;
  const setRejectionReason = localSetRejectionReason;
  const loading = props.loading ?? false;
  
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [approvedBy, setApprovedBy] = useState<string | undefined>();
  const [showCopyModal, setShowCopyModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  
  // State for available classes based on academic year
  const [availableClasses, setAvailableClasses] = useState<string[]>([]);
  const [loadingClasses, setLoadingClasses] = useState(false);
  
  // State for outcomes search
  const [outcomesSearchQuery, setOutcomesSearchQuery] = useState("");

  // Modal states
  const [showAddChapterModal, setShowAddChapterModal] = useState(false);
  const [showAddOutcomeModal, setShowAddOutcomeModal] = useState(false);
  const [editingChapter, setEditingChapter] = useState<Chapter | null>(null);
  const [editingOutcome, setEditingOutcome] = useState<LearningOutcome | null>(
    null
  );
  const [selectedChapterForOutcome, setSelectedChapterForOutcome] = useState<
    string | null
  >(null);

  // Validation errors
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    setErrors({});
    setEditingChapter(null); setEditingOutcome(null);
    setShowAddChapterModal(false); setShowAddOutcomeModal(false);
  }, [selectedSubject, selectedClass, selectedAcademicYear]);

  // Track changes
  useEffect(() => {
    if (!props.onAddChapter && (chapters.length > 0 || learningOutcomes.length > 0)) {
      setHasUnsavedChanges(true);
    }
  }, [chapters, learningOutcomes]);

  // Fetch available classes when academic year changes
  useEffect(() => {
    const fetchAvailableClasses = async () => {
      if (!selectedAcademicYear || !educatorData) {
        setAvailableClasses([]);
        return;
      }

      setLoadingClasses(true);
      try {

        const normalizedYear = selectedAcademicYear.replace(/\s+/g, '');
        
        const classResp: any = await apiPost('/school-admin/curriculum', {
          action: 'getClassesBySchool',
          schoolId: educatorData.school_id,
        });
        const classData = classResp.data || [];
        
        const filteredData = classData.filter((c: any) => 
          c.academic_year.replace(/\s+/g, '') === normalizedYear
        );

        if (filteredData && filteredData.length > 0) {
          const uniqueGrades = [...new Set(filteredData.map((c: any) => c.grade))]
            .sort((a: any, b: any) => parseInt(a) - parseInt(b));
          logger.info('Found classes', { count: uniqueGrades.length, academicYear: selectedAcademicYear });
          setAvailableClasses(uniqueGrades);
        } else {
          // No classes found for this academic year, show empty
          logger.info('No classes found', { academicYear: selectedAcademicYear });
          setAvailableClasses([]);
        }
      } catch (err) {
        logger.error('Error in fetchAvailableClasses', err as Error);
        setAvailableClasses([]);
      } finally {
        setLoadingClasses(false);
      }
    };

    fetchAvailableClasses();
  }, [selectedAcademicYear, classes, educatorData]);

  // Auto-save effect
  useEffect(() => {
    if (hasUnsavedChanges && (status === "draft" || status === "rejected")) {
      const timer = setTimeout(() => {
        handleAutoSave();
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [hasUnsavedChanges, chapters, learningOutcomes, status]);

  const handleAutoSave = () => {
    setSaveStatus("saving");
    setTimeout(() => {
      setSaveStatus("saved");
      setHasUnsavedChanges(false);
      setTimeout(() => setSaveStatus("idle"), 2000);
    }, 800);
  };

  // Filtered chapters based on search
  const filteredChapters = useMemo(() => {
    const q = searchQuery.toLowerCase();
    if (!q) return chapters;
    return chapters.filter(
      (chapter) =>
        chapter.name.toLowerCase().includes(q) ||
        chapter.description.toLowerCase().includes(q)
    );
  }, [chapters, searchQuery]);

  // Filtered learning outcomes based on search
  const filteredLearningOutcomes = useMemo(() => {
    const q = outcomesSearchQuery.toLowerCase();
    if (!q) return learningOutcomes;
    return learningOutcomes.filter(
      (outcome) =>
        outcome.outcome.toLowerCase().includes(q) ||
        outcome.bloomLevel?.toLowerCase().includes(q) ||
        outcome.assessmentMappings.some(m => 
          m.assessmentType.toLowerCase().includes(q)
        )
    );
  }, [learningOutcomes, outcomesSearchQuery]);

  // Filtered chapters that have matching outcomes
  const chaptersWithFilteredOutcomes = useMemo(() => {
    if (!outcomesSearchQuery) return chapters;
    
    const outcomeChapterIds = new Set(
      filteredLearningOutcomes.map(o => o.chapterId)
    );
    
    return chapters.filter(ch => outcomeChapterIds.has(ch.id));
  }, [chapters, filteredLearningOutcomes, outcomesSearchQuery]);

  // Validation
  const validateCurriculum = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!selectedAcademicYear) {
      newErrors.academicYear = "Academic Year is mandatory";
    }
    if (!selectedSubject) {
      newErrors.subject = "Subject is mandatory";
    }
    if (!selectedClass) {
      newErrors.class = "Class is mandatory";
    }
    if (chapters.length === 0) {
      newErrors.chapters = "At least one chapter is required";
    }
    if (learningOutcomes.length === 0) {
      newErrors.outcomes = "Learning Outcomes cannot be empty";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // Chapter handlers
  const handleAddChapter = async (chapter: Chapter) => {
    if (props.onAddChapter) {
      await props.onAddChapter(chapter);
      setShowAddChapterModal(false);
      setEditingChapter(null);
    } else {
      // Fallback to local state
      if (editingChapter) {
        setChapters((prev) =>
          prev.map((ch) => (ch.id === chapter.id ? chapter : ch))
        );
        setEditingChapter(null);
      } else {
        setChapters((prev) => [
          ...prev,
          { ...chapter, order: prev.length + 1 },
        ]);
      }
      setShowAddChapterModal(false);
    }
  };

  const handleEditChapter = (chapter: Chapter) => {
    setEditingChapter(chapter);
    setShowAddChapterModal(true);
  };

  const handleDeleteChapter = async (id: string) => {
    if (props.onDeleteChapter) {
      await props.onDeleteChapter(id);
    } else {
      // Fallback to local state
      if (window.confirm("Are you sure you want to delete this chapter?")) {
        setChapters((prev) => prev.filter((ch) => ch.id !== id));
        setLearningOutcomes((prev) => prev.filter((lo) => lo.chapterId !== id));
      }
    }
  };

  // Learning outcome handlers
  const handleAddOutcome = async (outcome: LearningOutcome) => {
    if (props.onAddOutcome) {
      await props.onAddOutcome(outcome);
      setShowAddOutcomeModal(false);
      setEditingOutcome(null);
      setSelectedChapterForOutcome(null);
    } else {
      // Fallback to local state
      if (editingOutcome) {
        setLearningOutcomes((prev) =>
          prev.map((lo) => (lo.id === outcome.id ? outcome : lo))
        );
        setEditingOutcome(null);
      } else {
        setLearningOutcomes((prev) => [...prev, outcome]);
      }
      setShowAddOutcomeModal(false);
      setSelectedChapterForOutcome(null);
    }
  };

  const handleEditOutcome = (outcome: LearningOutcome) => {
    setEditingOutcome(outcome);
    setShowAddOutcomeModal(true);
  };

  const handleDeleteOutcome = async (id: string) => {
    if (props.onDeleteOutcome) {
      await props.onDeleteOutcome(id);
    } else {
      // Fallback to local state
      if (window.confirm("Are you sure you want to delete this outcome?")) {
        setLearningOutcomes((prev) => prev.filter((lo) => lo.id !== id));
      }
    }
  };

  const handleAddOutcomeToChapter = (chapterId: string) => {
    setSelectedChapterForOutcome(chapterId);
    setShowAddOutcomeModal(true);
  };

  // Submit for approval handler
  const handleSubmitForApproval = async () => {
    if (props.onSubmitForApproval) {
      try { await props.onSubmitForApproval(); }
      catch (e) { setErrors({ submission: e instanceof Error ? e.message : 'Could not update curriculum.' }); }
    } else {
      // Fallback to local state
      if (!validateCurriculum()) {
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }

      const confirmMessage = isSchoolAdmin
        ? "Are you sure you want to approve and publish this curriculum?"
        : "Are you sure you want to submit this curriculum for Academic Coordinator approval?";

      const successMessage = isSchoolAdmin
        ? "Curriculum approved and published successfully!"
        : "Curriculum submitted for approval! The Academic Coordinator will review it.";

      if (window.confirm(confirmMessage)) {
        setStatus(isSchoolAdmin ? "approved" : "pending_approval");
        setHasUnsavedChanges(false);
      }
    }
  };

  // Approve handler (for Academic Coordinator only)
  const handleApprove = async () => {
    if (props.onApprove) {
      try { await props.onApprove(); }
      catch (e) { setErrors({ submission: e instanceof Error ? e.message : 'Could not update curriculum.' }); }
    } else {
      // Fallback to local state
      if (window.confirm("Approve this curriculum?")) {
        setStatus("approved");
        setHasUnsavedChanges(false);
      }
    }
  };

  // Reject handler (for Academic Coordinator only)
  const handleReject = async () => {
    if (props.onReject) {
      try { await props.onReject(); }
      catch (e) { setErrors({ submission: e instanceof Error ? e.message : 'Could not update curriculum.' }); }
    } else {
      // Fallback to local state
      const reason = prompt("Please provide a reason for rejection:");
      if (reason) {
        setStatus("rejected");
        setRejectionReason(reason);
        setHasUnsavedChanges(false);
      }
    }
  };

  const handleSaveDraft = () => {
    if (props.onAddChapter) return;
    setSaveStatus("saving");
    setTimeout(() => {
      setSaveStatus("saved");
      setHasUnsavedChanges(false);
      setTimeout(() => setSaveStatus("idle"), 2000);
    }, 800);
  };


  // Copy curriculum handler
  const handleCopyCurriculum = async (
    sourceCurriculumId: string,
    targetSubject: string,
    targetClass: string,
    targetAcademicYear: string,
    overwriteExisting: boolean = false
  ) => {
    try {
      if (!educatorData) throw new Error("Educator data not loaded");

      // Check if target curriculum already exists
      const checkResp: any = await apiPost('/school-admin/curriculum', {
        action: 'checkExistingCurriculum',
        schoolId: educatorData.school_id,
        subject: targetSubject,
        classGrade: targetClass,
        academicYear: targetAcademicYear,
      });
      const existingCurriculum = checkResp.data;

      if (existingCurriculum) {
        if (!overwriteExisting) {
          throw new Error(
            JSON.stringify({
              type: 'CURRICULUM_EXISTS',
              message: `Curriculum already exists for ${targetSubject} - Class ${targetClass} (${targetAcademicYear}).`,
              existingId: existingCurriculum.id,
              existingStatus: existingCurriculum.status
            })
          );
        }

        await apiPost('/school-admin/curriculum', {
          action: 'deleteCurriculum',
          curriculumId: existingCurriculum.id,
        });
      }

      // Use the database function to copy curriculum
      // Note: created_by should be user.id (not educator.id) because the FK references users table
      const newCurriculumId = await curriculumService.copyCurriculumTemplate({
        sourceCurriculumId,
        targetSchoolId: educatorData.school_id,
        targetSubject,
        targetClass,
        targetAcademicYear,
        createdBy: currentUser.id
      });

      // Fetch the copied curriculum data
      const copiedResp: any = await apiPost('/school-admin/curriculum', {
        action: 'getCopiedCurriculum',
        curriculumId: newCurriculumId,
      });
      const copiedCurriculum = copiedResp.data;

      if (!copiedCurriculum) {
        throw new Error('Failed to fetch copied curriculum');
      }

      // Update local state with copied data
      setSelectedSubject(copiedCurriculum.subject);
      setSelectedClass(copiedCurriculum.class);
      setSelectedAcademicYear(copiedCurriculum.academic_year);
      setStatus(copiedCurriculum.status);

      // Transform chapters
      const transformedChapters: Chapter[] = copiedCurriculum.curriculum_chapters.map((ch: any) => ({
        id: ch.id,
        name: ch.name,
        code: ch.code,
        description: ch.description,
        order: ch.order_number,
        estimatedDuration: ch.estimated_duration,
        durationUnit: ch.duration_unit,
      }));

      // Transform learning outcomes
      const transformedOutcomes: LearningOutcome[] = [];
      copiedCurriculum.curriculum_chapters.forEach((ch: any) => {
        ch.curriculum_learning_outcomes.forEach((lo: any) => {
          transformedOutcomes.push({
            id: lo.id,
            chapterId: ch.id,
            outcome: lo.outcome,
            bloomLevel: lo.bloom_level,
            assessmentMappings: lo.outcome_assessment_mappings.map((m: any) => ({
              assessmentType: m.assessment_types.name,
              weightage: m.weightage,
            })),
          });
        });
      });

      props.onCurriculumCopied?.();
      setChapters(transformedChapters);
      setLearningOutcomes(transformedOutcomes);
      setHasUnsavedChanges(false);

      toast.success(
        `Curriculum copied successfully! ${transformedChapters.length} chapters and ${transformedOutcomes.length} learning outcomes copied to ${targetSubject} - Class ${targetClass} (${targetAcademicYear})`,
        {
          id: 'school-curriculum-operation',
          duration: 5000,
          icon: '✅',
        }
      );
    } catch (err: any) {
      logger.error('Error copying curriculum', err);
      throw new Error(err.message || 'Failed to copy curriculum');
    }
  };

  // Export curriculum handler
  const handleExportCurriculum = async (format: "pdf" | "excel") => {
    const exportToastId = "school-curriculum-operation";
    try {
      // Validate that we have data to export
      if (!selectedSubject || !selectedClass || !selectedAcademicYear) {
        toast.error('Please select Subject, Class, and Academic Year before exporting.');
        return;
      }

      if (chapters.length === 0) {
        toast.error('No chapters to export. Please add chapters first.');
        return;
      }

      // Show loading toast
      toast.loading(`Generating ${format.toUpperCase()} file...`, { id: exportToastId });

      // Fetch school name if available from organizations table
      let schoolName = '';
      if (educatorData?.school_id) {
        try {
          const orgResp: any = await apiPost('/school-admin/curriculum', {
            action: 'getOrganizationName',
            organizationId: educatorData.school_id,
          });
          schoolName = orgResp.data || '';
        } catch { /* ignore */ }
      }

      // Prepare export data
      const exportData = {
        subject: selectedSubject,
        class: selectedClass,
        academicYear: selectedAcademicYear,
        chapters: chapters,
        learningOutcomes: learningOutcomes,
        status: status,
        schoolName: schoolName || undefined,
      };

      // Call export service
      await exportCurriculum(format, exportData);

      // Dismiss loading and show success
      toast.success(`Curriculum exported successfully as ${format.toUpperCase()}!`, {
        id: exportToastId,
        duration: 4000,
        icon: '📥',
      });
    } catch (error: any) {
      logger.error('Export error', error);
      toast.error(`Failed to export curriculum: ${error.message || 'Unknown error'}`, {
        id: exportToastId,
        duration: 5000,
      });
    }
  };

  // Stats
  const totalChapters = chapters.length;
  const totalOutcomes = learningOutcomes.length;
  const completionRate =
    totalChapters > 0
      ? Math.round(
          (chapters.filter((ch) =>
            learningOutcomes.some((lo) => lo.chapterId === ch.id)
          ).length /
            totalChapters) *
            100
        )
      : 0;

  return (
    <div className="flex flex-col min-h-screen bg-gray-50 p-4 sm:p-6 lg:p-8">
      {/* Auto-save indicator */}
      {saveStatus !== "idle" && !props.onAddChapter && (
        <div className="fixed top-4 right-4 z-50">
          <div
            className={`px-4 py-2 rounded-lg shadow-lg flex items-center gap-2 ${
              saveStatus === "saving"
                ? "bg-blue-500 text-white"
                : "bg-green-500 text-white"
            }`}
          >
            {saveStatus === "saving" ? (
              <>
                <ArrowPathIcon className="h-4 w-4 animate-spin" />
                Saving...
              </>
            ) : (
              <>
                <CheckIcon className="h-4 w-4" />
                Saved
              </>
            )}
          </div>
        </div>
      )}

      {/* Header */}
      <div className="mb-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start sm:items-center gap-4">
            <div className="flex items-center justify-center h-12 w-12 bg-indigo-100 rounded-xl shrink-0">
              <BookOpenIcon className="h-6 w-6 text-indigo-600" />
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 leading-tight">
                Curriculum Builder
              </h1>
              <p className="text-sm text-gray-600 mt-1">
                Create and manage curriculum for subjects & classes
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => setShowCopyModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors text-sm font-medium"
              title="Copy from another curriculum"
            >
              <DocumentDuplicateIcon className="h-4 w-4" />
              Copy Template
            </button>
            <button
              onClick={() => setShowExportModal(true)}
              disabled={chapters.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-sm font-medium disabled:bg-gray-300 disabled:cursor-not-allowed"
              title="Export curriculum"
            >
              <ArrowUpIcon className="h-4 w-4" />
              Export
            </button>
            {status === "approved" && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-green-100 text-green-700 rounded-lg text-sm font-medium">
                <CheckCircleIcon className="h-4 w-4" />
                Approved
              </span>
            )}
            {status === "pending_approval" && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-100 text-amber-700 rounded-lg text-sm font-medium">
                <ClockIcon className="h-4 w-4" />
                Pending Approval
              </span>
            )}
            {status === "rejected" && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-100 text-red-700 rounded-lg text-sm font-medium">
                <ExclamationTriangleIcon className="h-4 w-4" />
                Rejected
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Error Banner */}
      {Object.keys(errors).length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 mb-6">
          <div className="flex items-start gap-3">
            <ExclamationTriangleIcon className="h-5 w-5 text-red-500 mt-0.5 flex-shrink-0" />
            <div className="flex-1">
              <h3 className="text-red-800 font-semibold mb-1">
                Please fix the following errors:
              </h3>
              <ul className="list-disc list-inside text-red-700 text-sm space-y-1">
                {Object.values(errors).map((error, idx) => (
                  <li key={idx}>{error}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Rejection Reason Banner */}
      {status === "rejected" && rejectionReason && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 mb-6">
          <div className="flex items-start gap-3">
            <ExclamationTriangleIcon className="h-5 w-5 text-red-500 mt-0.5 flex-shrink-0" />
            <div className="flex-1">
              <h3 className="text-red-800 font-semibold mb-1">
                Curriculum Rejected by Academic Coordinator
              </h3>
              <p className="text-red-700 text-sm">{rejectionReason}</p>
              <p className="text-red-600 text-xs mt-2">
                Please make the necessary changes and resubmit for approval.
              </p>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-1 flex-col lg:flex-row gap-6">
        {/* LEFT SIDEBAR */}
        <aside className="w-full lg:w-80 space-y-5 flex-shrink-0">
          {/* Subject & Class Selection */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 space-y-4">
            {(!selectedAcademicYear || !selectedSubject || !selectedClass) && (
              <div className="mb-4 p-3 bg-amber-50 border border-amber-200 rounded-lg">
                <p className="text-xs font-medium text-amber-800">
                  ⚠️ Select an academic year, subject and class. Add chapters and learning outcomes, then approve the curriculum for lesson planning.
                </p>
              </div>
            )}
            <div>
              <label className="block text-sm font-semibold text-gray-900 mb-2">
                Academic Year <span className="text-red-500">*</span>
              </label>
              <select
                value={selectedAcademicYear}
                onChange={(e) => {
                  if (e.target.value === '__create_academic_year__') props.onCreateAcademicYear?.();
                  else setSelectedAcademicYear(e.target.value);
                }}
                disabled={loading || saveStatus === "saving"}
                className={`w-full rounded-lg border ${
                  errors.academicYear ? "border-red-300" : "border-gray-300"
                } px-4 py-2.5 text-sm font-medium focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors disabled:bg-gray-100 disabled:cursor-not-allowed`}
              >
                <option value="">Select Academic Year</option>
                {academicYears.map((year) => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
                {props.onCreateAcademicYear && <option value="__create_academic_year__">+ Add academic year...</option>}
              </select>
            </div>

            <div>
              <label className="block text-sm font-semibold text-gray-900 mb-2">
                Subject <span className="text-red-500">*</span>
              </label>
              <select
                value={selectedSubject}
                onChange={(e) => {
                  if (e.target.value === '__create_subject__') props.onCreateSubject?.();
                  else setSelectedSubject(e.target.value);
                }}
                disabled={loading || saveStatus === "saving"}
                className={`w-full rounded-lg border ${
                  errors.subject ? "border-red-300" : "border-gray-300"
                } px-4 py-2.5 text-sm font-medium focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors disabled:bg-gray-100 disabled:cursor-not-allowed`}
              >
                <option value="">Select Subject</option>
                {subjects.map((subject) => (
                  <option key={subject} value={subject}>
                    {subject}
                  </option>
                ))}
                {props.onCreateSubject && <option value="__create_subject__">+ Create subject...</option>}
              </select>
              {subjects.length === 0 && <p className="mt-2 text-sm text-gray-600">Add a subject to start building this school's curriculum.</p>}
            </div>

            <div>
              <label className="block text-sm font-semibold text-gray-900 mb-2">
                Class <span className="text-red-500">*</span>
              </label>
              <select
                value={selectedClass}
                onChange={(e) => setSelectedClass(e.target.value)}
                disabled={loading || saveStatus === "saving" || !selectedAcademicYear || loadingClasses}
                className={`w-full rounded-lg border ${
                  errors.class ? "border-red-300" : "border-gray-300"
                } px-4 py-2.5 text-sm font-medium focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 transition-colors disabled:bg-gray-100 disabled:cursor-not-allowed`}
              >
                <option value="">
                  {!selectedAcademicYear 
                    ? "Select Academic Year first" 
                    : loadingClasses 
                    ? "Loading classes..." 
                    : availableClasses.length === 0
                    ? "No classes available"
                    : "Select Class"}
                </option>
                {availableClasses.map((cls) => (
                  <option key={cls} value={cls}>
                    Class {cls}
                  </option>
                ))}
              </select>
              {selectedAcademicYear && (
                <p className="mt-1 text-xs text-gray-500">
                  {availableClasses.length > 0 
                    ? `${availableClasses.length} class${availableClasses.length !== 1 ? 'es' : ''} available for ${selectedAcademicYear}`
                    : `No classes found for ${selectedAcademicYear}. Please add classes first.`
                  }
                </p>
              )}
            </div>
          </div>

          {/* Stats */}
          <div className="space-y-3">
            <StatsCard
              label="Total Chapters"
              value={totalChapters}
              icon={BookOpenIcon}
              color="blue"
            />
            <StatsCard
              label="Learning Outcomes"
              value={totalOutcomes}
              icon={AcademicCapIcon}
              color="green"
            />
            <StatsCard
              label="Completion"
              value={`${completionRate}%`}
              icon={DocumentCheckIcon}
              color="purple"
            />
          </div>

          {/* Status Card */}
          <div className={`rounded-xl border p-5 ${
            status === "approved"
              ? "bg-gradient-to-br from-green-50 to-emerald-100 border-green-200"
              : status === "pending_approval"
              ? "bg-gradient-to-br from-amber-50 to-yellow-100 border-amber-200"
              : status === "rejected"
              ? "bg-gradient-to-br from-red-50 to-rose-100 border-red-200"
              : "bg-gradient-to-br from-indigo-50 to-indigo-100 border-indigo-200"
          }`}>
            <div className="flex items-start gap-3 mb-3">
              <div
                className={`p-2 rounded-lg ${
                  status === "approved"
                    ? "bg-green-500 text-white"
                    : status === "pending_approval"
                    ? "bg-amber-500 text-white"
                    : status === "rejected"
                    ? "bg-red-500 text-white"
                    : "bg-indigo-500 text-white"
                }`}
              >
                {status === "approved" ? (
                  <CheckCircleIcon className="h-4 w-4" />
                ) : status === "pending_approval" ? (
                  <ClockIcon className="h-4 w-4" />
                ) : status === "rejected" ? (
                  <ExclamationTriangleIcon className="h-4 w-4" />
                ) : (
                  <DocumentCheckIcon className="h-4 w-4" />
                )}
              </div>
              <div className="flex-1">
                <h3 className={`text-sm font-semibold mb-1 ${
                  status === "approved" ? "text-green-900" :
                  status === "pending_approval" ? "text-amber-900" :
                  status === "rejected" ? "text-red-900" : "text-indigo-900"
                }`}>
                  {status === "approved" ? "Approved" :
                   status === "pending_approval" ? "Pending Approval" :
                   status === "rejected" ? "Rejected" : "Draft"}
                </h3>
                <p className={`text-xs ${
                  status === "approved" ? "text-green-700" :
                  status === "pending_approval" ? "text-amber-700" :
                  status === "rejected" ? "text-red-700" : "text-indigo-700"
                }`}>
                  {status === "approved"
                    ? "This curriculum is approved and active"
                    : status === "pending_approval"
                    ? "Waiting for Academic Coordinator approval"
                    : status === "rejected"
                    ? "Needs revision before resubmission"
                    : "Save your progress or submit for approval when ready"}
                </p>
              </div>
            </div>
            {hasUnsavedChanges && status === "draft" && (
              <div className="mt-3 pt-3 border-t border-indigo-200">
                <p className="text-xs font-medium text-indigo-800">
                  ⚠️ You have unsaved changes
                </p>
              </div>
            )}
            {approvedBy && status === "approved" && (
              <div className="mt-3 pt-3 border-t border-green-200">
                <p className="text-xs font-medium text-green-800">
                  ✓ Approved by Academic Coordinator
                </p>
              </div>
            )}
          </div>

          {/* Info Card */}
          <div className="bg-blue-50 rounded-xl border border-blue-200 p-4">
            <div className="flex items-start gap-3">
              <InformationCircleIcon className="h-5 w-5 text-blue-600 flex-shrink-0 mt-0.5" />
              <div>
                <h4 className="text-sm font-semibold text-blue-900 mb-1">
                  Need Help?
                </h4>
                <p className="text-xs text-blue-700 leading-relaxed">
                  Select subject and class, add chapters, then define learning
                  outcomes for each chapter. All fields marked with * are
                  required.
                </p>
              </div>
            </div>
          </div>
        </aside>

        {/* MAIN CONTENT */}
        <main className="flex-1 space-y-6">
          {/* Chapters Section */}
          <section className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-200 bg-gray-50">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <h2 className="text-lg font-bold text-gray-900">
                  Chapters ({totalChapters})
                </h2>
                <button
                  onClick={() => {
                    if (!selectedAcademicYear || !selectedSubject || !selectedClass) {
                      toast.error('Please select Academic Year, Subject, and Class first before adding chapters.');
                      return;
                    }
                    setEditingChapter(null);
                    setShowAddChapterModal(true);
                  }}
                  disabled={(status === "approved" && !isSchoolAdmin) || status === "pending_approval"}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-md hover:bg-indigo-700 active:scale-95 transition-all disabled:bg-gray-300 disabled:cursor-not-allowed"
                >
                  <PlusCircleIcon className="h-5 w-5" />
                  Add Chapter
                </button>
              </div>

              {chapters.length > 0 && (
                <div className="mt-4">
                  <SearchBar
                    value={searchQuery}
                    onChange={setSearchQuery}
                    placeholder="Search chapters..."
                  />
                </div>
              )}
            </div>

            <div className="p-5">
              {filteredChapters.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <div className="p-4 bg-gray-100 rounded-full mb-4">
                    <BookOpenIcon className="h-12 w-12 text-gray-400" />
                  </div>
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">
                    {chapters.length === 0
                      ? "No chapters yet"
                      : "No chapters found"}
                  </h3>
                  <p className="text-sm text-gray-500 max-w-sm">
                    {chapters.length === 0
                      ? "Start building your curriculum by adding chapters"
                      : "Try adjusting your search criteria"}
                  </p>
                  {chapters.length === 0 && ((status !== "approved" || isSchoolAdmin) && status !== "pending_approval") && (
                    <button
                      onClick={() => {
                        if (!selectedAcademicYear || !selectedSubject || !selectedClass) {
                          toast.error('Please select Academic Year, Subject, and Class first before adding chapters.');
                          return;
                        }
                        setEditingChapter(null);
                        setShowAddChapterModal(true);
                      }}
                      className="mt-6 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 transition-colors"
                    >
                      <PlusCircleIcon className="h-5 w-5" />
                      Add Your First Chapter
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {filteredChapters.map((chapter, index) => (
                    <ChapterCard
                      key={chapter.id}
                      chapter={chapter}
                      index={index}
                      outcomesCount={
                        learningOutcomes.filter(
                          (lo) => lo.chapterId === chapter.id
                        ).length
                      }
                      onEdit={() => handleEditChapter(chapter)}
                      onDelete={() => handleDeleteChapter(chapter.id)}
                      onAddOutcome={() =>
                        handleAddOutcomeToChapter(chapter.id)
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Learning Outcomes Section */}
          <section className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-200 bg-gray-50">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                  <h2 className="text-lg font-bold text-gray-900">
                    Learning Outcomes by Chapter
                  </h2>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {totalOutcomes} total outcome{totalOutcomes !== 1 ? "s" : ""} across {chapters.length} chapter{chapters.length !== 1 ? "s" : ""}
                  </p>
                </div>
              </div>

              {learningOutcomes.length > 0 && (
                <div className="mt-4">
                  <SearchBar
                    value={outcomesSearchQuery}
                    onChange={setOutcomesSearchQuery}
                    placeholder="Search learning outcomes, Bloom's levels, or assessment types..."
                  />
                  {outcomesSearchQuery && (
                    <p className="mt-2 text-xs text-gray-600">
                      Found {filteredLearningOutcomes.length} outcome{filteredLearningOutcomes.length !== 1 ? "s" : ""} in {chaptersWithFilteredOutcomes.length} chapter{chaptersWithFilteredOutcomes.length !== 1 ? "s" : ""}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="p-5">
              {chapters.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                  <div className="p-4 bg-gray-100 rounded-full mb-4">
                    <BookOpenIcon className="h-12 w-12 text-gray-400" />
                  </div>
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">
                    No chapters added yet
                  </h3>
                  <p className="text-sm text-gray-500 max-w-sm">
                    Add chapters first, then you can define learning outcomes for each chapter
                  </p>
                </div>
              ) : (
                <div className="space-y-5">
                  {chaptersWithFilteredOutcomes.map((chapter, idx) => {
                    const outcomes = filteredLearningOutcomes.filter(
                      (lo) => lo.chapterId === chapter.id
                    );

                    return (
                      <div
                        key={chapter.id}
                        className="border border-gray-200 rounded-xl overflow-hidden hover:border-gray-300 transition-colors"
                      >
                        {/* Chapter Header */}
                        <div className="bg-gradient-to-r from-indigo-50 to-blue-50 px-5 py-4 border-b border-gray-200">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-3 flex-1">
                              <span className="flex items-center justify-center h-8 w-8 rounded-lg bg-indigo-600 text-white text-sm font-bold flex-shrink-0">
                                {idx + 1}
                              </span>
                              <div className="flex-1 min-w-0">
                                <h3 className="font-semibold text-gray-900 text-base">
                                  {chapter.name}
                                </h3>
                                {chapter.description && (
                                  <p className="text-xs text-gray-600 mt-0.5 line-clamp-1">
                                    {chapter.description}
                                  </p>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-3 flex-shrink-0">
                              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-indigo-200 text-indigo-700 rounded-lg text-xs font-semibold">
                                <AcademicCapIcon className="h-4 w-4" />
                                {outcomes.length} Outcome{outcomes.length !== 1 ? "s" : ""}
                              </span>
                              {((status !== "approved" || isSchoolAdmin) && status !== "pending_approval") && (
                                <button
                                  onClick={() =>
                                    handleAddOutcomeToChapter(chapter.id)
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-green-600 text-white rounded-lg text-xs font-semibold hover:bg-green-700 transition-colors"
                                >
                                  <PlusCircleIcon className="h-4 w-4" />
                                  Add Outcome
                                </button>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Outcomes List */}
                        <div className="p-5">
                          {outcomes.length === 0 ? (
                            <div className="text-center py-8">
                              <div className="inline-flex items-center justify-center h-12 w-12 rounded-full bg-gray-100 mb-3">
                                <AcademicCapIcon className="h-6 w-6 text-gray-400" />
                              </div>
                              <p className="text-sm text-gray-500 mb-3">
                                No learning outcomes defined for this chapter yet
                              </p>
                              {((status !== "approved" || isSchoolAdmin) && status !== "pending_approval") && (
                                <button
                                  onClick={() =>
                                    handleAddOutcomeToChapter(chapter.id)
                                  }
                                  className="inline-flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 transition-colors"
                                >
                                  <PlusCircleIcon className="h-4 w-4" />
                                  Add First Outcome
                                </button>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-3">
                              {outcomes.map((outcome, outcomeIdx) => (
                                <div
                                  key={outcome.id}
                                  className="group relative rounded-lg border border-gray-200 bg-white p-4 transition-all hover:border-indigo-300 hover:shadow-sm"
                                >
                                  <div className="flex items-start gap-3">
                                    <span className="flex-shrink-0 flex items-center justify-center h-6 w-6 rounded-md bg-gray-100 text-gray-600 text-xs font-semibold">
                                      {outcomeIdx + 1}
                                    </span>
                                    <div className="flex-1 min-w-0 space-y-2">
                                      <p className="text-sm text-gray-800 leading-relaxed">
                                        {outcome.outcome}
                                      </p>
                                      
                                      {/* Display Bloom's Level */}
                                      {outcome.bloomLevel && (
                                        <div className="flex items-center gap-2">
                                          <span className="text-xs text-gray-500">Bloom's Level:</span>
                                          <span className="px-2 py-0.5 bg-purple-100 text-purple-700 rounded text-xs font-medium">
                                            {outcome.bloomLevel}
                                          </span>
                                        </div>
                                      )}
                                      
                                      {/* Display Assessment Mappings */}
                                      {outcome.assessmentMappings && outcome.assessmentMappings.length > 0 && (
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span className="text-xs text-gray-500">Assessments:</span>
                                          {outcome.assessmentMappings.map((mapping, mapIdx) => (
                                            <span
                                              key={mapIdx}
                                              className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-indigo-100 text-indigo-700 rounded-full text-xs font-medium"
                                            >
                                              {mapping.assessmentType}
                                              {mapping.weightage && (
                                                <span className="text-indigo-900 font-semibold">
                                                  {mapping.weightage}%
                                                </span>
                                              )}
                                            </span>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-2 flex-shrink-0">
                                      {((status !== "approved" || isSchoolAdmin) && status !== "pending_approval") && (
                                        <>
                                          <button
                                            onClick={() => handleEditOutcome(outcome)}
                                            className="p-1.5 text-gray-600 hover:bg-gray-100 rounded-lg transition-colors opacity-0 group-hover:opacity-100"
                                            title="Edit Outcome"
                                          >
                                            <PencilSquareIcon className="h-4 w-4" />
                                          </button>
                                          <button
                                            onClick={() => handleDeleteOutcome(outcome.id)}
                                            className="p-1.5 text-red-600 hover:bg-red-50 rounded-lg transition-colors opacity-0 group-hover:opacity-100"
                                            title="Delete Outcome"
                                          >
                                            <TrashIcon className="h-4 w-4" />
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-end gap-4 pb-6">
            {(status === "draft" || status === "rejected" || (status === "approved" && isSchoolAdmin)) && (
              <>
                {!props.onAddChapter && <button
                  onClick={handleSaveDraft}
                  disabled={!hasUnsavedChanges}
                  className="inline-flex items-center gap-2 px-6 py-3 bg-gray-600 text-white rounded-lg hover:bg-gray-700 transition font-medium disabled:bg-gray-300 disabled:cursor-not-allowed"
                >
                  <ArchiveBoxIcon className="h-5 w-5" />
                  Save Draft
                </button>}
                {props.onAddChapter && <p className="text-sm text-gray-500">Chapters and learning outcomes are saved as you add or edit them.</p>}
                <button
                  onClick={handleSubmitForApproval}
                  disabled={loading || saveStatus === "saving" || !props.curriculumId && !!props.onAddChapter}
                  className="inline-flex items-center gap-2 px-6 py-3 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition font-medium shadow-md hover:shadow-lg"
                >
                  <DocumentCheckIcon className="h-5 w-5" />
                  {status === "approved" && isSchoolAdmin 
                    ? "Update & Re-approve" 
                    : isSchoolAdmin 
                    ? "Approve & Publish" 
                    : "Submit for Approval"}
                </button>
              </>
            )}
            {status === "pending_approval" && !isSchoolAdmin && (
              <div className="text-sm text-amber-600 font-medium">
                ⏳ Waiting for Academic Coordinator approval...
              </div>
            )}
            {/* Academic Coordinator approval buttons - role check needed */}
            {status === "pending_approval" && isSchoolAdmin && (
              <>
                <button
                  onClick={handleReject}
                  disabled={loading || saveStatus === "saving"}
                  className="inline-flex items-center gap-2 px-6 py-3 bg-red-600 text-white rounded-lg hover:bg-red-700 transition font-medium"
                >
                  <ExclamationTriangleIcon className="h-5 w-5" />
                  Reject
                </button>
                <button
                  onClick={handleApprove}
                  disabled={loading || saveStatus === "saving"}
                  className="inline-flex items-center gap-2 px-6 py-3 bg-green-600 text-white rounded-lg hover:bg-green-700 transition font-medium shadow-md hover:shadow-lg"
                >
                  <CheckCircleIcon className="h-5 w-5" />
                  Approve Curriculum
                </button>
              </>
            )}
          </div>
        </main>
      </div>

      {/* Modals */}
      <AddChapterModal
        isOpen={showAddChapterModal}
        onClose={() => {
          setShowAddChapterModal(false);
          setEditingChapter(null);
        }}
        onCreated={handleAddChapter}
        editChapter={editingChapter}
      />

      <AddLearningOutcomeModal
        isOpen={showAddOutcomeModal}
        onClose={() => {
          setShowAddOutcomeModal(false);
          setEditingOutcome(null);
          setSelectedChapterForOutcome(null);
        }}
        onCreated={handleAddOutcome}
        chapters={chapters}
        editOutcome={editingOutcome}
        assessmentTypes={assessmentTypes}
        onCreateAssessmentType={props.onCreateAssessmentType}
        selectedChapterForOutcome={selectedChapterForOutcome}
      />

      <CopyCurriculumModal
        isOpen={showCopyModal}
        onClose={() => setShowCopyModal(false)}
        onCopy={handleCopyCurriculum}
        currentSubject={selectedSubject}
        currentClass={selectedClass}
        currentAcademicYear={selectedAcademicYear}
        subjects={subjects}
        classes={classes}
        academicYears={academicYears}
        educatorData={educatorData}
      />

      <ExportCurriculumModal
        isOpen={showExportModal}
        onClose={() => setShowExportModal(false)}
        onExport={handleExportCurriculum}
      />
    </div>
  );
};

export default CurriculumBuilder;