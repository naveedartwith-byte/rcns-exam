import type { Exam } from '../types/exam.ts';
import type { Result } from '../types/result.ts';
import type { StudentProfile } from '../types/student.ts';
import type { UserRole } from '../types/user.ts';
import { isAdminRole } from './permissions.ts';
import { classifyExamCategory } from './examAnalytics.ts';
import { normalizeCohortToken } from './resultReconciliation.ts';
import { sortStudentsByKmuRegistration } from './kmuRegistration.ts';
import { calculateKmuGrade } from './secureGrading.ts';
import { isVerifiedFinalResult } from './topperCalculation.ts';
import { parseDateToMillis } from './dateTime.ts';

export type ConsolidatedExamCategory = 'quiz' | 'midterm';

export interface ConsolidatedPaperColumn {
  examId: string;
  title: string;
  subject: string;
  maxMarks: number;
  startAtMs: number;
}

export interface ConsolidatedPaperCell {
  examId: string;
  status: 'finalized' | 'not_attempted';
  marks: number | null;
  maxMarks: number;
}

export interface ConsolidatedStudentRow {
  srNo: number;
  studentId: string;
  kmuRegistrationNo: string;
  studentName: string;
  fatherName: string;
  paperScores: Record<string, ConsolidatedPaperCell>;
  attemptedPapersCount: number;
  totalObtainedMarks: number;
  totalMaximumMarks: number;
  overallPercentage: number;
  grade: string;
}

export interface ConsolidatedTotalsRow {
  paperSums: Record<string, number>;
  paperAttemptCounts: Record<string, number>;
  grandTotalObtained: number;
  grandTotalMaximum: number;
  cohortOverallPercentage: number;
  cohortGrade: string;
}

export interface ConsolidatedResultReport {
  examType: ConsolidatedExamCategory;
  batch: string;
  semester: string;
  academicSession: string;
  generatedAtIso: string;
  papers: ConsolidatedPaperColumn[];
  rows: ConsolidatedStudentRow[];
  totals: ConsolidatedTotalsRow;
}

/**
 * Enforces strict Admin-only access to consolidated batch/semester result reports.
 */
export function canAccessAdminConsolidatedResults(role: UserRole | null | undefined): boolean {
  return isAdminRole(role);
}

/**
 * Selects all non-draft, non-archived, non-cancelled/deleted exams belonging strictly
 * to the selected (examType, batch, semester) cohort, ordered chronologically.
 */
export function selectConsolidatedExams(params: {
  exams: Exam[];
  examType: ConsolidatedExamCategory;
  batch: string;
  semester: string;
  results?: Result[];
}): ConsolidatedPaperColumn[] {
  const { exams, examType, batch, semester, results = [] } = params;
  if (!Array.isArray(exams) || !batch.trim() || !semester.trim()) {
    return [];
  }

  const targetBatch = normalizeCohortToken(batch);
  const targetSemester = normalizeCohortToken(semester);

  const matching = exams
    .filter((exam) => {
      if (!exam || !exam.id) return false;
      const rawAny = exam as any;
      if (rawAny.deleted === true || rawAny.cancelled === true) return false;
      if (exam.status === 'draft' || exam.status === 'archived') return false;
      if (classifyExamCategory(exam) !== examType) return false;

      const exBatch = normalizeCohortToken(exam.batch);
      const exSem = normalizeCohortToken(exam.semester);
      return Boolean(exBatch && exSem) && exBatch === targetBatch && exSem === targetSemester;
    })
    .map((exam) => {
      let maxMarks = Number(exam.totalMarks);
      if (!Number.isFinite(maxMarks) || maxMarks <= 0) {
        const sample = results.find(
          (r) => r.examId === exam.id && isVerifiedFinalResult(r) && Number(r.totalMarks) > 0
        );
        maxMarks = sample ? Number(sample.totalMarks) : 0;
      }

      const startAtMs = parseDateToMillis(exam.startAt || exam.createdAt || exam.updatedAt) || 0;
      const cleanTitle = (exam.title || exam.subject || 'Paper').trim();
      const cleanSubject = (exam.subject || cleanTitle).trim();

      return {
        examId: exam.id,
        title: cleanTitle,
        subject: cleanSubject,
        maxMarks: Number.isFinite(maxMarks) && maxMarks > 0 ? maxMarks : 0,
        startAtMs,
      };
    });

  matching.sort((a, b) => {
    if (a.startAtMs !== b.startAtMs) return a.startAtMs - b.startAtMs;
    return a.title.localeCompare(b.title);
  });

  return matching;
}

function inferAcademicSession(papers: ConsolidatedPaperColumn[]): string {
  const years = new Set<number>();
  for (const p of papers) {
    if (p.startAtMs > 0) {
      const y = new Date(p.startAtMs).getUTCFullYear();
      if (Number.isFinite(y) && y >= 2000 && y <= 2100) {
        years.add(y);
      }
    }
  }
  if (years.size === 0) return 'N/A';
  const sorted = Array.from(years).sort((a, b) => a - b);
  return sorted.length === 1 ? String(sorted[0]) : `${sorted[0]}–${sorted[sorted.length - 1]}`;
}

/**
 * Builds the consolidated batch/semester report across dynamic paper columns.
 * - Counts ONLY verified finalized results (`graded` | `published` | `reviewed`).
 * - Excludes pending written grading & invalid results.
 * - Deduplicates by (studentId, examId).
 * - Preserves genuine 0 marks distinctly from missing/not-attempted papers.
 * - Includes registered cohort students plus any student who has finalized paper results.
 */
export function buildConsolidatedReport(params: {
  papers: ConsolidatedPaperColumn[];
  results: Result[];
  cohortStudents: StudentProfile[];
  examType: ConsolidatedExamCategory;
  batch: string;
  semester: string;
  generatedAtIso?: string;
}): ConsolidatedResultReport {
  const {
    papers,
    results,
    cohortStudents,
    examType,
    batch,
    semester,
    generatedAtIso = new Date().toISOString(),
  } = params;

  const paperMap = new Map<string, ConsolidatedPaperColumn>();
  papers.forEach((p) => paperMap.set(p.examId, p));

  const targetBatch = normalizeCohortToken(batch);
  const targetSemester = normalizeCohortToken(semester);

  // 1. Deduplicate verified finalized results by (studentId, examId) strictly for selected papers
  const verifiedByStudentAndExam = new Map<string, Result>();
  for (const res of results || []) {
    if (!isVerifiedFinalResult(res)) continue;
    if (!paperMap.has(res.examId)) continue;

    // Guard cohort metadata if stored on result doc
    const rBatch = normalizeCohortToken(res.batch);
    const rSem = normalizeCohortToken(res.semester);
    if (rBatch && rBatch !== targetBatch) continue;
    if (rSem && rSem !== targetSemester) continue;

    const dedupeKey = `${res.studentId.trim()}__${res.examId.trim()}`;
    if (!verifiedByStudentAndExam.has(dedupeKey)) {
      verifiedByStudentAndExam.set(dedupeKey, res);
    }
  }

  // 2. Build student candidate directory: registered cohort students unioned with finalized-result candidates
  const studentDirectory = new Map<
    string,
    { uid: string; studentName: string; fatherName: string; kmuRegistrationNo: string }
  >();

  for (const student of cohortStudents || []) {
    if (!student?.uid) continue;
    const sBatch = normalizeCohortToken(student.batch);
    const sSem = normalizeCohortToken(student.semester);
    if (sBatch !== targetBatch || sSem !== targetSemester) continue;

    studentDirectory.set(student.uid, {
      uid: student.uid,
      studentName: (student.name || '').trim() || 'Student Candidate',
      fatherName: (student.fatherName || '').trim() || '—',
      kmuRegistrationNo: (student.kmuRegistrationNo || '').trim() || 'N/A',
    });
  }

  for (const res of verifiedByStudentAndExam.values()) {
    const sid = res.studentId.trim();
    const existing = studentDirectory.get(sid);
    const rName = (res.studentName || '').trim();
    const rFather = (res.fatherName || '').trim();
    const rKmu = (res.kmuRegistrationNo || '').trim();

    if (!existing) {
      studentDirectory.set(sid, {
        uid: sid,
        studentName: rName || 'Student Candidate',
        fatherName: rFather || '—',
        kmuRegistrationNo: rKmu || 'N/A',
      });
    } else {
      if (existing.studentName === 'Student Candidate' && rName) existing.studentName = rName;
      if ((existing.fatherName === '—' || !existing.fatherName) && rFather) {
        existing.fatherName = rFather;
      }
      if ((existing.kmuRegistrationNo === 'N/A' || !existing.kmuRegistrationNo) && rKmu) {
        existing.kmuRegistrationNo = rKmu;
      }
    }
  }

  // Sort candidates numerically by KMU Registration Number
  const sortedStudents = sortStudentsByKmuRegistration(Array.from(studentDirectory.values()));

  const totalMaximumMarks = papers.reduce((sum, p) => sum + (Number(p.maxMarks) || 0), 0);
  const paperSums: Record<string, number> = {};
  const paperAttemptCounts: Record<string, number> = {};
  papers.forEach((p) => {
    paperSums[p.examId] = 0;
    paperAttemptCounts[p.examId] = 0;
  });

  let grandTotalObtained = 0;
  let grandTotalMaximum = 0;

  const rows: ConsolidatedStudentRow[] = sortedStudents.map((stu, idx) => {
    const paperScores: Record<string, ConsolidatedPaperCell> = {};
    let totalObtainedMarks = 0;
    let attemptedPapersCount = 0;

    for (const paper of papers) {
      const res = verifiedByStudentAndExam.get(`${stu.uid}__${paper.examId}`);
      if (res) {
        const marks = Number(res.marks) || 0;
        paperScores[paper.examId] = {
          examId: paper.examId,
          status: 'finalized',
          marks,
          maxMarks: paper.maxMarks,
        };
        totalObtainedMarks = Number((totalObtainedMarks + marks).toFixed(2));
        attemptedPapersCount++;
        paperSums[paper.examId] = Number((paperSums[paper.examId] + marks).toFixed(2));
        paperAttemptCounts[paper.examId]++;
      } else {
        paperScores[paper.examId] = {
          examId: paper.examId,
          status: 'not_attempted',
          marks: null,
          maxMarks: paper.maxMarks,
        };
      }
    }

    const overallPercentage =
      totalMaximumMarks > 0
        ? Number(((totalObtainedMarks / totalMaximumMarks) * 100).toFixed(2))
        : 0;
    const grade = attemptedPapersCount > 0 ? calculateKmuGrade(overallPercentage) : 'N/A';

    grandTotalObtained = Number((grandTotalObtained + totalObtainedMarks).toFixed(2));
    grandTotalMaximum = Number((grandTotalMaximum + totalMaximumMarks).toFixed(2));

    return {
      srNo: idx + 1,
      studentId: stu.uid,
      kmuRegistrationNo: stu.kmuRegistrationNo,
      studentName: stu.studentName,
      fatherName: stu.fatherName,
      paperScores,
      attemptedPapersCount,
      totalObtainedMarks,
      totalMaximumMarks,
      overallPercentage,
      grade,
    };
  });

  const cohortOverallPercentage =
    grandTotalMaximum > 0
      ? Number(((grandTotalObtained / grandTotalMaximum) * 100).toFixed(2))
      : 0;

  return {
    examType,
    batch: batch.trim(),
    semester: semester.trim(),
    academicSession: inferAcademicSession(papers),
    generatedAtIso,
    papers,
    rows,
    totals: {
      paperSums,
      paperAttemptCounts,
      grandTotalObtained,
      grandTotalMaximum,
      cohortOverallPercentage,
      cohortGrade: rows.some((r) => r.attemptedPapersCount > 0)
        ? calculateKmuGrade(cohortOverallPercentage)
        : 'N/A',
    },
  };
}
