import React, { useState, useEffect } from 'react';
import { GraduationCap, Calendar, TrendingUp, BookOpen, Target, Award, BarChart3 } from 'lucide-react';
import { apiPost } from '@/shared/api/apiClient';

interface ExamResult {
  id: string;
  learner_id: string;
  exam_id: string;
  subject: string;
  exam_name: string;
  exam_type: 'midterm' | 'final' | 'unit_test' | 'assignment' | 'project' | 'quiz';
  marks_obtained: number;
  total_marks: number;
  percentage: number;
  grade: string;
  exam_date: string;
  academic_year: string;
  semester?: string;
  class_name?: string;
  remarks?: string;
  created_at: string;
}

interface SubjectSummary {
  subject: string;
  total_exams: number;
  average_percentage: number;
  best_score: number;
  latest_grade: string;
  trend: 'up' | 'down' | 'stable';
}

interface ExamResultsTabProps {
  learner: any;
  loading: boolean;
}

const ExamResultsTab: React.FC<ExamResultsTabProps> = ({ learner, loading }) => {
  const [examResults, setExamResults] = useState<ExamResult[]>([]);
  const [subjectSummaries, setSubjectSummaries] = useState<SubjectSummary[]>([]);
  const [selectedSubject, setSelectedSubject] = useState<string>('all');
  const [selectedExamType, setSelectedExamType] = useState<string>('all');
  const [dataLoading, setDataLoading] = useState(true);

  useEffect(() => {
    if (learner?.id || learner?.email) {
      fetchExamResults();
    }
  }, [learner?.id, learner?.email]);

  // Calculate grade based on percentage
  const calculateGrade = (percentage: number): string => {
    if (percentage >= 90) return 'A+';
    if (percentage >= 80) return 'A';
    if (percentage >= 70) return 'B+';
    if (percentage >= 60) return 'B';
    if (percentage >= 50) return 'C+';
    if (percentage >= 40) return 'C';
    if (percentage >= 35) return 'D';
    return 'F';
  };

  const fetchExamResults = async () => {
    try {
      setDataLoading(true);
      
      let learnerId = learner.id;
      
      if (!learnerId && learner.email) {
        const lookupRes = await apiPost('/learner-profile/actions', { action: 'lookup-learner-by-email', email: learner.email });
        if (lookupRes?.data?.id) {
          learnerId = lookupRes.data.id;
        }
      }
      
      if (!learnerId) {
        return;
      }

      const res = await apiPost('/learner-profile/actions', { action: 'fetch-learner-result-data', learnerId });
      const markEntries: any[] = res?.data?.markEntries ?? [];
      const timetableData: any[] = res?.data?.timetable ?? [];

      // Create a map of assessment_id -> unique subjects
      const assessmentSubjectsMap = new Map();
      timetableData.forEach(tt => {
        if (!assessmentSubjectsMap.has(tt.assessment_id)) {
          assessmentSubjectsMap.set(tt.assessment_id, []);
        }
        const existingSubjects = assessmentSubjectsMap.get(tt.assessment_id);
        if (!existingSubjects.find((s: any) => s.course_name === tt.course_name)) {
          assessmentSubjectsMap.get(tt.assessment_id).push(tt);
        }
      });

      // Process mark entries to create exam results
      const results: ExamResult[] = [];
      
      (markEntries || []).forEach((entry: any) => {
        const assessment = entry.assessments;
        const subjects = assessmentSubjectsMap.get(entry.assessment_id) || [];
        const syllabusSubject = assessment?.syllabus_coverage?.subjects?.find(
          (s: any) => s.id === entry.subject_id
        );
        const publishedTt = assessment?.published_timetable?.find(
          (tt: any) =>
            (entry.subject_id && tt.subject_id === entry.subject_id) ||
            (syllabusSubject?.name && tt.course_name === syllabusSubject.name)
        );
        const singleTimetableSubject = subjects.length === 1 ? subjects[0] : undefined;
        const subjectName =
          syllabusSubject?.name ||
          publishedTt?.course_name ||
          singleTimetableSubject?.course_name ||
          assessment?.course_name ||
          'General';

        const isAbsentOrExempt = Boolean(entry.is_absent || entry.is_exempt);
        const marksObtained = isAbsentOrExempt ? 0 : (entry.marks_obtained != null ? Number(entry.marks_obtained) : 0);
        const totalMarks = [entry.total_marks, syllabusSubject?.totalMarks, assessment?.total_marks]
          .map((v) => (v != null ? Number(v) : NaN))
          .find((n) => Number.isFinite(n) && n > 0) ?? 100;
        const percentage = isAbsentOrExempt
          ? 0
          : entry.percentage != null
            ? Number(entry.percentage)
            : (totalMarks > 0 ? Math.round((marksObtained / totalMarks) * 100) : 0);
        const calculatedGrade = entry.is_absent
          ? 'Absent'
          : entry.is_exempt
            ? 'Exempt'
            : calculateGrade(percentage);

        const hasSpecificSubject = Boolean(syllabusSubject?.name || publishedTt?.course_name || singleTimetableSubject?.course_name);
        const examName = hasSpecificSubject && assessment?.assessment_code
          ? `${assessment.assessment_code} - ${subjectName}`
          : (assessment?.assessment_code || subjectName || 'Unknown Exam');

        results.push({
          id: entry.id,
          learner_id: learnerId,
          exam_id: entry.assessment_id,
          subject: subjectName,
          exam_name: examName,
          exam_type: assessment?.type || 'exam',
          marks_obtained: marksObtained,
          total_marks: totalMarks,
          percentage,
          grade: calculatedGrade,
          exam_date: publishedTt?.exam_date || singleTimetableSubject?.exam_date || subjects[0]?.exam_date || assessment?.start_date || entry.created_at,
          academic_year: assessment?.academic_year || 'Current',
          class_name: assessment?.target_classes?.grade
            ? `Class ${assessment.target_classes.grade}${assessment.target_classes.sections?.[0] ? `-${assessment.target_classes.sections[0]}` : ''}`
            : '',
          remarks: entry.is_absent ? 'Learner was absent' : entry.is_exempt ? 'Exempt' : (entry.remarks || ''),
          created_at: entry.created_at
        });
      });

      setExamResults(results);
      
      // Calculate subject summaries
      const subjectSummaryMap = new Map<string, ExamResult[]>();
      results.forEach(result => {
        if (!subjectSummaryMap.has(result.subject)) {
          subjectSummaryMap.set(result.subject, []);
        }
        subjectSummaryMap.get(result.subject)!.push(result);
      });

      const summaries: SubjectSummary[] = Array.from(subjectSummaryMap.entries()).map(([subject, subjectResults]) => {
        const sortedResults = [...subjectResults].sort((a, b) => new Date(a.exam_date).getTime() - new Date(b.exam_date).getTime());
        const scoredResults = sortedResults.filter((r) => r.grade !== 'Absent' && r.grade !== 'Exempt');
        const totalPercentage = scoredResults.reduce((sum, result) => sum + result.percentage, 0);
        const averagePercentage = scoredResults.length > 0 ? totalPercentage / scoredResults.length : 0;
        const bestScore = scoredResults.length > 0 ? Math.max(...scoredResults.map((r) => r.percentage)) : 0;
        const latestGrade = sortedResults[sortedResults.length - 1]?.grade || 'N/A';

        // Calculate trend (comparing last 2 scored results)
        let trend: 'up' | 'down' | 'stable' = 'stable';
        if (scoredResults.length >= 2) {
          const latest = scoredResults[scoredResults.length - 1].percentage;
          const previous = scoredResults[scoredResults.length - 2].percentage;
          if (latest > previous) trend = 'up';
          else if (latest < previous) trend = 'down';
        }

        return {
          subject,
          total_exams: subjectResults.length,
          average_percentage: Math.round(averagePercentage * 100) / 100,
          best_score: bestScore,
          latest_grade: latestGrade,
          trend
        };
      });

      setSubjectSummaries(summaries);
    } finally {
      setDataLoading(false);
    }
  };

  const getGradeColor = (grade: string) => {
    switch (grade.toUpperCase()) {
      case 'A+': case 'A': return 'bg-green-50 text-green-700';
      case 'B+': case 'B': return 'bg-blue-50 text-blue-700';
      case 'C+': case 'C': return 'bg-yellow-50 text-yellow-700';
      case 'D': return 'bg-orange-50 text-orange-700';
      case 'F': return 'bg-red-50 text-red-700';
      case 'ABSENT': return 'bg-gray-50 text-gray-700';
      default: return 'bg-gray-50 text-gray-700';
    }
  };

  const getExamTypeIcon = (type: string) => {
    switch (type.toLowerCase()) {
      case 'final': case 'final_exam': return <GraduationCap className="h-4 w-4" />;
      case 'midterm': case 'mid_term': case 'term_exam': return <BookOpen className="h-4 w-4" />;
      case 'unit_test': case 'unit test': return <Target className="h-4 w-4" />;
      case 'assignment': return <BookOpen className="h-4 w-4" />;
      case 'project': return <Award className="h-4 w-4" />;
      case 'quiz': return <Target className="h-4 w-4" />;
      case 'practical': case 'practical_exam': return <Award className="h-4 w-4" />;
      case 'oral': return <BookOpen className="h-4 w-4" />;
      default: return <BookOpen className="h-4 w-4" />;
    }
  };

  const getTrendIcon = (trend: string) => {
    switch (trend) {
      case 'up': return <TrendingUp className="h-4 w-4 text-green-600" />;
      case 'down': return <TrendingUp className="h-4 w-4 text-red-600 rotate-180" />;
      default: return <BarChart3 className="h-4 w-4 text-gray-600" />;
    }
  };

  const filteredResults = examResults.filter(result => {
    const subjectMatch = selectedSubject === 'all' || result.subject === selectedSubject;
    const typeMatch = selectedExamType === 'all' || result.exam_type === selectedExamType;
    return subjectMatch && typeMatch;
  });

  const uniqueSubjects = Array.from(new Set(examResults.map(r => r.subject)));
  const uniqueExamTypes = Array.from(new Set(examResults.map(r => r.exam_type)));

  if (loading || dataLoading) {
    return (
      <div className="p-6">
        <div className="animate-pulse space-y-4">
          <div className="h-4 bg-gray-100 rounded w-1/3"></div>
          <div className="flex gap-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-8 bg-gray-100 rounded-full w-24"></div>
            ))}
          </div>
          {[1, 2, 3].map((i) => (
            <div key={i} className="bg-gray-50 h-24 rounded-xl"></div>
          ))}
        </div>
      </div>
    );
  }

  const EmptyState = () => (
    <div className="text-center py-16">
      <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-gray-50 mb-4">
        <GraduationCap className="h-6 w-6 text-gray-400" />
      </div>
      <h3 className="text-sm font-medium text-gray-900 mb-1">No exam results found</h3>
      <p className="text-xs text-gray-500 max-w-sm mx-auto">
        No exam results have been recorded for this learner yet.
      </p>
    </div>
  );

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="h-8 w-8 rounded-lg bg-purple-50 flex items-center justify-center">
          <GraduationCap className="h-4 w-4 text-purple-600" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-gray-900">Exam Results</h3>
          <p className="text-sm text-gray-500">
            Academic performance and examination records
          </p>
        </div>
      </div>

      {examResults.length === 0 ? (
        <EmptyState />
      ) : (
        <>
          {/* Subject Summaries */}
          {subjectSummaries.length > 0 && (
            <div>
              <h4 className="font-semibold text-gray-900 mb-3">Subject Overview</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {subjectSummaries.map((summary) => (
                  <div key={summary.subject} className="bg-white border border-gray-100 rounded-xl p-4">
                    <div className="flex items-center justify-between mb-2">
                      <h5 className="font-semibold text-gray-900">{summary.subject}</h5>
                      {getTrendIcon(summary.trend)}
                    </div>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-gray-600">Average</span>
                        <span className="font-medium text-gray-900">{summary.average_percentage}%</span>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-gray-600">Best Score</span>
                        <span className="font-medium text-gray-900">{summary.best_score}%</span>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-gray-600">Latest Grade</span>
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${getGradeColor(summary.latest_grade)}`}>
                          {summary.latest_grade}
                        </span>
                      </div>
                      <div className="text-xs text-gray-500">
                        {summary.total_exams} exam{summary.total_exams !== 1 ? 's' : ''}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Filters */}
          <div className="flex flex-wrap gap-3">
            <div className="flex gap-1 p-1 bg-gray-50 rounded-lg">
              <button
                onClick={() => setSelectedSubject('all')}
                className={`py-2 px-3 rounded-md text-sm font-medium transition-colors ${
                  selectedSubject === 'all'
                    ? 'bg-white text-gray-900'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                All Subjects
              </button>
              {uniqueSubjects.map((subject) => (
                <button
                  key={subject}
                  onClick={() => setSelectedSubject(subject)}
                  className={`py-2 px-3 rounded-md text-sm font-medium transition-colors ${
                    selectedSubject === subject
                      ? 'bg-white text-gray-900'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {subject}
                </button>
              ))}
            </div>

            <div className="flex gap-1 p-1 bg-gray-50 rounded-lg">
              <button
                onClick={() => setSelectedExamType('all')}
                className={`py-2 px-3 rounded-md text-sm font-medium transition-colors ${
                  selectedExamType === 'all'
                    ? 'bg-white text-gray-900'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                All Types
              </button>
              {uniqueExamTypes.map((type) => (
                <button
                  key={type}
                  onClick={() => setSelectedExamType(type)}
                  className={`py-2 px-3 rounded-md text-sm font-medium transition-colors ${
                    selectedExamType === type
                      ? 'bg-white text-gray-900'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {type.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}
                </button>
              ))}
            </div>
          </div>

          {/* Exam Results List */}
          <div>
            <h4 className="font-semibold text-gray-900 mb-3">
              Exam Results ({filteredResults.length})
            </h4>
            <div className="space-y-3">
              {filteredResults.map((result) => (
                <div key={result.id} className="bg-white border border-gray-100 rounded-xl p-4">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-3">
                      <div className="h-10 w-10 rounded-lg bg-purple-50 flex items-center justify-center">
                        {getExamTypeIcon(result.exam_type)}
                      </div>
                      <div>
                        <h5 className="font-semibold text-gray-900">{result.exam_name}</h5>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="text-sm font-medium text-gray-700">{result.subject}</span>
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-700">
                            {result.exam_type.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}
                          </span>
                          <span className="text-xs text-gray-500">
                            {new Date(result.exam_date).toLocaleDateString()}
                          </span>
                        </div>
                      </div>
                    </div>
                    
                    <div className="text-right">
                      <div className="text-2xl font-bold text-gray-900">
                        {result.grade === 'Absent' ? 'Absent' : `${result.percentage}%`}
                      </div>
                      <div className="text-xs text-gray-500">
                        {result.grade === 'Absent' ? 'Was absent' : `${result.marks_obtained}/${result.total_marks} marks`}
                      </div>
                    </div>
                  </div>
                  
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-4 text-sm text-gray-600">
                      {result.academic_year && (
                        <div className="flex items-center gap-1">
                          <Calendar className="h-4 w-4" />
                          <span>{result.academic_year}</span>
                        </div>
                      )}
                      {result.class_name && (
                        <span>{result.class_name}</span>
                      )}
                    </div>
                    
                    <div className="flex items-center gap-2">
                      <span className={`inline-flex items-center px-3 py-1 rounded-full text-sm font-medium ${getGradeColor(result.grade)}`}>
                        Grade {result.grade}
                      </span>
                      
                      {/* Progress bar - only show if not absent */}
                      {result.grade !== 'Absent' && (
                        <div className="w-20 bg-gray-100 rounded-full h-2">
                          <div 
                            className={`h-2 rounded-full ${
                              result.percentage >= 90 ? 'bg-green-500' :
                              result.percentage >= 80 ? 'bg-blue-500' :
                              result.percentage >= 70 ? 'bg-yellow-500' :
                              result.percentage >= 60 ? 'bg-orange-500' :
                              'bg-red-500'
                            }`}
                            style={{ width: `${result.percentage}%` }}
                          ></div>
                        </div>
                      )}
                    </div>
                  </div>
                  
                  {result.remarks && (
                    <div className="mt-3 p-2 bg-gray-50 rounded-lg">
                      <p className="text-sm text-gray-700">{result.remarks}</p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default ExamResultsTab;