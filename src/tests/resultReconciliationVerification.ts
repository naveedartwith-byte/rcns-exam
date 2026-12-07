/**
 * ROYAL COLLEGE OF NURSING SWAT
 * Verification Test Suite: Admin/Teacher Result Reconciliation & Cohort Filtering
 *
 * Verifies:
 * 1. When 46 students submit an exam (71 MCQs, Batch 14, Semester 6) and only 18
 *    documents exist in `results` while all 46 exist as `submitted` in `assignments`,
 *    reconcileExamResultsWithAssignments returns all 46 students accurately.
 * 2. All 18 existing `results` documents are preserved verbatim without modification.
 * 3. Unsubmitted (`assigned` / `started`) assignments are NOT included as results.
 * 4. Duplicate student records in `results` or `assignments` are deduplicated.
 * 5. Batch 14 and Semester 6 cohort filter normalization matches variant strings.
 */

import assert from 'node:assert';
import {
  reconcileExamResultsWithAssignments,
  normalizeCohortToken,
} from '../utils/resultReconciliation.ts';
import type { MasterQuestion } from '../types/question.ts';
import type { Result } from '../types/result.ts';
import type { Assignment } from '../types/assignment.ts';
import type { Exam } from '../types/exam.ts';

console.log('========================================================================');
console.log('ROYAL COLLEGE OF NURSING SWAT - 46-Student Result Reconciliation Suite');
console.log('========================================================================\n');

let totalTests = 0;
let passedTests = 0;

function it(desc: string, fn: () => void) {
  totalTests++;
  try {
    fn();
    passedTests++;
    console.log(`  ✓ PASS: ${desc}`);
  } catch (err: any) {
    console.error(`  ✗ FAIL: ${desc}`);
    console.error(`    ${err?.message || err}`);
    process.exitCode = 1;
  }
}

const examId = 'exam-batch14-sem6-71mcqs';
const exam: Exam = {
  id: examId,
  title: 'Mid-Term Nursing Assessment',
  description: 'Batch 14 Semester 6 Mid-Term Examination',
  type: 'midterm',
  subject: 'Adult Health Nursing',
  program: 'BSN',
  batch: 'Batch 14th',
  semester: 'Semester 6',
  teacherId: 'teacher-1',
  teacherName: 'Dr. Tariq',
  duration: 60,
  totalMarks: 71,
  passingMarks: 35.5,
  questionCount: 71,
  startAt: '2026-11-30T09:00:00Z',
  endAt: '2026-11-30T11:00:00Z',
  status: 'completed',
  createdAt: '2026-11-29T10:00:00Z',
  updatedAt: '2026-11-30T11:00:00Z',
};

const masterQuestions: MasterQuestion[] = Array.from({ length: 71 }, (_, idx) => ({
  id: `q-${idx + 1}`,
  examId,
  order: idx + 1,
  question: `Clinical Question ${idx + 1}`,
  options: ['Option A', 'Option B', 'Option C', 'Option D'],
  correctAnswer: 'A',
  marks: 1,
}));

// Build 46 submitted assignments (all 71 MCQs answered, 50 correct -> 50/71)
const fullAnswers: Record<string, any> = {};
for (let i = 0; i < 71; i++) {
  fullAnswers[i] = i < 50 ? 'A' : 'B';
}

const all46Assignments: Assignment[] = Array.from({ length: 46 }, (_, i) => {
  const num = i + 1;
  const studentId = `stu-${String(num).padStart(2, '0')}`;
  return {
    id: `${examId}_${studentId}`,
    examId,
    studentId,
    studentName: `Student ${num}`,
    kmuRegistrationNo: `2023-KMU-RCNS-${String(num).padStart(3, '0')}`,
    fatherName: `Father ${num}`,
    assignedBy: 'teacher-1',
    batch: i % 2 === 0 ? 'Batch 14th' : 'Batch 14',
    semester: i % 2 === 0 ? 'Semester 6' : '6th',
    program: 'BSN',
    status: 'submitted',
    answers: { ...fullAnswers },
    answersCount: 71,
    totalMarks: 71,
    assignedAt: '2026-11-30T08:00:00Z',
    submittedAt: `2026-11-30T09:${String(10 + (i % 45)).padStart(2, '0')}:00Z`,
  } as Assignment;
});

// Only 18 students have finalized docs in `results`
const existing18Results: Result[] = all46Assignments.slice(0, 18).map((a, idx) => ({
  id: `${a.studentId}_${examId}`,
  examId,
  studentId: a.studentId,
  studentName: a.studentName || `Student ${idx + 1}`,
  kmuRegistrationNo: a.kmuRegistrationNo || '',
  fatherName: (a as any).fatherName || '',
  examTitle: exam.title,
  examType: exam.type,
  subject: exam.subject,
  program: 'BSN',
  semester: 'Semester 6',
  batch: 'Batch 14th',
  marks: 60 + (idx % 5), // intentionally distinct marks to verify preservation
  totalMarks: 71,
  percentage: Number((((60 + (idx % 5)) / 71) * 100).toFixed(1)),
  passed: true,
  grade: 'A',
  status: 'graded',
  totalMCQs: 71,
  correctMCQs: 60 + (idx % 5),
  incorrectMCQs: 71 - (60 + (idx % 5)),
  unansweredMCQs: 0,
  answersCount: 71,
  correctCount: 60 + (idx % 5),
  answers: a.answers,
  submittedAt: a.submittedAt || '2026-11-30T09:10:00Z',
}));

it('reconciles 18 existing results + 28 submitted-only assignments into all 46 results', () => {
  const reconciled = reconcileExamResultsWithAssignments({
    results: existing18Results,
    assignments: all46Assignments,
    masterQuestions,
    exam,
  });

  assert.strictEqual(reconciled.length, 46);
  const uniqueIds = new Set(reconciled.map((r) => r.studentId));
  assert.strictEqual(uniqueIds.size, 46);
});

it('preserves all 18 existing result documents verbatim without altering marks or timestamps', () => {
  const reconciled = reconcileExamResultsWithAssignments({
    results: existing18Results,
    assignments: all46Assignments,
    masterQuestions,
    exam,
  });

  for (const orig of existing18Results) {
    const found = reconciled.find((r) => r.studentId === orig.studentId);
    assert.ok(found, `Missing existing student ${orig.studentId}`);
    assert.strictEqual(found!.marks, orig.marks);
    assert.strictEqual(found!.percentage, orig.percentage);
    assert.strictEqual(found!.grade, orig.grade);
    assert.strictEqual(found!.submittedAt, orig.submittedAt);
  }
});

it('accurately grades the 28 missing submitted assignments against 71 MCQs', () => {
  const reconciled = reconcileExamResultsWithAssignments({
    results: existing18Results,
    assignments: all46Assignments,
    masterQuestions,
    exam,
  });

  const recovered28 = reconciled.filter(
    (r) => !existing18Results.some((e) => e.studentId === r.studentId)
  );
  assert.strictEqual(recovered28.length, 28);
  for (const r of recovered28) {
    assert.strictEqual(r.totalMCQs, 71);
    assert.strictEqual(r.correctMCQs, 50);
    assert.strictEqual(r.incorrectMCQs, 21);
    assert.strictEqual(r.unansweredMCQs, 0);
    assert.strictEqual(r.marks, 50);
    assert.strictEqual(r.totalMarks, 71);
    assert.strictEqual(r.passed, true);
    assert.strictEqual(r.status, 'graded');
  }
});

it('excludes unsubmitted (assigned / started) assignments and prevents duplicates', () => {
  const extraAssignments: Assignment[] = [
    ...all46Assignments,
    // Duplicate submitted assignment for stu-01
    { ...all46Assignments[0], id: 'dup-1' },
    // Unsubmitted assignments
    {
      id: `${examId}_stu-47`,
      examId,
      studentId: 'stu-47',
      studentName: 'Absent Student 47',
      assignedBy: 'teacher-1',
      status: 'assigned',
      assignedAt: '2026-11-30T08:00:00Z',
    },
    {
      id: `${examId}_stu-48`,
      examId,
      studentId: 'stu-48',
      studentName: 'InProgress Student 48',
      assignedBy: 'teacher-1',
      status: 'started',
      assignedAt: '2026-11-30T08:00:00Z',
    },
  ];

  const reconciled = reconcileExamResultsWithAssignments({
    results: [...existing18Results, { ...existing18Results[0], id: 'dup-res-1' }],
    assignments: extraAssignments,
    masterQuestions,
    exam,
  });

  assert.strictEqual(reconciled.length, 46);
});

it('normalizes Batch 14 and Semester 6 filter variants consistently', () => {
  assert.strictEqual(normalizeCohortToken('Batch 14th'), '14');
  assert.strictEqual(normalizeCohortToken('Batch 14'), '14');
  assert.strictEqual(normalizeCohortToken('14'), '14');
  assert.strictEqual(normalizeCohortToken('Semester 6'), '6');
  assert.strictEqual(normalizeCohortToken('6th'), '6');
  assert.strictEqual(normalizeCohortToken('6th Semester'), '6');

  const reconciled = reconcileExamResultsWithAssignments({
    results: existing18Results,
    assignments: all46Assignments,
    masterQuestions,
    exam,
  });

  const filteredBatch14Sem6 = reconciled.filter(
    (r) =>
      normalizeCohortToken(r.batch) === normalizeCohortToken('Batch 14th') &&
      normalizeCohortToken(r.semester) === normalizeCohortToken('Semester 6')
  );
  assert.strictEqual(filteredBatch14Sem6.length, 46);
});

console.log('\n========================================================================');
console.log(`VERIFICATION COMPLETE: ${passedTests} passed, ${totalTests - passedTests} failed`);
console.log('========================================================================');
