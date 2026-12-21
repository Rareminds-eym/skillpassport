import { useUser } from '@/shared/model/authStore';
/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useEffect, useState, useMemo } from 'react';
import toast from 'react-hot-toast';
import { useLocation, useNavigate } from 'react-router-dom';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel } from '@/shared/ui/AlertDialog';
import { FeatureGate } from '@/features/subscription';
import { useSchoolCurriculum } from '@/features/school-admin/model/useSchoolCurriculum';
import { curriculumService } from '@/features/school-admin/api/curriculumService';
import { getLogger } from '@/shared/config/logging';

const logger = getLogger('school-admin-curriculum-wrapper');

// Import all the modal and card components from the original file
import CurriculumBuilder from './CurriculumBuilder';

/**
 * CurriculumBuilderWrapper - Curriculum management for school admins
 * 
 * Wrapped with FeatureGate for curriculum_builder add-on access control
 */
const CurriculumBuilderWrapperContent: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const restored = location.state?.curriculumSelection;
  // Local state for selections
  const [selectedSubject, setSelectedSubject] = useState(restored?.subject || '');
  const [selectedClass, setSelectedClass] = useState(restored?.className || '');
  const [selectedAcademicYear, setSelectedAcademicYear] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  
  const [deleteTarget, setDeleteTarget] = useState<{ kind: 'chapter' | 'outcome'; id: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Configuration data from database
  const [subjects, setSubjects] = useState<string[]>([]);
  const [classes, setClasses] = useState<string[]>([]);
  const [academicYears, setAcademicYears] = useState<string[]>([]);

  const [isSchoolAdmin, setIsSchoolAdmin] = useState(false);
  const [configurationLoading, setConfigurationLoading] = useState(true);
  const [configurationError, setConfigurationError] = useState<string | null>(null);
  const [classRows, setClassRows] = useState<{id: string; grade: string; academic_year: string}[]>([]);
  const [subjectClasses, setSubjectClasses] = useState<{name: string; school_id: string | null; class_ids: string[]}[]>([]);
  useEffect(() => {
    let active = true;
    curriculumService.getConfiguration().then(data => {
      if (!active) return;
      setSubjects(data.subjects); setSubjectClasses(data.subjectClasses); setClassRows(data.classes); setAcademicYears(data.academicYears);
      setIsSchoolAdmin(data.isSchoolAdmin); setSelectedAcademicYear(data.academicYears.includes(restored?.academicYear) ? restored.academicYear : data.currentAcademicYear);
    }).catch(error => { if (active) setConfigurationError(error.message); })
      .finally(() => { if (active) setConfigurationLoading(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (configurationLoading) return;
    const grades = [...new Set(classRows.filter(c => c.academic_year === selectedAcademicYear).map(c => c.grade))]
      .sort((a,b) => a.localeCompare(b, undefined, { numeric: true }));
    setClasses(grades);
    setSelectedClass(previous => grades.includes(previous) ? previous : '');
  }, [classRows, selectedAcademicYear, configurationLoading]);
  const handleCreateAcademicYear = () => {
    navigate('/school-admin/settings?tab=academic&action=create-academic-year', {
      state: { curriculumReturn: { subject: selectedSubject, className: selectedClass, academicYear: selectedAcademicYear } },
    });
  };
  const handleCreateSubject = () => {
    navigate('/school-admin/settings?tab=classes&action=create-subject', {
      state: { curriculumReturn: { subject: selectedSubject, className: selectedClass, academicYear: selectedAcademicYear } },
    });
  };

  const availableSubjects = useMemo(() => subjects.filter(name => {
    const config = subjectClasses.find(item => item.name === name && item.school_id !== null) || subjectClasses.find(item => item.name === name);
    if (!config || config.school_id === null) return true;
    return classRows.some(c => c.academic_year === selectedAcademicYear && (!selectedClass || c.grade === selectedClass) && config.class_ids.includes(c.id));
  }), [subjects, subjectClasses, classRows, selectedAcademicYear, selectedClass]);
  useEffect(() => {
    if (!configurationLoading && selectedSubject && !availableSubjects.includes(selectedSubject)) setSelectedSubject('');
  }, [availableSubjects, configurationLoading, selectedSubject]);

  // Use the curriculum hook
  const {
    curriculumId,
    chapters,
    learningOutcomes,
    assessmentTypes,
    status,
    rejectionReason,
    loading,
    saveStatus,
    error: curriculumError,
    createAssessmentType,
    reload,
    addChapter,
    updateChapter,
    deleteChapter,
    addLearningOutcome,
    updateLearningOutcome,
    deleteLearningOutcome,
    submitForApproval,
    approveCurriculum,
    rejectCurriculum,
  } = useSchoolCurriculum(availableSubjects.includes(selectedSubject) ? selectedSubject : '', selectedClass, selectedAcademicYear, isSchoolAdmin);

  // Handler wrappers to match the original component's interface
  const handleAddChapter = async (chapter: any) => {
    try {
      if (chapter.id && chapters.find(ch => ch.id === chapter.id)) {
        // Update existing
        await updateChapter(chapter.id, {
          name: chapter.name,
          code: chapter.code,
          description: chapter.description,
          order: chapter.order,
          estimatedDuration: chapter.estimatedDuration,
          durationUnit: chapter.durationUnit,
        });
      } else {
        // Create new
        await addChapter({
          name: chapter.name,
          code: chapter.code,
          description: chapter.description,
          order: chapter.order || chapters.length + 1,
          estimatedDuration: chapter.estimatedDuration,
          durationUnit: chapter.durationUnit,
        });
      }
      toast.success('Chapter saved successfully', { id: 'school-curriculum-operation' });
    } catch (error: any) {
      throw error;
    }
  };

  const handleDeleteChapter = async (id: string) => {
    setDeleteError(''); setDeleteTarget({ kind: 'chapter', id });
  };

  const handleAddOutcome = async (outcome: any) => {
    try {
      if (outcome.id && learningOutcomes.find(lo => lo.id === outcome.id)) {
        // Update existing
        await updateLearningOutcome(outcome.id, {
          outcome: outcome.outcome,
          bloomLevel: outcome.bloomLevel,
          assessmentMappings: outcome.assessmentMappings,
          chapterId: outcome.chapterId,
        });
      } else {
        // Create new
        await addLearningOutcome({
          chapterId: outcome.chapterId,
          outcome: outcome.outcome,
          bloomLevel: outcome.bloomLevel,
          assessmentMappings: outcome.assessmentMappings,
        });
      }
      toast.success('Learning outcome saved successfully', { id: 'school-curriculum-operation' });
    } catch (error: any) {
      throw error;
    }
  };

  const handleDeleteOutcome = async (id: string) => {
    setDeleteError(''); setDeleteTarget({ kind: 'outcome', id });
  };
  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true); setDeleteError('');
    try {
      if (deleteTarget.kind === 'chapter') await deleteChapter(deleteTarget.id);
      else await deleteLearningOutcome(deleteTarget.id);
      toast.success(deleteTarget.kind === 'chapter' ? 'Chapter deleted successfully' : 'Learning outcome deleted successfully', { id: 'school-curriculum-operation' });
      setDeleteTarget(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Could not delete. Please try again.');
    } finally { setDeleting(false); }
  };

  const handleSubmitForApproval = async () => {
    try {
      await submitForApproval();
      
      const message = isSchoolAdmin
        ? 'Curriculum approved and published successfully!'
        : 'Curriculum submitted for approval! The Academic Coordinator will review it.';
      
      toast.success(message, { id: 'school-curriculum-operation' });
    } catch (error: any) {
      throw error;
    }
  };

  const handleApprove = async () => {
    if (!window.confirm('Approve this curriculum?')) return;
    
    try {
      await approveCurriculum();
      toast.success('Curriculum approved successfully!', { id: 'school-curriculum-operation' });
    } catch (error: any) {
      throw error;
    }
  };

  const handleReject = async () => {
    const reason = prompt('Please provide a reason for rejection:');
    if (!reason) return;
    
    try {
      await rejectCurriculum(reason);
      toast.success('Curriculum rejected. The reason is saved with the curriculum.', { id: 'school-curriculum-operation' });
    } catch (error: any) {
      throw error;
    }
  };

  // Pass all props to the original component
  return (
    <>
      <AlertDialog open={!!deleteTarget} onOpenChange={open => { if (!open && !deleting) setDeleteTarget(null); }}>
        <AlertDialogContent className="max-w-[calc(100vw-2rem)] rounded-xl bg-white sm:max-w-md" onEscapeKeyDown={event => { if (deleting) event.preventDefault(); }}>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleteTarget?.kind === 'chapter' ? 'Delete chapter?' : 'Delete learning outcome?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.kind === 'chapter'
                ? 'This will delete the chapter and all its learning outcomes and assessment mappings. This cannot be undone.'
                : 'This will delete the learning outcome and its assessment mappings. This cannot be undone.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && <p role="alert" className="text-sm text-red-700">{deleteError}</p>}
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <button type="button" disabled={deleting} onClick={() => void confirmDelete()}
              className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50">
              {deleting ? 'Deleting...' : 'Delete'}
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {(configurationError || curriculumError) && (
        <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {configurationError || curriculumError}
        </div>
      )}
      <CurriculumBuilder
      onCreateSubject={isSchoolAdmin ? handleCreateSubject : undefined}
      onCreateAcademicYear={isSchoolAdmin ? handleCreateAcademicYear : undefined}
      onCreateAssessmentType={isSchoolAdmin ? createAssessmentType : undefined}
      onCurriculumCopied={reload}
      // Selections
      selectedSubject={selectedSubject}
      setSelectedSubject={setSelectedSubject}
      selectedClass={selectedClass}
      setSelectedClass={setSelectedClass}
      selectedAcademicYear={selectedAcademicYear}
      setSelectedAcademicYear={setSelectedAcademicYear}
      // Configuration data from database
      subjects={availableSubjects}
      classes={classes}
      academicYears={academicYears}
      // Data from hook
      curriculumId={curriculumId}
      chapters={chapters}
      learningOutcomes={learningOutcomes}
      assessmentTypes={assessmentTypes}
      status={status}
      rejectionReason={rejectionReason}
      loading={loading || configurationLoading}
      saveStatus={saveStatus}
      // Search
      searchQuery={searchQuery}
      setSearchQuery={setSearchQuery}
      // Handlers
      onAddChapter={handleAddChapter}
      onDeleteChapter={handleDeleteChapter}
      onAddOutcome={handleAddOutcome}
      onDeleteOutcome={handleDeleteOutcome}
      onSubmitForApproval={handleSubmitForApproval}
      onApprove={handleApprove}
      onReject={handleReject}
    />
    </>
  );
};

/**
 * Wrapped CurriculumBuilderWrapper with FeatureGate for curriculum_builder add-on
 */
const CurriculumBuilderWrapper: React.FC = () => {
  const user = useUser();
  return <FeatureGate featureKey="curriculum_builder" showUpgradePrompt={true}>
    <CurriculumBuilderWrapperContent key={`${user?.id}:${(user as any)?.organizationId || (user as any)?.org_id || ''}`} />
  </FeatureGate>;
};

export default CurriculumBuilderWrapper;
