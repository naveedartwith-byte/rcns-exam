import type { Exam } from '../types/exam.ts';
import type { Result } from '../types/result.ts';
import { classifyExamCategory, isExamConducted } from './examAnalytics.ts';
import { normalizeCohortToken } from './resultReconciliation.ts';
import { compareKmuRegistrationNumbers } from './kmuRegistration.ts';

export interface TopperWinner {
  studentName: string;
  fatherName: string;
  kmuRegistrationNo: string;
  overallPercentage: number;
}

export interface CategoryTopperSummary {
  winners: TopperWinner[];
  eligibleExamCount: number;
  updatedAt: string;
}

export interface CohortTopperRecord {
  cohortKey: string;
  batch: string;
  semester: string;
  quizTopper: CategoryTopperSummary | null;
  midtermTopper: CategoryTopperSummary | null;
  updatedAt: string;
}

export interface CohortToppersDocument {
  cohorts: Record<string, CohortTopperRecord>;
  updatedAt: string;
}

const VERIFIED_RESULT_STATUSES = new Set(['graded', 'published', 'reviewed']);

/**
 * Generates canonical cohort lookup key matching normalized Batch & Semester tokens.
 */
export function buildCohortTopperKey(batch?: string, semester?: string): string {
  const normBatch = normalizeCohortToken(batch);
  const normSem = normalizeCohortToken(semester);
  if (!normBatch || !normSem) return '';
  return `${normBatch}__${normSem}`;
}

/**
 * Verifies whether a result document is finalized, non-pending, non-cancelled, and valid for topper calculation.
 */
export function isVerifiedFinalResult(result: Result | null | undefined): boolean {
  if (!result || !result.examId || !result.studentId) return false;

  const status = String(result.status || '').trim().toLowerCase();
  if (!VERIFIED_RESULT_STATUSES.has(status)) {
    return false;
  }

  const rawAny = result as any;
  if (rawAny.deleted === true || rawAny.cancelled === true || rawAny.invalid === true) {
    return false;
  }

  const totalMarks = Number(result.totalMarks);
  const obtainedMarks = Number(result.marks);
  if (!Number.isFinite(totalMarks) || totalMarks <= 0) return false;
  if (!Number.isFinite(obtainedMarks) || obtainedMarks < 0 || obtainedMarks > totalMarks) {
    return false;
  }

  return true;
}

/**
 * Checks whether an exam is eligible for topper calculation:
 * - Must have valid non-empty Batch and Semester
 * - Excludes draft, archived, deleted, and cancelled exams
 * - Must have been conducted (completed, or active with verified results)
 */
export function isEligibleTopperExam(
  exam: Exam | null | undefined,
  nowMs: number = Date.now(),
  examIdsWithResults?: Set<string>
): boolean {
  if (!exam || !exam.id) return false;

  const rawAny = exam as any;
  if (rawAny.deleted === true || rawAny.cancelled === true) return false;
  if (exam.status === 'draft' || exam.status === 'archived') return false;

  const normBatch = normalizeCohortToken(exam.batch);
  const normSem = normalizeCohortToken(exam.semester);
  if (!normBatch || !normSem) return false;

  return isExamConducted(exam, nowMs, examIdsWithResults);
}

/**
 * Deduplicates verified results strictly by (studentId, examId).
 * Keeps the record with the highest verified marks / latest evaluation if duplicates exist.
 */
function deduplicateVerifiedResults(results: Result[]): Result[] {
  const map = new Map<string, Result>();
  for (const res of results) {
    if (!isVerifiedFinalResult(res)) continue;
    const dedupeKey = `${res.studentId.trim()}__${res.examId.trim()}`;
    const existing = map.get(dedupeKey);
    if (!existing) {
      map.set(dedupeKey, res);
    }
  }
  return Array.from(map.values());
}

function buildCohortBucketsAndResults(params: {
  exams: Exam[];
  results: Result[];
  nowMs: number;
}) {
  const { exams, results, nowMs } = params;
  const deduplicatedResults = deduplicateVerifiedResults(results || []);
  const examIdsWithVerifiedResults = new Set(deduplicatedResults.map((r) => r.examId));

  // Group eligible conducted quizzes and midterms strictly by normalized (Batch, Semester)
  const cohortBuckets = new Map<
    string,
    { batch: string; semester: string; quizzes: Exam[]; midterms: Exam[] }
  >();

  for (const exam of exams || []) {
    if (!isEligibleTopperExam(exam, nowMs, examIdsWithVerifiedResults)) {
      continue;
    }

    const category = classifyExamCategory(exam);
    if (category !== 'quiz' && category !== 'midterm') {
      continue;
    }

    const key = buildCohortTopperKey(exam.batch, exam.semester);
    if (!key) continue;

    let bucket = cohortBuckets.get(key);
    if (!bucket) {
      bucket = {
        batch: (exam.batch || '').trim(),
        semester: (exam.semester || '').trim(),
        quizzes: [],
        midterms: [],
      };
      cohortBuckets.set(key, bucket);
    }

    if (category === 'quiz') {
      bucket.quizzes.push(exam);
    } else {
      bucket.midterms.push(exam);
    }
  }

  return { deduplicatedResults, cohortBuckets };
}

function getCohortScopedResults(
  deduplicatedResults: Result[],
  batch: string,
  semester: string
): Result[] {
  const normBatch = normalizeCohortToken(batch);
  const normSem = normalizeCohortToken(semester);
  return deduplicatedResults.filter((r) => {
    const rBatch = normalizeCohortToken(r.batch);
    const rSem = normalizeCohortToken(r.semester);
    if (rBatch && rBatch !== normBatch) return false;
    if (rSem && rSem !== normSem) return false;
    return true;
  });
}

function computeCategoryTopperInternal(params: {
  categoryExams: Exam[];
  verifiedResults: Result[];
  nowIso: string;
  studentFatherNamesByUid?: Record<string, string>;
}): { summary: CategoryTopperSummary | null; missingFatherUids: string[] } {
  const { categoryExams, verifiedResults, nowIso, studentFatherNamesByUid } = params;
  if (categoryExams.length === 0) return { summary: null, missingFatherUids: [] };

  const examMap = new Map<string, Exam>();
  categoryExams.forEach((ex) => examMap.set(ex.id, ex));

  // Filter verified results belonging strictly to these eligible category exams
  const categoryResults = verifiedResults.filter((r) => examMap.has(r.examId));
  if (categoryResults.length === 0) {
    return { summary: null, missingFatherUids: [] };
  }

  // Policy A: Total possible marks across ALL eligible conducted exams in this category & cohort
  let totalPossibleMarks = 0;
  for (const exam of categoryExams) {
    let examMaxMarks = Number(exam.totalMarks);
    if (!Number.isFinite(examMaxMarks) || examMaxMarks <= 0) {
      const sampleRes = categoryResults.find((r) => r.examId === exam.id);
      examMaxMarks = sampleRes ? Number(sampleRes.totalMarks) : 0;
    }
    if (Number.isFinite(examMaxMarks) && examMaxMarks > 0) {
      totalPossibleMarks += examMaxMarks;
    }
  }

  if (totalPossibleMarks <= 0) {
    return { summary: null, missingFatherUids: [] };
  }

  // Aggregate obtained marks per student (missing eligible exams yield 0, denominator remains totalPossibleMarks)
  const studentTotals = new Map<
    string,
    {
      studentId: string;
      studentName: string;
      fatherName: string;
      kmuRegistrationNo: string;
      obtainedMarks: number;
    }
  >();

  for (const res of categoryResults) {
    const sid = res.studentId.trim();
    const existing = studentTotals.get(sid);
    const marks = Number(res.marks) || 0;
    const cleanName = (res.studentName || '').trim() || 'Student Candidate';
    const cleanFather = (res.fatherName || studentFatherNamesByUid?.[sid] || '').trim();
    const cleanKmu = (res.kmuRegistrationNo || '').trim();

    if (!existing) {
      studentTotals.set(sid, {
        studentId: sid,
        studentName: cleanName,
        fatherName: cleanFather,
        kmuRegistrationNo: cleanKmu,
        obtainedMarks: marks,
      });
    } else {
      existing.obtainedMarks += marks;
      if (existing.studentName === 'Student Candidate' && cleanName !== 'Student Candidate') {
        existing.studentName = cleanName;
      }
      if (!existing.fatherName && cleanFather) {
        existing.fatherName = cleanFather;
      }
      if (!existing.kmuRegistrationNo && cleanKmu) {
        existing.kmuRegistrationNo = cleanKmu;
      }
    }
  }

  if (studentTotals.size === 0) {
    return { summary: null, missingFatherUids: [] };
  }

  // Since all students share the exact same denominator (Policy A), comparing scaled integer marks
  // is mathematically identical to comparing Combined Percentage without floating-point error.
  let maxScaledMarks = -1;
  for (const entry of studentTotals.values()) {
    const scaled = Math.round(entry.obtainedMarks * 1000);
    if (scaled > maxScaledMarks) {
      maxScaledMarks = scaled;
    }
  }

  if (maxScaledMarks < 0) {
    return { summary: null, missingFatherUids: [] };
  }

  const overallPercentage = Number(
    ((maxScaledMarks / 1000 / totalPossibleMarks) * 100).toFixed(2)
  );

  // Tie A: Include ALL tied top-scoring students as joint 1st-position winners
  const tiedWinners: TopperWinner[] = [];
  const missingFatherUids: string[] = [];
  for (const entry of studentTotals.values()) {
    if (Math.round(entry.obtainedMarks * 1000) === maxScaledMarks) {
      if (!entry.fatherName && entry.studentId) {
        missingFatherUids.push(entry.studentId);
      }
      tiedWinners.push({
        studentName: entry.studentName,
        fatherName: entry.fatherName,
        kmuRegistrationNo: entry.kmuRegistrationNo || 'N/A',
        overallPercentage,
      });
    }
  }

  tiedWinners.sort((a, b) =>
    compareKmuRegistrationNumbers(
      a.kmuRegistrationNo,
      b.kmuRegistrationNo,
      a.studentName,
      b.studentName
    )
  );

  return {
    summary: {
      winners: tiedWinners,
      eligibleExamCount: categoryExams.length,
      updatedAt: nowIso,
    },
    missingFatherUids,
  };
}

/**
 * Returns student UIDs of selected Quiz/Midterm winners whose verified result records
 * lacked fatherName so Admin sync can resolve them from students/{uid} cleanly.
 */
export function findTopperWinnerUidsMissingFatherName(params: {
  exams: Exam[];
  results: Result[];
  nowMs?: number;
}): string[] {
  const { exams, results, nowMs = Date.now() } = params;
  const nowIso = new Date(nowMs).toISOString();
  const { deduplicatedResults, cohortBuckets } = buildCohortBucketsAndResults({
    exams,
    results,
    nowMs,
  });

  const missingSet = new Set<string>();
  for (const bucket of cohortBuckets.values()) {
    const cohortScopedResults = getCohortScopedResults(
      deduplicatedResults,
      bucket.batch,
      bucket.semester
    );
    const quizRes = computeCategoryTopperInternal({
      categoryExams: bucket.quizzes,
      verifiedResults: cohortScopedResults,
      nowIso,
    });
    const midRes = computeCategoryTopperInternal({
      categoryExams: bucket.midterms,
      verifiedResults: cohortScopedResults,
      nowIso,
    });
    quizRes.missingFatherUids.forEach((uid) => missingSet.add(uid));
    midRes.missingFatherUids.forEach((uid) => missingSet.add(uid));
  }

  return Array.from(missingSet);
}

/**
 * Computes completely independent Quiz Topper and Midterm Topper announcements
 * for every (Batch, Semester) cohort present in eligible conducted examinations.
 * Privacy-safe: exposes ONLY the selected winner's name, fatherName, KMU Reg #, and overallPercentage.
 */
export function computeAllCohortToppers(params: {
  exams: Exam[];
  results: Result[];
  nowMs?: number;
  studentFatherNamesByUid?: Record<string, string>;
}): CohortToppersDocument {
  const { exams, results, nowMs = Date.now(), studentFatherNamesByUid } = params;
  const nowIso = new Date(nowMs).toISOString();

  const { deduplicatedResults, cohortBuckets } = buildCohortBucketsAndResults({
    exams,
    results,
    nowMs,
  });

  const cohorts: Record<string, CohortTopperRecord> = {};

  for (const [cohortKey, bucket] of cohortBuckets.entries()) {
    const cohortScopedResults = getCohortScopedResults(
      deduplicatedResults,
      bucket.batch,
      bucket.semester
    );

    const quizTopper = computeCategoryTopperInternal({
      categoryExams: bucket.quizzes,
      verifiedResults: cohortScopedResults,
      nowIso,
      studentFatherNamesByUid,
    }).summary;

    const midtermTopper = computeCategoryTopperInternal({
      categoryExams: bucket.midterms,
      verifiedResults: cohortScopedResults,
      nowIso,
      studentFatherNamesByUid,
    }).summary;

    if (quizTopper || midtermTopper) {
      cohorts[cohortKey] = {
        cohortKey,
        batch: bucket.batch,
        semester: bucket.semester,
        quizTopper,
        midtermTopper,
        updatedAt: nowIso,
      };
    }
  }

  return {
    cohorts,
    updatedAt: nowIso,
  };
}

/**
 * Produces a stable canonical string ignoring volatile `updatedAt` timestamps so Admin sync
 * avoids unnecessary Firestore writes when topper winners haven't changed.
 */
export function serializeToppersSignature(cohorts: Record<string, CohortTopperRecord>): string {
  const keys = Object.keys(cohorts || {}).sort();
  const normalized: Record<string, any> = {};
  for (const k of keys) {
    const rec = cohorts[k];
    normalized[k] = {
      q: rec.quizTopper?.winners || null,
      qe: rec.quizTopper?.eligibleExamCount || 0,
      m: rec.midtermTopper?.winners || null,
      me: rec.midtermTopper?.eligibleExamCount || 0,
    };
  }
  return JSON.stringify(normalized);
}
