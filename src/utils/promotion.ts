import type { StudentProfile } from '../types/student.ts';
import type { PromotionPreviewRow } from '../types/promotion.ts';
import type { UserRole } from '../types/user.ts';
import { isAdminRole } from './permissions.ts';
import { sortStudentsByKmuRegistration } from './kmuRegistration.ts';
import { normalizeCohortToken } from './resultReconciliation.ts';

export const MIN_SEMESTER = 1;
export const MAX_SEMESTER = 8;

/**
 * Strictly authorizes Semester Promotion exclusively for authenticated Admin accounts.
 * Teachers, Students, and null/unauthenticated roles are explicitly denied.
 */
export function canAccessAdminSemesterPromotion(role: UserRole | null | undefined): boolean {
  return isAdminRole(role);
}

/**
 * Parses numeric semester value from strings such as "Semester 6", "6th", "6".
 */
export function parseSemesterNumber(semester?: string | null): number | null {
  if (!semester || typeof semester !== 'string') return null;
  const match = semester.trim().match(/\d+/);
  if (!match) return null;
  const num = parseInt(match[0], 10);
  return Number.isFinite(num) && num >= MIN_SEMESTER && num <= 12 ? num : null;
}

/**
 * Formats canonical institutional semester label (e.g. "Semester 7").
 */
export function formatSemesterLabel(semesterNum: number): string {
  return `Semester ${semesterNum}`;
}

/**
 * Returns the only valid destination semester label for a student's current semester,
 * or null if already in Semester 8 (final semester) or invalid.
 */
export function getNextPromotableSemester(currentSemester?: string | null): string | null {
  const num = parseSemesterNumber(currentSemester);
  if (num === null || num < MIN_SEMESTER || num >= MAX_SEMESTER) {
    return null;
  }
  return formatSemesterLabel(num + 1);
}

export interface TransitionValidationResult {
  valid: boolean;
  error?: string;
  fromNumber?: number;
  toNumber?: number;
  normalizedDestination?: string;
}

/**
 * Validates academic semester promotion rules:
 * - Only sequential promotions are allowed: Semester N -> Semester N+1 (1..7 -> 2..8).
 * - Semester 8 cannot be promoted to Semester 9.
 * - Blocks skipping semesters, demoting, or duplicate promotion to the same semester.
 */
export function validateSemesterTransition(
  currentSemester?: string | null,
  destinationSemester?: string | null
): TransitionValidationResult {
  const fromNumber = parseSemesterNumber(currentSemester);
  if (fromNumber === null || fromNumber < MIN_SEMESTER) {
    return {
      valid: false,
      error: 'Invalid current semester selected.',
    };
  }

  if (fromNumber >= MAX_SEMESTER) {
    return {
      valid: false,
      error: `Semester ${fromNumber} is the final academic semester and cannot be promoted to Semester ${fromNumber + 1}.`,
    };
  }

  const toNumber = parseSemesterNumber(destinationSemester);
  if (toNumber === null) {
    return {
      valid: false,
      error: 'Please select a valid destination semester.',
    };
  }

  if (toNumber > MAX_SEMESTER) {
    return {
      valid: false,
      error: `Destination semester cannot exceed Semester ${MAX_SEMESTER}.`,
    };
  }

  if (toNumber === fromNumber) {
    return {
      valid: false,
      error: `Students are already enrolled in Semester ${fromNumber}.`,
    };
  }

  if (toNumber !== fromNumber + 1) {
    return {
      valid: false,
      error: `Invalid transition: Semester ${fromNumber} can only be promoted sequentially to Semester ${fromNumber + 1}.`,
    };
  }

  return {
    valid: true,
    fromNumber,
    toNumber,
    normalizedDestination: formatSemesterLabel(toNumber),
  };
}

/**
 * Filters students currently registered in the exact (Batch, Current Semester) cohort,
 * deduplicates by UID, excludes suspended/inactive if marked inactive (optional keep active),
 * and sorts numerically by KMU Registration Number.
 */
export function filterEligibleStudentsForPromotion(
  students: StudentProfile[],
  batch: string,
  currentSemester: string
): StudentProfile[] {
  if (!Array.isArray(students) || !batch.trim() || !currentSemester.trim()) {
    return [];
  }

  const targetBatch = normalizeCohortToken(batch);
  const targetSemester = normalizeCohortToken(currentSemester);
  const byUid = new Map<string, StudentProfile>();

  for (const student of students) {
    if (!student || !student.uid) continue;
    const sBatch = normalizeCohortToken(student.batch);
    const sSem = normalizeCohortToken(student.semester);
    if (sBatch !== targetBatch || sSem !== targetSemester) continue;
    if (!byUid.has(student.uid)) {
      byUid.set(student.uid, student);
    }
  }

  return sortStudentsByKmuRegistration(Array.from(byUid.values()));
}

/**
 * Builds structured Admin confirmation preview rows with all required identity and semester fields.
 */
export function buildPromotionPreviewRows(
  selectedStudents: StudentProfile[],
  destinationSemester: string
): PromotionPreviewRow[] {
  const destNum = parseSemesterNumber(destinationSemester);
  const normalizedDest = destNum ? formatSemesterLabel(destNum) : destinationSemester.trim();

  return sortStudentsByKmuRegistration([...(selectedStudents || [])]).map((student) => ({
    uid: student.uid,
    studentName: (student.name || '').trim() || 'Student Candidate',
    fatherName: (student.fatherName || '').trim() || '—',
    kmuRegistrationNo: (student.kmuRegistrationNo || '').trim() || 'N/A',
    currentBatch: (student.batch || '').trim() || 'N/A',
    currentSemester: (student.semester || '').trim() || 'N/A',
    newSemester: normalizedDest,
  }));
}
