/**
 * ROYAL COLLEGE OF NURSING SWAT
 * Verification Test Suite: Admin-Only Printable Student Attendance Sheet
 *
 * Verifies:
 * 1. Only Admin users are authorized (Teachers, Students, unauthenticated denied).
 * 2. Cohort exam filtering shows ONLY examinations matching selected Batch and Semester.
 * 3. Attendance sheet includes ALL registered students of selected Batch & Semester
 *    (even those who did not attempt), deduplicated, and sorted numerically by KMU Reg #.
 * 4. Roster rows expose only KMU Registration Number, Student Name, and Father Name
 *    (no marks, grades, answers, or digital signatures).
 * 5. A4 Portrait/Landscape print CSS rules & strict 4-column table headers are intact.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import {
  canAccessAdminAttendanceSheet,
  filterExamsForAttendanceCohort,
  buildAttendanceSheetRoster,
} from '../utils/attendanceSheet.ts';
import type { Exam } from '../types/exam.ts';
import type { StudentProfile } from '../types/student.ts';

console.log('========================================================================');
console.log('ROYAL COLLEGE OF NURSING SWAT - Admin Attendance Sheet Verification');
console.log('========================================================================\n');

let totalTests = 0;
let passedTests = 0;

function it(desc: string, fn: () => void) {
  totalTests++;
  try {
    fn();
    passedTests++;
    console.log(`✅ [PASS] ${desc}`);
  } catch (err: any) {
    console.error(`❌ [FAIL] ${desc}`);
    console.error('   ', err.message || err);
    process.exitCode = 1;
  }
}

it('1. Authorization strictly allows only Admin (rejects Teacher, Student, null)', () => {
  assert.strictEqual(canAccessAdminAttendanceSheet('admin'), true);
  assert.strictEqual(canAccessAdminAttendanceSheet('teacher'), false);
  assert.strictEqual(canAccessAdminAttendanceSheet('student'), false);
  assert.strictEqual(canAccessAdminAttendanceSheet(null), false);
  assert.strictEqual(canAccessAdminAttendanceSheet(undefined), false);
});

it('2. Exam selector shows ONLY exams assigned to selected Batch and Semester (excludes archived/unrelated)', () => {
  const base = {
    type: 'midterm' as const,
    program: 'BS Nursing (Generic)',
    duration: 60,
    totalMarks: 50,
    passingMarks: 25,
    teacherId: 't1',
    description: '',
    createdAt: '2026-12-01T08:00:00Z',
    updatedAt: '2026-12-01T08:00:00Z',
    startAt: '2026-12-10T09:00:00+05:00',
    endAt: '2026-12-10T10:00:00+05:00',
  };

  const exams: Exam[] = [
    { ...base, id: 'ex-match-1', title: 'Anatomy Midterm', batch: 'Batch 14th', semester: 'Semester 6', status: 'active' },
    { ...base, id: 'ex-match-2', title: 'Pharmacology Quiz', batch: '14th Batch', semester: '6th', status: 'scheduled' },
    { ...base, id: 'ex-match-3', title: 'Community Nursing Quiz', batch: 'Batch 14th', semester: 'Semester 6', status: 'completed' },
    { ...base, id: 'ex-match-4', title: 'Draft Assigned Quiz', batch: 'Batch 14th', semester: 'Semester 6', status: 'draft' },
    { ...base, id: 'ex-assign-only', title: 'Reassigned Quiz', batch: 'Batch 15th', semester: 'Semester 4', status: 'scheduled' },
    { ...base, id: 'ex-wrong-batch', title: 'Other Batch Paper', batch: 'Batch 16th', semester: 'Semester 6', status: 'active' },
    { ...base, id: 'ex-wrong-sem', title: 'Other Sem Paper', batch: 'Batch 14th', semester: 'Semester 2', status: 'active' },
    { ...base, id: 'ex-archived', title: 'Archived Paper', batch: 'Batch 14th', semester: 'Semester 6', status: 'archived' },
  ];

  const filtered = filterExamsForAttendanceCohort(
    exams,
    'Batch 14th',
    'Semester 6',
    new Set(['ex-assign-only', 'ex-archived'])
  );
  assert.deepStrictEqual(
    filtered.map((e) => e.id).sort(),
    ['ex-assign-only', 'ex-match-1', 'ex-match-2', 'ex-match-3', 'ex-match-4']
  );
});

it('3. Builds full cohort attendance roster sorted numerically by KMU Reg # without duplicates or marks', () => {
  const baseStudent = {
    role: 'student' as const,
    program: 'BS Nursing (Generic)',
    department: 'Nursing & Allied Health Sciences',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };

  const students: StudentProfile[] = [
    {
      ...baseStudent,
      uid: 'u10',
      name: 'Bilal Khan',
      fatherName: 'Saeed Khan',
      email: 'u10@student.rcns.internal',
      kmuRegistrationNo: '2025/KMU/RCNS/10',
      batch: 'Batch 15th',
      semester: 'Semester 6',
    },
    {
      ...baseStudent,
      uid: 'u2',
      name: 'Ahmed Ali',
      fatherName: 'Tariq Ali',
      email: 'u2@student.rcns.internal',
      kmuRegistrationNo: '2025/KMU/RCNS/2',
      batch: 'Batch 15th',
      semester: 'Semester 6',
    },
    {
      ...baseStudent,
      uid: 'u1',
      name: 'Zainab Bibi',
      fatherName: 'Muhammad Nawaz',
      email: 'u1@student.rcns.internal',
      kmuRegistrationNo: '2025/KMU/RCNS/1',
      batch: 'Batch 15th',
      semester: 'Semester 6',
    },
    // Duplicate UID should be deduplicated
    {
      ...baseStudent,
      uid: 'u1',
      name: 'Zainab Bibi',
      fatherName: 'Muhammad Nawaz',
      email: 'u1@student.rcns.internal',
      kmuRegistrationNo: '2025/KMU/RCNS/1',
      batch: 'Batch 15th',
      semester: 'Semester 6',
    },
    // Different batch should be excluded
    {
      ...baseStudent,
      uid: 'u99',
      name: 'Other Batch Student',
      fatherName: 'Other Father',
      email: 'u99@student.rcns.internal',
      kmuRegistrationNo: '2025/KMU/RCNS/3',
      batch: 'Batch 16th',
      semester: 'Semester 6',
    },
  ];

  const rows = buildAttendanceSheetRoster(students, 'Batch 15th', 'Semester 6');
  assert.strictEqual(rows.length, 3, 'Must include all 3 unique cohort students regardless of attempt');
  assert.deepStrictEqual(
    rows.map((r) => r.kmuRegistrationNo),
    ['2025/KMU/RCNS/1', '2025/KMU/RCNS/2', '2025/KMU/RCNS/10']
  );
  assert.strictEqual(rows[0].studentName, 'Zainab Bibi');
  assert.strictEqual(rows[0].fatherName, 'Muhammad Nawaz');
  assert.deepStrictEqual(Object.keys(rows[0]).sort(), ['fatherName', 'kmuRegistrationNo', 'studentName', 'uid']);
});

it('4. A4 Portrait/Landscape print CSS & Admin-only route/navigation configuration are present', () => {
  const css = fs.readFileSync('src/index.css', 'utf8');
  assert.ok(css.includes('@page landscape-mode'), 'Landscape @page rule must exist');
  assert.ok(css.includes('.a4-landscape-page'), 'Landscape class must exist');
  assert.ok(css.includes('display: table-header-group'), 'Repeated thead on print pages must exist');
  assert.ok(css.includes('break-inside: avoid'), 'Prevent splitting student rows across pages');
  assert.ok(css.includes('.attendance-sheet-table'), 'Attendance sheet print table styles must exist');

  const routes = fs.readFileSync('src/routes/AppRoutes.tsx', 'utf8');
  assert.ok(routes.includes('path="attendance"'), 'Admin attendance route must exist');
  assert.ok(routes.includes("allowedRoles={['admin']}"), 'Admin route must require admin role');

  const pageSrc = fs.readFileSync('src/pages/admin/AdminAttendanceSheetPage.tsx', 'utf8');
  assert.ok(pageSrc.includes('S.No.'));
  assert.ok(pageSrc.includes('KMU Registration Number'));
  assert.ok(pageSrc.includes('Student Name'));
  assert.ok(pageSrc.includes('Father Name'));
  assert.ok(pageSrc.includes('Student Signature'));
});

console.log(`\nSummary: ${passedTests}/${totalTests} checks passed.`);
if (passedTests !== totalTests) {
  process.exit(1);
}
