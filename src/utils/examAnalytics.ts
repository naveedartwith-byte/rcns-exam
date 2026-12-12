import type { Exam } from '../types/exam.ts';
import type { TeacherProfile } from '../types/teacher.ts';
import { getEffectiveExamStatus, parseDateToMillis } from './dateTime.ts';

export type ConductedExamCategory = 'quiz' | 'midterm' | 'other';

export interface ExamCountBucket {
  quizzes: number;
  midterms: number;
  other: number;
  total: number;
}

export interface BatchExamCountRow extends ExamCountBucket {
  batch: string;
}

export interface SemesterExamCountRow extends ExamCountBucket {
  semester: string;
}

export interface BatchSemesterExamCountRow extends ExamCountBucket {
  batch: string;
  semester: string;
}

export interface TeacherExamCountRow extends ExamCountBucket {
  teacherKey: string;
  teacherId: string;
  teacherName: string;
  department: string;
}

export interface ConductedExamStatistics {
  totalQuizzes: number;
  totalMidterms: number;
  totalOtherExams: number;
  totalConducted: number;
  byBatch: BatchExamCountRow[];
  bySemester: SemesterExamCountRow[];
  byBatchSemester: BatchSemesterExamCountRow[];
  byTeacher: TeacherExamCountRow[];
}

/**
 * Classifies an examination record into 'quiz', 'midterm', or 'other'
 * using its authoritative `type` field, with title/subject fallback for legacy 'exam' records.
 */
export function classifyExamCategory(
  exam: Pick<Exam, 'type' | 'title' | 'subject'>
): ConductedExamCategory {
  const type = (exam.type || '').toLowerCase().trim();
  if (type === 'quiz') return 'quiz';
  if (type === 'midterm') return 'midterm';

  const title = (exam.title || '').toLowerCase().trim();
  const subject = (exam.subject || '').toLowerCase().trim();
  if (title.includes('quiz') || subject.includes('quiz')) {
    return 'quiz';
  }
  if (
    title.includes('mid-term') ||
    title.includes('midterm') ||
    title.includes('mid term') ||
    subject.includes('mid-term') ||
    subject.includes('midterm')
  ) {
    return 'midterm';
  }
  return 'other';
}

/**
 * Determines whether an examination record has been conducted:
 * - Excludes 'draft' and upcoming 'scheduled' exams.
 * - Counts 'completed' exams (including scheduled/active exams whose endAt has passed via getEffectiveExamStatus).
 * - Includes historical 'archived' exams ONLY if their schedule window ended or they have recorded results.
 */
export function isExamConducted(
  exam: Exam,
  nowMs: number = Date.now(),
  examIdsWithResults?: Set<string>
): boolean {
  if (!exam || !exam.id) return false;

  const effectiveStatus = getEffectiveExamStatus(exam, nowMs);
  if (effectiveStatus === 'completed') {
    return true;
  }

  // If an exam is currently active and candidates have already submitted results for it, count it as conducted
  if (effectiveStatus === 'active' && examIdsWithResults?.has(exam.id)) {
    return true;
  }

  if (effectiveStatus === 'archived') {
    if (examIdsWithResults?.has(exam.id)) {
      return true;
    }
    const endMillis = parseDateToMillis(exam.endAt);
    if (endMillis !== null && endMillis <= nowMs) {
      return true;
    }
    return false;
  }

  return false;
}

function incrementBucket(bucket: ExamCountBucket, category: ConductedExamCategory) {
  if (category === 'quiz') bucket.quizzes += 1;
  else if (category === 'midterm') bucket.midterms += 1;
  else bucket.other += 1;
  bucket.total += 1;
}

function normalizeLabel(value: string | undefined, fallback: string): string {
  const trimmed = (value || '').trim();
  return trimmed || fallback;
}

function resolveTeacherIdentity(
  exam: Pick<Exam, 'teacherId' | 'teacherName'>,
  teachersByUid: Map<string, TeacherProfile>,
  teachersByEmail: Map<string, TeacherProfile>,
  teachersByUniqueName: Map<string, TeacherProfile>
): { teacherKey: string; teacherId: string; teacherName: string; department: string } {
  const rawId = (exam.teacherId || '').trim();
  const rawLower = rawId.toLowerCase();
  const rawNameLower = (exam.teacherName || '').trim().toLowerCase();

  let profile =
    teachersByUid.get(rawId) ||
    teachersByEmail.get(rawLower) ||
    (rawNameLower ? teachersByUniqueName.get(rawNameLower) : undefined);

  // Align with examService.getExamsByTeacher seeded 'teacher-1' ownership for Dr. Tariq
  if (!profile && rawId === 'teacher-1') {
    profile = teachersByEmail.get('dr.tariq@royalcollege.edu.pk');
  }

  if (profile) {
    return {
      teacherKey: profile.uid,
      teacherId: profile.uid,
      teacherName: profile.name || exam.teacherName || profile.email || 'Faculty Member',
      department: profile.department || 'Faculty',
    };
  }

  const fallbackKey = rawId || rawNameLower || 'unknown-faculty';
  return {
    teacherKey: fallbackKey,
    teacherId: rawId || fallbackKey,
    teacherName: normalizeLabel(exam.teacherName, rawId || 'Faculty Member'),
    department: 'Faculty',
  };
}

/**
 * Computes deduplicated Quiz, Midterm, and Total Conducted Examination counts
 * across overall, Batch, Semester, Batch+Semester, and Teacher dimensions.
 * Reads Batch and Semester strictly from each Exam's own historical fields.
 */
export function computeConductedExamStatistics(params: {
  exams: Exam[];
  teachers?: TeacherProfile[];
  examIdsWithResults?: Set<string>;
  nowMs?: number;
}): ConductedExamStatistics {
  const { exams, teachers = [], examIdsWithResults, nowMs = Date.now() } = params;

  // Deduplicate exams strictly by exam.id so each examination is counted once
  const uniqueExamsMap = new Map<string, Exam>();
  for (const exam of exams) {
    if (exam && exam.id && !uniqueExamsMap.has(exam.id)) {
      uniqueExamsMap.set(exam.id, exam);
    }
  }

  const teachersByUid = new Map<string, TeacherProfile>();
  const teachersByEmail = new Map<string, TeacherProfile>();
  const nameCount = new Map<string, number>();
  for (const t of teachers) {
    if (t.uid) teachersByUid.set(t.uid, t);
    if (t.email) teachersByEmail.set(t.email.trim().toLowerCase(), t);
    if (t.name) {
      const nl = t.name.trim().toLowerCase();
      nameCount.set(nl, (nameCount.get(nl) || 0) + 1);
    }
  }
  const teachersByUniqueName = new Map<string, TeacherProfile>();
  for (const t of teachers) {
    if (t.name) {
      const nl = t.name.trim().toLowerCase();
      if (nameCount.get(nl) === 1) {
        teachersByUniqueName.set(nl, t);
      }
    }
  }

  const batchMap = new Map<string, BatchExamCountRow>();
  const semesterMap = new Map<string, SemesterExamCountRow>();
  const batchSemesterMap = new Map<string, BatchSemesterExamCountRow>();
  const teacherMap = new Map<string, TeacherExamCountRow>();

  // Pre-seed registered teachers so Admin can also see teachers with 0 conducted exams
  for (const t of teachers) {
    if (!t.uid) continue;
    teacherMap.set(t.uid, {
      teacherKey: t.uid,
      teacherId: t.uid,
      teacherName: t.name || t.email || 'Faculty Member',
      department: t.department || 'Faculty',
      quizzes: 0,
      midterms: 0,
      other: 0,
      total: 0,
    });
  }

  let totalQuizzes = 0;
  let totalMidterms = 0;
  let totalOtherExams = 0;

  for (const exam of uniqueExamsMap.values()) {
    if (!isExamConducted(exam, nowMs, examIdsWithResults)) {
      continue;
    }

    const category = classifyExamCategory(exam);
    if (category === 'quiz') totalQuizzes += 1;
    else if (category === 'midterm') totalMidterms += 1;
    else totalOtherExams += 1;

    // Historical Batch and Semester from the exam document itself
    const batchLabel = normalizeLabel(exam.batch, 'Unspecified Batch');
    const semesterLabel = normalizeLabel(exam.semester, 'Unspecified Semester');
    const batchKey = batchLabel.toLowerCase();
    const semesterKey = semesterLabel.toLowerCase();
    const batchSemKey = `${batchKey}::${semesterKey}`;

    if (!batchMap.has(batchKey)) {
      batchMap.set(batchKey, { batch: batchLabel, quizzes: 0, midterms: 0, other: 0, total: 0 });
    }
    incrementBucket(batchMap.get(batchKey)!, category);

    if (!semesterMap.has(semesterKey)) {
      semesterMap.set(semesterKey, {
        semester: semesterLabel,
        quizzes: 0,
        midterms: 0,
        other: 0,
        total: 0,
      });
    }
    incrementBucket(semesterMap.get(semesterKey)!, category);

    if (!batchSemesterMap.has(batchSemKey)) {
      batchSemesterMap.set(batchSemKey, {
        batch: batchLabel,
        semester: semesterLabel,
        quizzes: 0,
        midterms: 0,
        other: 0,
        total: 0,
      });
    }
    incrementBucket(batchSemesterMap.get(batchSemKey)!, category);

    const resolvedTeacher = resolveTeacherIdentity(
      exam,
      teachersByUid,
      teachersByEmail,
      teachersByUniqueName
    );
    if (!teacherMap.has(resolvedTeacher.teacherKey)) {
      teacherMap.set(resolvedTeacher.teacherKey, {
        ...resolvedTeacher,
        quizzes: 0,
        midterms: 0,
        other: 0,
        total: 0,
      });
    }
    incrementBucket(teacherMap.get(resolvedTeacher.teacherKey)!, category);
  }

  const sortAlphaNumeric = (a: string, b: string) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

  const byBatch = Array.from(batchMap.values()).sort((a, b) => sortAlphaNumeric(a.batch, b.batch));
  const bySemester = Array.from(semesterMap.values()).sort((a, b) =>
    sortAlphaNumeric(a.semester, b.semester)
  );
  const byBatchSemester = Array.from(batchSemesterMap.values()).sort((a, b) => {
    const batchCmp = sortAlphaNumeric(a.batch, b.batch);
    return batchCmp !== 0 ? batchCmp : sortAlphaNumeric(a.semester, b.semester);
  });
  const byTeacher = Array.from(teacherMap.values()).sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total;
    return sortAlphaNumeric(a.teacherName, b.teacherName);
  });

  return {
    totalQuizzes,
    totalMidterms,
    totalOtherExams,
    totalConducted: totalQuizzes + totalMidterms + totalOtherExams,
    byBatch,
    bySemester,
    byBatchSemester,
    byTeacher,
  };
}
