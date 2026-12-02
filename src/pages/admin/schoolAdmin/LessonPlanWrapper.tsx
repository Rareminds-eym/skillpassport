import React, { useEffect, useState } from "react";
import LessonPlan from "./LessonPlan";
import { useLessonPlans, useSubjectsAndClasses } from '@/features/educator-copilot/model/useLessonPlans';

import { apiPost } from '@/shared/api/apiClient';

import { useUser } from '@/shared/model/authStore';
/**
 * Wrapper component that connects the LessonPlan UI to the backend
 * This component handles data fetching and state management
 */
const LessonPlanWrapperContent: React.FC = () => {
  const user = useUser();
  const [schoolId, setSchoolId] = useState<string | undefined>(undefined);
  const [resolving, setResolving] = useState(true);

  // Resolve tenancy on the server rather than trusting cached localStorage.
  useEffect(() => {
    let active = true;
    setSchoolId(undefined); setResolving(true);
    if (!user) { setResolving(false); return; }
    apiPost<{ data: { schoolId: string } }>('/school-admin/actions', { action: 'fetchSchoolId' })
      .then(response => { if (active) setSchoolId(response.data.schoolId); })
      .catch(() => { if (active) setSchoolId(undefined); })
      .finally(() => { if (active) setResolving(false); });
    return () => { active = false; };
  }, [user?.id]);

  // Use hooks for data management
  const lessonPlansHook = useLessonPlans();
  const { subjects, classes, loading: configLoading } = useSubjectsAndClasses(schoolId);

  if (resolving || configLoading || lessonPlansHook.loading) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600"></div>
      </div>
    );
  }

  return (
    <LessonPlan
      initialLessonPlans={lessonPlansHook.lessonPlans}
      onCreateLessonPlan={lessonPlansHook.create}
      onUpdateLessonPlan={lessonPlansHook.update}
      onDeleteLessonPlan={lessonPlansHook.remove}
      subjects={Array.isArray(subjects) ? subjects : []}
      classes={Array.isArray(classes) ? classes : []}
      schoolId={schoolId}
    />
  );
};

const LessonPlanWrapper: React.FC = () => {
  const user = useUser();
  return <LessonPlanWrapperContent key={`${user?.id}:${(user as any)?.organizationId || (user as any)?.org_id || ''}`} />;
};
export default LessonPlanWrapper;
