import { apiPost } from '@/shared/api/apiClient';
import { getLogger } from '@/shared/config/logging';

const logger = getLogger('curriculumService');

export interface CopyCurriculumParams {
  sourceCurriculumId: string;
  targetSchoolId: string;
  targetSubject: string;
  targetClass: string;
  targetAcademicYear: string;
  createdBy: string;
}

const API_PATH = '/college-admin/school-admin';

class CurriculumService {
  private async request(action: string, params: Record<string, unknown> = {}): Promise<any> {
    const result = await apiPost<{ data: any }>('/school-admin/curriculum', { action, ...params });
    return result.data;
  }
  getConfiguration() { return this.request('getConfiguration'); }
  createSubject(name: string) { return this.request('createSubject', { name }); }
  getAssessmentTypes() { return this.request('getAssessmentTypes'); }
  createAssessmentType(name: string) { return this.request('createAssessmentType', { name }); }
  getCurriculum(subject: string, className: string, academicYear: string) {
    return this.request('getCurriculum', { subject, className, academicYear });
  }
  createCurriculum(subject: string, className: string, academicYear: string) {
    return this.request('createCurriculum', { subject, className, academicYear });
  }
  getChapters(curriculumId: string) { return this.request('getChapters', { curriculumId }); }
  getLearningOutcomes(curriculumId: string) { return this.request('getLearningOutcomes', { curriculumId }); }
  createChapter(curriculumId: string, chapter: Record<string, unknown>) { return this.request('createChapter', { curriculumId, chapter }); }
  updateChapter(chapterId: string, chapter: Record<string, unknown>) { return this.request('updateChapter', { chapterId, chapter }); }
  deleteChapter(chapterId: string) { return this.request('deleteChapter', { chapterId }); }
  saveLearningOutcome(data: Record<string, unknown>) { return this.request('saveLearningOutcome', data); }
  deleteLearningOutcome(outcomeId: string) { return this.request('deleteLearningOutcome', { outcomeId }); }
  validateCurriculum(curriculumId: string) { return this.request('validateCurriculum', { curriculumId }); }
  updateCurriculumStatus(curriculumId: string, status: string, reason?: string) {
    return this.request('updateCurriculumStatus', { curriculumId, status, reason });
  }
  async copyCurriculumTemplate(params: CopyCurriculumParams): Promise<string> {
    try {
      const result = await apiPost(API_PATH, {
        action: 'copy-curriculum-template',
        source_curriculum_id: params.sourceCurriculumId,
        target_school_id: params.targetSchoolId,
        target_subject: params.targetSubject,
        target_class: params.targetClass,
        target_academic_year: params.targetAcademicYear,
        created_by: params.createdBy,
      });
      return (result as { data: string }).data;
    } catch (error) {
      logger.error('Failed to copy curriculum template', error as Error);
      throw error;
    }
  }
}

export const curriculumService = new CurriculumService();
