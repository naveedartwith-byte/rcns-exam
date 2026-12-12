/**
 * ROYAL COLLEGE OF NURSING SWAT
 * Verification Test Suite: KMU Registration Numeric Sorting & Student Portal Exam Sorting
 *
 * Verifies:
 * 1. Final numeric suffix extraction after '/' compares numbers (1, 2, 3, 9, 10, 11, 12).
 * 2. Distinct registration years and prefixes remain consistently grouped without mixing.
 * 3. Missing or invalid registration numbers are handled safely without exceptions.
 * 4. Upcoming exams sort chronologically by scheduled start date AND time (A, B, C).
 * 5. Identical scheduled start times use consistent secondary ordering; active/completed rules remain intact.
 */

import assert from 'node:assert';
import {
  extractKmuSortKey,
  compareKmuRegistrationNumbers,
  sortStudentsByKmuRegistration,
} from '../utils/kmuRegistration.ts';
import {
  compareUpcomingExamsByStartAt,
  compareStudentPortalExams,
} from '../utils/dateTime.ts';
import type { Exam } from '../types/exam.ts';

console.log('========================================================================');
console.log('ROYAL COLLEGE OF NURSING SWAT - Sorting Improvements Verification Suite');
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

it('1. Sorts KMU numbers ending in 1, 2, 3, 9, 10, 11, 12 numerically (not alphabetically)', () => {
  const unsorted = [
    { name: 'Twelve', kmuRegistrationNo: '2025/KMU/RCNS/12' },
    { name: 'Two', kmuRegistrationNo: '2025/KMU/RCNS/2' },
    { name: 'Ten', kmuRegistrationNo: '2025/KMU/RCNS/10' },
    { name: 'Nine', kmuRegistrationNo: '2025/KMU/RCNS/9' },
    { name: 'One', kmuRegistrationNo: '2025/KMU/RCNS/1' },
    { name: 'Eleven', kmuRegistrationNo: '2025/KMU/RCNS/11' },
    { name: 'Three', kmuRegistrationNo: '2025/KMU/RCNS/3' },
  ];

  const sorted = sortStudentsByKmuRegistration(unsorted);
  assert.deepStrictEqual(
    sorted.map((s) => s.kmuRegistrationNo),
    [
      '2025/KMU/RCNS/1',
      '2025/KMU/RCNS/2',
      '2025/KMU/RCNS/3',
      '2025/KMU/RCNS/9',
      '2025/KMU/RCNS/10',
      '2025/KMU/RCNS/11',
      '2025/KMU/RCNS/12',
    ]
  );
  // Original array must remain unmutated
  assert.strictEqual(unsorted[0].kmuRegistrationNo, '2025/KMU/RCNS/12');
});

it('2. Groups different registration years and prefixes consistently with numeric tail ordering', () => {
  const mixed = [
    { name: 'S5', kmuRegistrationNo: '2025/KMU/RCNS/10' },
    { name: 'S4', kmuRegistrationNo: '2024/KMU/RCNS/2' },
    { name: 'S6', kmuRegistrationNo: '2025/KMU/BSN/12' },
    { name: 'S2', kmuRegistrationNo: '2025/KMU/BSN/2' },
    { name: 'S1', kmuRegistrationNo: '2024/KMU/RCNS/11' },
    { name: 'S3', kmuRegistrationNo: '2025/KMU/RCNS/2' },
    { name: 'S7', kmuRegistrationNo: '2026/KMU/RCNS/003' },
  ];

  const sorted = sortStudentsByKmuRegistration(mixed);
  assert.deepStrictEqual(
    sorted.map((s) => s.kmuRegistrationNo),
    [
      '2024/KMU/RCNS/2',
      '2024/KMU/RCNS/11',
      '2025/KMU/BSN/2',
      '2025/KMU/BSN/12',
      '2025/KMU/RCNS/2',
      '2025/KMU/RCNS/10',
      '2026/KMU/RCNS/003',
    ]
  );
});

it('3. Handles missing, empty, or invalid registration numbers safely without throwing', () => {
  const input = [
    { name: 'Zaid', kmuRegistrationNo: '' },
    { name: 'Invalid', kmuRegistrationNo: 'INVALID-FORMAT' },
    { name: 'Missing', kmuRegistrationNo: undefined },
    { name: 'Ten', kmuRegistrationNo: '2025/KMU/RCNS/10' },
    { name: 'Nullish', kmuRegistrationNo: null },
    { name: 'Two', kmuRegistrationNo: '2025/KMU/RCNS/2' },
    { name: 'SlashBad', kmuRegistrationNo: '2025/KMU/RCNS/ABC' },
  ];

  const sorted = sortStudentsByKmuRegistration(input);
  assert.strictEqual(sorted[0].kmuRegistrationNo, '2025/KMU/RCNS/2');
  assert.strictEqual(sorted[1].kmuRegistrationNo, '2025/KMU/RCNS/10');
  assert.strictEqual(sorted.length, 7);

  const keyValid = extractKmuSortKey(' 2025/kmu/rcns/09 ');
  assert.strictEqual(keyValid.hasNumericSuffix, true);
  assert.strictEqual(keyValid.prefix, '2025/KMU/RCNS');
  assert.strictEqual(keyValid.sequenceNumber, 9);

  assert.strictEqual(compareKmuRegistrationNumbers('2025/KMU/RCNS/2', undefined) < 0, true);
});

it('4. Filtered/searched student lists maintain KMU numeric ordering', () => {
  const allStudents = sortStudentsByKmuRegistration([
    { name: 'A', kmuRegistrationNo: '2025/KMU/RCNS/11', batch: 'Batch 16th' },
    { name: 'B', kmuRegistrationNo: '2025/KMU/RCNS/3', batch: 'Batch 16th' },
    { name: 'C', kmuRegistrationNo: '2025/KMU/RCNS/10', batch: 'Batch 15th' },
    { name: 'D', kmuRegistrationNo: '2025/KMU/RCNS/1', batch: 'Batch 16th' },
  ]);

  const batch16 = sortStudentsByKmuRegistration(
    allStudents.filter((s) => s.batch === 'Batch 16th')
  );
  assert.deepStrictEqual(
    batch16.map((s) => s.kmuRegistrationNo),
    ['2025/KMU/RCNS/1', '2025/KMU/RCNS/3', '2025/KMU/RCNS/11']
  );
});

it('5. Sorts upcoming exams by scheduled start date AND time (Exam A, Exam B, Exam C)', () => {
  const baseExam = {
    type: 'quiz' as const,
    program: 'BS Nursing (Generic)',
    semester: 'Semester 2',
    duration: 60,
    totalMarks: 50,
    passingMarks: 25,
    teacherId: 't1',
    status: 'scheduled' as const,
    description: '',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    endAt: '2099-12-12T18:00:00+05:00',
  };

  // Deliberately give newest createdAt/assignedAt to Exam C so old descending sort would put C first
  const examA: Exam = {
    ...baseExam,
    id: 'exam-a',
    title: 'Exam A — 10 Dec 9 AM',
    startAt: '2099-12-10T09:00:00+05:00',
    createdAt: '2026-12-01T10:00:00Z',
  };
  const examB: Exam = {
    ...baseExam,
    id: 'exam-b',
    title: 'Exam B — 10 Dec 11 AM',
    startAt: { toMillis: () => Date.parse('2099-12-10T11:00:00+05:00') } as any,
    createdAt: '2026-12-02T10:00:00Z',
  };
  const examC: Exam = {
    ...baseExam,
    id: 'exam-c',
    title: 'Exam C — 11 Dec 9 AM',
    startAt: '2099-12-11T09:00',
    createdAt: '2026-12-09T10:00:00Z',
  };

  const sortedUpcoming = [examC, examB, examA].sort(compareUpcomingExamsByStartAt);
  assert.deepStrictEqual(
    sortedUpcoming.map((e) => e.id),
    ['exam-a', 'exam-b', 'exam-c']
  );

  // Also verify via compareStudentPortalExams when future date > "now"
  const sortedPortal = [examC, examA, examB].sort(compareStudentPortalExams);
  assert.deepStrictEqual(
    sortedPortal.map((e) => e.id),
    ['exam-a', 'exam-b', 'exam-c']
  );
});

it('6. Upcoming exams with identical startAt get deterministic secondary ordering & preserve active/completed priority', () => {
  const sharedStart = '2099-12-10T09:00:00+05:00';
  const sameTimeZ: Exam = {
    id: 'z-id',
    title: 'Zebra Pharmacology Quiz',
    type: 'quiz',
    program: 'BS Nursing',
    semester: 'Semester 2',
    duration: 30,
    totalMarks: 25,
    passingMarks: 12,
    teacherId: 't1',
    status: 'scheduled',
    description: '',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    startAt: sharedStart,
    endAt: '2099-12-10T12:00:00+05:00',
  };
  const sameTimeA: Exam = {
    ...sameTimeZ,
    id: 'a-id',
    title: 'Anatomy Quiz',
  };
  const activeNow: Exam = {
    ...sameTimeZ,
    id: 'active-1',
    title: 'Active Paper',
    status: 'active',
    startAt: '2020-01-01T08:00:00Z',
    endAt: '2099-12-31T23:59:59Z',
  };
  const completedOld: Exam = {
    ...sameTimeZ,
    id: 'done-1',
    title: 'Completed Paper',
    status: 'completed',
    startAt: '2020-01-01T08:00:00Z',
    endAt: '2020-01-01T10:00:00Z',
  };

  const sorted = [completedOld, sameTimeZ, activeNow, sameTimeA].sort(compareStudentPortalExams);
  assert.deepStrictEqual(
    sorted.map((e) => e.id),
    ['active-1', 'a-id', 'z-id', 'done-1']
  );
});

console.log(`\nSummary: ${passedTests}/${totalTests} checks passed.`);
if (passedTests !== totalTests) {
  process.exit(1);
}
