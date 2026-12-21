import { useEffect, useRef, useState } from 'react';
import { curriculumService } from '../api/curriculumService';

export interface Chapter {
  id: string; name: string; code?: string; description: string; order: number;
  estimatedDuration?: number; durationUnit?: 'hours' | 'weeks';
}
export interface AssessmentMapping { assessmentType: string; assessment_type_id?: string; weightage?: number }
export interface LearningOutcome { id: string; chapterId: string; outcome: string; bloomLevel?: string; assessmentMappings: AssessmentMapping[] }
export interface AssessmentType { id: string; name: string; description: string }
type Status = 'draft' | 'pending_approval' | 'approved' | 'rejected';
const mapChapter = (c: any): Chapter => ({ id: c.id, name: c.name, code: c.code, description: c.description,
  order: c.order_number, estimatedDuration: c.estimated_duration, durationUnit: c.duration_unit });
const mapOutcome = (o: any): LearningOutcome => ({ id: o.id, chapterId: o.chapter_id, outcome: o.outcome,
  bloomLevel: o.bloom_level, assessmentMappings: o.assessmentMappings || [] });
const chapterFields = (c: Partial<Chapter>) => ({ name: c.name, code: c.code, description: c.description,
  order_number: c.order, estimated_duration: c.estimatedDuration, duration_unit: c.durationUnit });

export function useSchoolCurriculum(subject: string, className: string, academicYear: string, isSchoolAdmin: boolean) {
  const [curriculumId, setCurriculumId] = useState<string | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [learningOutcomes, setLearningOutcomes] = useState<LearningOutcome[]>([]);
  const [assessmentTypes, setAssessmentTypes] = useState<AssessmentType[]>([]);
  const [status, setStatus] = useState<Status>('draft');
  const [rejectionReason, setRejectionReason] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  useEffect(() => {
    if (saveStatus !== 'saved') return;
    const timer = setTimeout(() => setSaveStatus('idle'), 2000);
    return () => clearTimeout(timer);
  }, [saveStatus]);
  useEffect(() => {
    let active = true;
    curriculumService.getAssessmentTypes().then(data => { if (active) setAssessmentTypes(data); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const current = ++generation.current;
    let active = true;
    setCurriculumId(null); setChapters([]); setLearningOutcomes([]); setStatus('draft');
    setRejectionReason(undefined); setError(null); setSaveStatus('idle');
    if (!subject || !className || !academicYear) { setLoading(false); return; }
    setLoading(true);
    (async () => {
      try {
        const row = await curriculumService.getCurriculum(subject, className, academicYear)
          || await curriculumService.createCurriculum(subject, className, academicYear);
        const [chapterRows, outcomeRows] = await Promise.all([
          curriculumService.getChapters(row.id), curriculumService.getLearningOutcomes(row.id),
        ]);
        if (!active || current !== generation.current) return;
        setCurriculumId(row.id); setStatus(row.status); setRejectionReason(row.rejection_reason);
        setChapters(chapterRows.map(mapChapter)); setLearningOutcomes(outcomeRows.map(mapOutcome));
      } catch (e) { if (active) setError(e instanceof Error ? e.message : 'Could not load curriculum.'); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [subject, className, academicYear, revision]);
  async function save<T>(work: () => Promise<T>, apply: (value: T) => void) {
    const current = generation.current;
    if (!curriculumId || loading) throw new Error('Wait for the selected curriculum to load.');
    setSaveStatus('saving');
    try {
      const result = await work();
      if (current === generation.current) { apply(result); setSaveStatus('saved'); }
      return result;
    } catch (e) { if (current === generation.current) setSaveStatus('idle'); throw e; }
  }
  const addChapter = (chapter: Omit<Chapter, 'id'>) => save(
    () => curriculumService.createChapter(curriculumId!, chapterFields({ ...chapter, order: Math.max(0, ...chapters.map(c => c.order)) + 1 })),
    row => setChapters(previous => [...previous, mapChapter(row)]),
  );
  const updateChapter = (id: string, changes: Partial<Chapter>) => save(
    () => curriculumService.updateChapter(id, chapterFields({ ...chapters.find(c => c.id === id), ...changes })),
    row => setChapters(previous => previous.map(c => c.id === id ? mapChapter(row) : c)),
  );
  const deleteChapter = (id: string) => save(() => curriculumService.deleteChapter(id), () => {
    setChapters(previous => previous.filter(c => c.id !== id));
    setLearningOutcomes(previous => previous.filter(o => o.chapterId !== id));
  });
  function saveOutcome(outcome: Partial<LearningOutcome>, id?: string) {
    const mappings = (outcome.assessmentMappings || []).map(m => ({ ...m,
      assessment_type_id: m.assessment_type_id || assessmentTypes.find(t => t.name === m.assessmentType)?.id,
    }));
    return save(() => curriculumService.saveLearningOutcome({ outcomeId: id, chapterId: outcome.chapterId,
      outcome: outcome.outcome, bloomLevel: outcome.bloomLevel, mappings }), row => {
      const mapped = mapOutcome({ ...row, assessmentMappings: mappings });
      setLearningOutcomes(previous => id ? previous.map(o => o.id === id ? mapped : o) : [...previous, mapped]);
    });
  }
  const deleteLearningOutcome = (id: string) => save(() => curriculumService.deleteLearningOutcome(id), () => {
    setLearningOutcomes(previous => previous.filter(o => o.id !== id));
  });
  const updateStatus = (next: Status, reason?: string) => save(
    () => curriculumService.updateCurriculumStatus(curriculumId!, next, reason),
    row => { setStatus(row.status); setRejectionReason(row.rejection_reason); },
  );
  const createAssessmentType = async (name: string) => {
    const row = await curriculumService.createAssessmentType(name);
    setAssessmentTypes(previous => [...previous.filter(t => t.id !== row.id), row].sort((a,b) => a.name.localeCompare(b.name)));
    return row;
  };
  return { curriculumId, chapters, learningOutcomes, assessmentTypes, status, rejectionReason, loading, error, saveStatus,
    addChapter, updateChapter, deleteChapter, addLearningOutcome: (o: Omit<LearningOutcome, 'id'>) => saveOutcome(o),
    updateLearningOutcome: (id: string, o: Partial<LearningOutcome>) => saveOutcome(o, id), deleteLearningOutcome,
    submitForApproval: () => updateStatus(isSchoolAdmin ? 'approved' : 'pending_approval'),
    approveCurriculum: () => updateStatus('approved'), rejectCurriculum: (reason: string) => updateStatus('rejected', reason),
    createAssessmentType, reload: () => setRevision(value => value + 1),
  };
}
