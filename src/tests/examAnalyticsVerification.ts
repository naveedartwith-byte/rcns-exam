/**
 * ROYAL COLLEGE OF NURSING SWAT
 * Verification Test Suite: Admin & Teacher Conducted Exam Count Analytics
 */
import assert from 'node:assert';
import {
  classifyExamCategory,
  isExamConducted,
  computeConductedExamStatistics,
} from '../utils/examAnalytics.ts';
import type { Exam } from '../types/exam.ts';
import type { TeacherProfile } from '../types/teacher.ts';

console.log('========================================================================');
console.log('RCNS — Admin & Teacher Conducted Exam Count Verification Suite');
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

const NOW_MS = Date.parse('2026-12-07T12:00:00+05:00');

const teachers: TeacherProfile[] = [
  {
    uid: 't-tariq',
    role: 'teacher',
    name: 'Dr. Tariq',
    email: 'dr.tariq@royalcollege.edu.pk',
    department: 'Nursing Sciences',
    totalExams: 0,
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    uid: 't-maryam',
    role: 'teacher',
    name: 'Maryam Saeed',
    email: 'maryam.saeed@royalcollege.edu.pk',
    department: 'Community Health',
    totalExams: 0,
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    uid: 't-idle',
    role: 'teacher',
    name: 'Dr. Usman',
    email: 'dr.usman@royalcollege.edu.pk',
    department: 'Anatomy',
    totalExams: 0,
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
];

function makeExam(overrides: Partial<Exam>): Exam {
  return {
    id: 'exam-default',
    title: 'Sample Assessment',
    description: 'Assessment description',
    subject: 'Nursing',
    type: 'quiz',
    teacherId: 't-tariq',
    teacherName: 'Dr. Tariq',
    batch: 'Batch 14th',
    semester: 'Semester 6',
    program: 'BS Nursing (Generic)',
    duration: 30,
    totalMarks: 20,
    startAt: '2026-11-01T09:00:00+05:00',
    endAt: '2026-11-01T10:00:00+05:00',
    status: 'completed',
    createdAt: '2026-10-30T09:00:00+05:00',
    updatedAt: '2026-11-01T10:00:00+05:00',
    ...overrides,
  };
}

const sampleExams: Exam[] = [
  // 1. Conducted quiz (explicit completed) by Dr. Tariq - Batch 14th, Semester 5 (historical!)
  makeExam({
    id: 'ex-q1',
    type: 'quiz',
    title: 'Anatomy Quiz 1',
    teacherId: 't-tariq',
    batch: 'Batch 14th',
    semester: 'Semester 5',
    status: 'completed',
  }),
  // 2. Conducted quiz (stored as 'scheduled' in DB, but endAt is in the past!) by Dr. Tariq - Batch 14th, Semester 6
  makeExam({
    id: 'ex-q2',
    type: 'quiz',
    title: 'Pharmacology Quiz 2',
    teacherId: 'teacher-1', // seeded alias for Dr. Tariq
    batch: 'Batch 14th',
    semester: 'Semester 6',
    status: 'scheduled',
    startAt: '2026-11-20T09:00:00+05:00',
    endAt: '2026-11-20T10:00:00+05:00',
  }),
  // 3. Conducted midterm by Dr. Tariq - Batch 14th, Semester 6
  makeExam({
    id: 'ex-m1',
    type: 'midterm',
    title: 'Adult Health Nursing Mid-Term',
    teacherId: 't-tariq',
    batch: 'Batch 14th',
    semester: 'Semester 6',
    status: 'completed',
  }),
  // 4. Historical archived midterm (had results / past endAt) by Maryam Saeed - Batch 15th, Semester 4
  makeExam({
    id: 'ex-m2',
    type: 'midterm',
    title: 'Community Health Mid-Term',
    teacherId: 't-maryam',
    teacherName: 'Maryam Saeed',
    batch: 'Batch 15th',
    semester: 'Semester 4',
    status: 'archived',
    startAt: '2026-10-15T09:00:00+05:00',
    endAt: '2026-10-15T11:00:00+05:00',
  }),
  // 5. Legacy 'exam' whose title indicates Mid-Term, conducted by Maryam Saeed - Batch 15th, Semester 4
  makeExam({
    id: 'ex-m3',
    type: 'exam',
    title: 'Midterm Clinical Paper',
    teacherId: 't-maryam',
    teacherName: 'Maryam Saeed',
    batch: 'Batch 15th',
    semester: 'Semester 4',
    status: 'completed',
  }),
  // 6. DRAFT quiz (MUST BE EXCLUDED)
  makeExam({
    id: 'ex-draft',
    type: 'quiz',
    title: 'Unpublished Draft Quiz',
    teacherId: 't-tariq',
    status: 'draft',
  }),
  // 7. UPCOMING scheduled midterm (startAt in future, MUST BE EXCLUDED)
  makeExam({
    id: 'ex-upcoming',
    type: 'midterm',
    title: 'Upcoming Mid-Term',
    teacherId: 't-maryam',
    status: 'scheduled',
    startAt: '2026-12-20T09:00:00+05:00',
    endAt: '2026-12-20T11:00:00+05:00',
  }),
  // 8. Archived draft with future schedule and 0 results (MUST BE EXCLUDED)
  makeExam({
    id: 'ex-arch-draft',
    type: 'quiz',
    title: 'Cancelled Draft Quiz',
    teacherId: 't-idle',
    status: 'archived',
    startAt: '2026-12-25T09:00:00+05:00',
    endAt: '2026-12-25T10:00:00+05:00',
  }),
  // 9. Duplicate of ex-q1 (MUST BE DEDUPLICATED)
  makeExam({
    id: 'ex-q1',
    type: 'quiz',
    title: 'Anatomy Quiz 1',
    teacherId: 't-tariq',
    batch: 'Batch 14th',
    semester: 'Semester 5',
    status: 'completed',
  }),
];

const examIdsWithResults = new Set(['ex-m2', 'ex-m1', 'ex-q2']);

it('classifies exam types accurately (quiz, midterm, legacy exam fallback)', () => {
  assert.strictEqual(classifyExamCategory(sampleExams[0]), 'quiz');
  assert.strictEqual(classifyExamCategory(sampleExams[2]), 'midterm');
  assert.strictEqual(classifyExamCategory(sampleExams[4]), 'midterm');
  assert.strictEqual(
    classifyExamCategory(makeExam({ type: 'exam', title: 'Final Annual Paper' })),
    'other'
  );
});

it('excludes drafts, upcoming scheduled exams, and unconducted archived exams', () => {
  assert.strictEqual(isExamConducted(sampleExams[0], NOW_MS, examIdsWithResults), true);
  assert.strictEqual(isExamConducted(sampleExams[1], NOW_MS, examIdsWithResults), true);
  assert.strictEqual(isExamConducted(sampleExams[3], NOW_MS, examIdsWithResults), true);
  assert.strictEqual(isExamConducted(sampleExams[5], NOW_MS, examIdsWithResults), false); // draft
  assert.strictEqual(isExamConducted(sampleExams[6], NOW_MS, examIdsWithResults), false); // upcoming
  assert.strictEqual(isExamConducted(sampleExams[7], NOW_MS, examIdsWithResults), false); // archived draft
});

it('computes accurate Admin overall counts and deduplicates exam records', () => {
  const stats = computeConductedExamStatistics({
    exams: sampleExams,
    teachers,
    examIdsWithResults,
    nowMs: NOW_MS,
  });

  // Conducted: ex-q1 (quiz), ex-q2 (quiz), ex-m1 (midterm), ex-m2 (midterm), ex-m3 (midterm) => 2 quizzes, 3 midterms, 5 total
  assert.strictEqual(stats.totalQuizzes, 2);
  assert.strictEqual(stats.totalMidterms, 3);
  assert.strictEqual(stats.totalOtherExams, 0);
  assert.strictEqual(stats.totalConducted, 5);
});

it('computes accurate Admin teacher-wise counts (including seeded teacher-1 & zero-count teachers)', () => {
  const stats = computeConductedExamStatistics({
    exams: sampleExams,
    teachers,
    examIdsWithResults,
    nowMs: NOW_MS,
  });

  const tariqRow = stats.byTeacher.find((r) => r.teacherId === 't-tariq');
  const maryamRow = stats.byTeacher.find((r) => r.teacherId === 't-maryam');
  const usmanRow = stats.byTeacher.find((r) => r.teacherId === 't-idle');

  assert.ok(tariqRow, 'Dr. Tariq row present');
  assert.strictEqual(tariqRow!.quizzes, 2);
  assert.strictEqual(tariqRow!.midterms, 1);
  assert.strictEqual(tariqRow!.total, 3);

  assert.ok(maryamRow, 'Maryam Saeed row present');
  assert.strictEqual(maryamRow!.quizzes, 0);
  assert.strictEqual(maryamRow!.midterms, 2);
  assert.strictEqual(maryamRow!.total, 2);

  assert.ok(usmanRow, 'Dr. Usman row present');
  assert.strictEqual(usmanRow!.total, 0);

  const sumTotal = stats.byTeacher.reduce((acc, r) => acc + r.total, 0);
  assert.strictEqual(sumTotal, stats.totalConducted);
});

it('preserves historical Batch and Semester breakdown from each examination', () => {
  const stats = computeConductedExamStatistics({
    exams: sampleExams,
    teachers,
    examIdsWithResults,
    nowMs: NOW_MS,
  });

  const b14 = stats.byBatch.find((b) => b.batch === 'Batch 14th');
  const b15 = stats.byBatch.find((b) => b.batch === 'Batch 15th');
  assert.strictEqual(b14?.quizzes, 2);
  assert.strictEqual(b14?.midterms, 1);
  assert.strictEqual(b14?.total, 3);
  assert.strictEqual(b15?.quizzes, 0);
  assert.strictEqual(b15?.midterms, 2);
  assert.strictEqual(b15?.total, 2);

  // Batch 14th Semester 5 historical exam remains in Semester 5 even though Batch 14th later had Semester 6 exams
  const b14s5 = stats.byBatchSemester.find(
    (r) => r.batch === 'Batch 14th' && r.semester === 'Semester 5'
  );
  const b14s6 = stats.byBatchSemester.find(
    (r) => r.batch === 'Batch 14th' && r.semester === 'Semester 6'
  );
  assert.strictEqual(b14s5?.quizzes, 1);
  assert.strictEqual(b14s5?.midterms, 0);
  assert.strictEqual(b14s6?.quizzes, 1);
  assert.strictEqual(b14s6?.midterms, 1);
});

it('scopes Teacher statistics strictly to the logged-in teacher exams', () => {
  const maryamExams = sampleExams.filter((e) => e.teacherId === 't-maryam');
  const maryamStats = computeConductedExamStatistics({
    exams: maryamExams,
    examIdsWithResults,
    nowMs: NOW_MS,
  });

  assert.strictEqual(maryamStats.totalQuizzes, 0);
  assert.strictEqual(maryamStats.totalMidterms, 2);
  assert.strictEqual(maryamStats.totalConducted, 2);
  assert.strictEqual(maryamStats.byBatchSemester.length, 1);
  assert.strictEqual(maryamStats.byBatchSemester[0].batch, 'Batch 15th');
  assert.strictEqual(maryamStats.byBatchSemester[0].semester, 'Semester 4');
});

it('counts active exam with submitted results and resolves teacher by email or unique name', () => {
  const activeWithResult = makeExam({
    id: 'ex-active-with-res',
    type: 'quiz',
    title: 'Today Live Quiz',
    teacherId: 'legacy-uid-mismatch',
    teacherName: 'Dr. Usman',
    status: 'active',
    startAt: '2026-12-07T09:00:00+05:00',
    endAt: '2026-12-07T23:59:00+05:00',
  });
  const activeWithoutResult = makeExam({
    id: 'ex-active-no-res',
    type: 'quiz',
    title: 'Active No Submissions Yet',
    teacherId: 't-idle',
    status: 'active',
    startAt: '2026-12-07T09:00:00+05:00',
    endAt: '2026-12-07T23:59:00+05:00',
  });

  const stats = computeConductedExamStatistics({
    exams: [activeWithResult, activeWithoutResult],
    teachers,
    examIdsWithResults: new Set(['ex-active-with-res']),
    nowMs: NOW_MS,
  });

  assert.strictEqual(stats.totalQuizzes, 1);
  assert.strictEqual(stats.totalConducted, 1);
  const usmanRow = stats.byTeacher.find((r) => r.teacherId === 't-idle');
  assert.strictEqual(usmanRow?.quizzes, 1);
  assert.strictEqual(usmanRow?.total, 1);
});

console.log('\n========================================================================');
console.log(`VERIFICATION COMPLETE: ${passedTests} passed, ${totalTests - passedTests} failed`);
console.log('========================================================================');
