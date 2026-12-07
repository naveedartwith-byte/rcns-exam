import type { Result } from '../types/result.ts';
import type { MasterQuestion } from '../types/question.ts';
import type { Assignment } from '../types/assignment.ts';
import type { Exam } from '../types/exam.ts';
import type { StudentProfile } from '../types/student.ts';
import { gradeExamSubmission, calculateKmuGrade } from './secureGrading.ts';

function parseTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.toDate === 'function') return val.toDate().getTime();
  const d = new Date(val).getTime();
  return isNaN(d) ? 0 : d;
}

export function sortResultsNewestFirst(results: Result[]): Result[] {
  return [...results].sort((a, b) => {
    const timeA = parseTimestampMs(a.submittedAt || a.evaluatedAt || (a as any).createdAt);
    const timeB = parseTimestampMs(b.submittedAt || b.evaluatedAt || (b as any).createdAt);
    return timeB - timeA;
  });
}

/**
 * Normalizes cohort strings (e.g. "Batch 14th", "Batch 14", "14" -> "14";
 * "Semester 6", "6th", "6" -> "6") for resilient filtering.
 */
export function normalizeCohortToken(val?: string): string {
  if (!val) return '';
  const cleaned = val.trim().toLowerCase();
  const digits = cleaned.match(/\d+/);
  return digits ? digits[0] : cleaned;
}

/**
 * Reconciles finalized `results` documents with submitted `assignments` in memory (read-only).
 * Ensures every student who submitted the examination appears in Admin/Teacher reports
 * even if their `results` document write was interrupted or delayed, while preventing duplicates
 * and preserving all existing result records unchanged.
 */
export function reconcileExamResultsWithAssignments(params: {
  results: Result[];
  assignments: Assignment[];
  masterQuestions: MasterQuestion[];
  exam?: Exam | null;
  studentsMap?: Record<string, StudentProfile>;
}): Result[] {
  const { results, assignments, masterQuestions, exam, studentsMap } = params;

  const byStudent = new Map<string, Result>();
  for (const r of results) {
    if (!r.studentId) continue;
    const existing = byStudent.get(r.studentId);
    if (!existing || (existing.status !== 'graded' && r.status === 'graded')) {
      byStudent.set(r.studentId, r);
    }
  }

  for (const a of assignments) {
    if (!a.studentId || byStudent.has(a.studentId)) continue;
    const isSubmitted = a.status === 'submitted' || a.status === 'graded' || Boolean(a.submittedAt);
    if (!isSubmitted) continue;

    const profile = studentsMap?.[a.studentId];
    const studentName =
      a.studentName && a.studentName !== 'Student Candidate'
        ? a.studentName
        : profile?.name || 'Student Candidate';
    const kmuRegistrationNo = a.kmuRegistrationNo || profile?.kmuRegistrationNo || '';
    const fatherName = (a as any).fatherName || profile?.fatherName || '';
    const program = a.program || exam?.program || profile?.program || '';
    const semester = a.semester || exam?.semester || profile?.semester || '';
    const batch = a.batch || exam?.batch || profile?.batch || '';

    const hasAnswers = Boolean(a.answers && Object.keys(a.answers).length > 0);
    if (masterQuestions.length > 0 && hasAnswers) {
      const mcqScored = gradeExamSubmission(masterQuestions, a.answers!, exam?.passingMarks);
      byStudent.set(a.studentId, {
        id: `${a.studentId}_${a.examId}`,
        examId: a.examId,
        studentId: a.studentId,
        studentName,
        kmuRegistrationNo,
        fatherName,
        examTitle: a.examTitle || exam?.title || 'Academic Examination',
        examType: (a.examType || exam?.type || 'exam') as any,
        subject: a.subject || exam?.subject || 'Clinical Assessment',
        program,
        semester,
        batch,
        marks: mcqScored.obtainedMarks,
        totalMarks: mcqScored.totalMarks || Number(a.totalMarks) || Number(exam?.totalMarks) || 100,
        percentage: mcqScored.percentage,
        passed: mcqScored.passed,
        grade: mcqScored.grade || calculateKmuGrade(mcqScored.percentage),
        status: 'graded',
        answersCount: mcqScored.answersCount,
        correctCount: mcqScored.correctCount,
        mcqMarks: mcqScored.obtainedMarks,
        mcqTotalMarks: mcqScored.totalMarks,
        totalQuestions: masterQuestions.length,
        totalMCQs: masterQuestions.length,
        answeredMCQs: mcqScored.answersCount,
        correctMCQs: mcqScored.correctCount,
        incorrectMCQs: Math.max(0, mcqScored.answersCount - mcqScored.correctCount),
        unansweredMCQs: Math.max(0, masterQuestions.length - mcqScored.answersCount),
        answers: a.answers,
        submittedAt: a.submittedAt || new Date().toISOString(),
      });
    } else {
      const fallbackAnswersCount =
        a.answersCount ?? (a.answers ? Object.keys(a.answers).length : 0);
      byStudent.set(a.studentId, {
        id: `${a.studentId}_${a.examId}`,
        examId: a.examId,
        studentId: a.studentId,
        studentName,
        kmuRegistrationNo,
        fatherName,
        examTitle: a.examTitle || exam?.title || 'Academic Examination',
        examType: (a.examType || exam?.type || 'exam') as any,
        subject: a.subject || exam?.subject || 'Clinical Assessment',
        program,
        semester,
        batch,
        marks: 0,
        totalMarks: Number(a.totalMarks) || Number(exam?.totalMarks) || 100,
        percentage: 0,
        passed: false,
        grade: 'F',
        status: a.status === 'graded' ? 'graded' : 'pending',
        answersCount: fallbackAnswersCount,
        totalMCQs: masterQuestions.length || undefined,
        answers: a.answers || {},
        submittedAt: a.submittedAt || new Date().toISOString(),
      });
    }
  }

  return sortResultsNewestFirst(Array.from(byStudent.values()));
}
