import type { Exam } from '../types/exam';
import type { StudentProfile } from '../types/student';
import type { UserRole } from '../types/user';
import { isAdminRole } from './permissions.ts';
import { sortStudentsByKmuRegistration } from './kmuRegistration.ts';
import { normalizeCohortToken } from './resultReconciliation.ts';
import { parseDateToMillis } from './dateTime.ts';

export interface AttendanceSheetRow {
  uid: string;
  kmuRegistrationNo: string;
  studentName: string;
  fatherName: string;
}

/**
 * Authorizes access strictly for Admin users.
 * Teachers and Students are explicitly denied.
 */
export function canAccessAdminAttendanceSheet(role: UserRole | null | undefined): boolean {
  return isAdminRole(role);
}

/**
 * Filters examinations so ONLY those associated with the selected Batch and Semester appear.
 * Excludes archived exams; includes all completion statuses (completed, active, scheduled, draft)
 * regardless of whether attempts or results exist, and matches either exam cohort metadata
 * or actual cohort assignments.
 */
export function filterExamsForAttendanceCohort(
  exams: Exam[],
  batch: string,
  semester: string,
  assignedExamIdsForCohort?: Set<string>
): Exam[] {
  if (!Array.isArray(exams) || !batch.trim() || !semester.trim()) {
    return [];
  }

  const targetBatch = normalizeCohortToken(batch);
  const targetSemester = normalizeCohortToken(semester);

  return exams
    .filter((exam) => {
      if (!exam || exam.status === 'archived' || (exam as any).deleted === true) return false;
      const examBatch = normalizeCohortToken(exam.batch);
      const examSemester = normalizeCohortToken(exam.semester);
      const matchesExamCohort =
        Boolean(examBatch && examSemester) &&
        examBatch === targetBatch &&
        examSemester === targetSemester;
      const matchesAssignmentRecord = Boolean(
        exam.id && assignedExamIdsForCohort && assignedExamIdsForCohort.has(exam.id)
      );
      return matchesExamCohort || matchesAssignmentRecord;
    })
    .sort((a, b) => {
      const timeA = parseDateToMillis(a.startAt || a.createdAt || a.updatedAt) || 0;
      const timeB = parseDateToMillis(b.startAt || b.createdAt || b.updatedAt) || 0;
      return timeB - timeA;
    });
}

/**
 * Builds the deduplicated, numerically KMU-sorted attendance sheet roster
 * containing ALL registered students in the selected Batch and Semester
 * (including students who have not attempted the examination).
 * Returns ONLY KMU Registration Number, Student Name, Father Name (plus UID key).
 */
export function buildAttendanceSheetRoster(
  students: StudentProfile[],
  batch: string,
  semester: string
): AttendanceSheetRow[] {
  if (!Array.isArray(students) || !batch.trim() || !semester.trim()) {
    return [];
  }

  const targetBatch = normalizeCohortToken(batch);
  const targetSemester = normalizeCohortToken(semester);

  // Deduplicate strictly by UID while matching Batch and Semester
  const uniqueMap = new Map<string, StudentProfile>();
  for (const student of students) {
    if (!student) continue;
    const sBatch = normalizeCohortToken(student.batch);
    const sSemester = normalizeCohortToken(student.semester);
    if (sBatch !== targetBatch || sSemester !== targetSemester) continue;

    const dedupeKey =
      (student.uid && student.uid.trim()) ||
      (student.kmuRegistrationNo && student.kmuRegistrationNo.trim().toUpperCase()) ||
      '';
    if (!dedupeKey || uniqueMap.has(dedupeKey)) continue;

    uniqueMap.set(dedupeKey, student);
  }

  const sortedStudents = sortStudentsByKmuRegistration(Array.from(uniqueMap.values()));

  return sortedStudents.map((s) => ({
    uid: s.uid,
    kmuRegistrationNo: (s.kmuRegistrationNo || '').trim() || 'N/A',
    studentName: (s.name || '').trim() || 'Student Candidate',
    fatherName: (s.fatherName || '').trim() || '—',
  }));
}
