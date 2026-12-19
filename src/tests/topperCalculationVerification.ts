import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Exam } from '../types/exam.ts';
import type { Result } from '../types/result.ts';
import {
  buildCohortTopperKey,
  computeAllCohortToppers,
  findTopperWinnerUidsMissingFatherName,
  isEligibleTopperExam,
  isVerifiedFinalResult,
  serializeToppersSignature,
} from '../utils/topperCalculation.ts';

function makeExam(overrides: Partial<Exam> & Pick<Exam, 'id' | 'type'>): Exam {
  return {
    title: overrides.title || `Exam ${overrides.id}`,
    description: 'Verification exam',
    teacherId: 'teacher-1',
    batch: 'Batch 16th',
    semester: 'Semester 2',
    program: 'BS Nursing (Generic)',
    duration: 30,
    totalMarks: 50,
    startAt: '2026-12-01T09:00:00.000Z',
    endAt: '2026-12-01T09:30:00.000Z',
    status: 'completed',
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T09:35:00.000Z',
    ...overrides,
  };
}

function makeResult(
  overrides: Partial<Result> & Pick<Result, 'id' | 'examId' | 'studentId' | 'marks' | 'totalMarks'>
): Result {
  const total = overrides.totalMarks || 50;
  return {
    examTitle: 'Verification Exam',
    examType: 'quiz',
    studentName: `Student ${overrides.studentId}`,
    kmuRegistrationNo: `2025/KMU/RCNS/${overrides.studentId}`,
    batch: 'Batch 16th',
    semester: 'Semester 2',
    correctCount: overrides.marks,
    percentage: (overrides.marks / total) * 100,
    status: 'graded',
    submittedAt: '2026-12-01T09:20:00.000Z',
    ...overrides,
  };
}

function runVerification() {
  const nowMs = Date.parse('2026-12-10T12:00:00.000Z');

  // 1. Two different batches & two different semesters (strict isolation)
  // Plus multiple quizzes with DIFFERENT max marks (50 and 20 => Policy A denominator = 70)
  // Plus Midterm completely separate from quizzes
  const exams: Exam[] = [
    // Batch 16 Sem 2 Quizzes (total possible = 50 + 20 = 70)
    makeExam({
      id: 'b16-s2-q1',
      type: 'quiz',
      batch: 'Batch 16th',
      semester: 'Semester 2',
      totalMarks: 50,
      status: 'completed',
    }),
    makeExam({
      id: 'b16-s2-q2',
      type: 'quiz',
      batch: '16', // normalized variant should group into same cohort
      semester: '2nd',
      totalMarks: 20,
      status: 'completed',
    }),
    // Draft quiz must NOT count in Policy A denominator or results
    makeExam({
      id: 'b16-s2-q-draft',
      type: 'quiz',
      batch: 'Batch 16th',
      semester: 'Semester 2',
      totalMarks: 30,
      status: 'draft',
    }),
    // Cancelled exam flag must NOT count
    makeExam({
      id: 'b16-s2-q-cancelled',
      type: 'quiz',
      batch: 'Batch 16th',
      semester: 'Semester 2',
      totalMarks: 40,
      status: 'completed',
      ...( { cancelled: true } as Partial<Exam> ),
    }),
    // Batch 16 Sem 2 Midterm (separate from quiz!)
    makeExam({
      id: 'b16-s2-mid',
      type: 'midterm',
      batch: 'Batch 16th',
      semester: 'Semester 2',
      totalMarks: 100,
      status: 'completed',
    }),
    // Batch 16 Sem 4 (same batch, DIFFERENT semester)
    makeExam({
      id: 'b16-s4-q1',
      type: 'quiz',
      batch: 'Batch 16th',
      semester: 'Semester 4',
      totalMarks: 40,
      status: 'completed',
    }),
    // Batch 15 Sem 6 (DIFFERENT batch & semester)
    makeExam({
      id: 'b15-s6-mid',
      type: 'midterm',
      batch: 'Batch 15th',
      semester: 'Semester 6',
      totalMarks: 80,
      status: 'completed',
    }),
  ];

  assert.equal(isEligibleTopperExam(exams[2], nowMs), false, 'Draft exam must be excluded');
  assert.equal(isEligibleTopperExam(exams[3], nowMs), false, 'Cancelled exam must be excluded');

  // Results testing Policy A, deduplication, status filtering, and category isolation:
  // Student S1: Q1 = 42/50, missing Q2 (0/20 under Policy A) -> combined 42/70 = 60.0%
  // Student S2: Q1 = 35/50 (plus duplicate Q1 submission), Q2 = 18/20 -> combined 53/70 = 75.71% (Quiz Topper!)
  //   Note: If percentages were naively averaged/added without Policy A denominator, S1 had 84% on Q1 alone vs S2 70%+90%.
  //   Also if S3 missed Q1 (0/50) and scored 20/20 on Q2 (100% on attempted Q2, 28.57% under Policy A), S2 beats S3!
  // Student S4: Has a 'pending' (written grading incomplete) Q2=20/20 and Q1=40/50 -> Q2 excluded -> 40/70
  // Student S1 on Midterm: 92/100 (Midterm Topper, even though S1 is not Quiz Topper)
  const results: Result[] = [
    // S1 quizzes
    makeResult({
      id: 'r-s1-q1',
      examId: 'b16-s2-q1',
      studentId: '1',
      studentName: 'Ayesha Khan',
      fatherName: 'Tariq Khan',
      kmuRegistrationNo: '2025/KMU/RCNS/1',
      marks: 42,
      totalMarks: 50,
    }),
    // S2 quizzes + duplicate submission that must NOT double-count
    makeResult({
      id: 'r-s2-q1-a',
      examId: 'b16-s2-q1',
      studentId: '10',
      studentName: 'Bilal Ahmad',
      fatherName: 'Rashid Ahmad',
      kmuRegistrationNo: '2025/KMU/RCNS/10',
      marks: 35,
      totalMarks: 50,
    }),
    makeResult({
      id: 'r-s2-q1-dup',
      examId: 'b16-s2-q1',
      studentId: '10',
      studentName: 'Bilal Ahmad',
      fatherName: 'Rashid Ahmad',
      kmuRegistrationNo: '2025/KMU/RCNS/10',
      marks: 35,
      totalMarks: 50,
    }),
    makeResult({
      id: 'r-s2-q2',
      examId: 'b16-s2-q2',
      studentId: '10',
      studentName: 'Bilal Ahmad',
      fatherName: 'Rashid Ahmad',
      kmuRegistrationNo: '2025/KMU/RCNS/10',
      marks: 18,
      totalMarks: 20,
    }),
    // S3 missed Q1, aced Q2 -> must get 20/70 under Policy A
    makeResult({
      id: 'r-s3-q2',
      examId: 'b16-s2-q2',
      studentId: '2',
      studentName: 'Zainab Bibi',
      kmuRegistrationNo: '2025/KMU/RCNS/2',
      marks: 20,
      totalMarks: 20,
    }),
    // S4 has pending Q2 (must NOT count) and invalid marks>totalMarks
    makeResult({
      id: 'r-s4-q1',
      examId: 'b16-s2-q1',
      studentId: '4',
      studentName: 'Hamza Ali',
      kmuRegistrationNo: '2025/KMU/RCNS/4',
      marks: 40,
      totalMarks: 50,
    }),
    makeResult({
      id: 'r-s4-q2-pending',
      examId: 'b16-s2-q2',
      studentId: '4',
      studentName: 'Hamza Ali',
      kmuRegistrationNo: '2025/KMU/RCNS/4',
      marks: 20,
      totalMarks: 20,
      status: 'pending',
    }),
    makeResult({
      id: 'r-invalid-marks',
      examId: 'b16-s2-q1',
      studentId: '99',
      studentName: 'Invalid Entry',
      kmuRegistrationNo: '2025/KMU/RCNS/99',
      marks: 60,
      totalMarks: 50,
    }),
    // S1 Midterm (separate from quiz calculation!)
    makeResult({
      id: 'r-s1-mid',
      examId: 'b16-s2-mid',
      studentId: '1',
      studentName: 'Ayesha Khan',
      fatherName: 'Tariq Khan',
      kmuRegistrationNo: '2025/KMU/RCNS/1',
      examType: 'midterm',
      marks: 92,
      totalMarks: 100,
    }),
    makeResult({
      id: 'r-s2-mid',
      examId: 'b16-s2-mid',
      studentId: '10',
      studentName: 'Bilal Ahmad',
      fatherName: 'Rashid Ahmad',
      kmuRegistrationNo: '2025/KMU/RCNS/10',
      examType: 'midterm',
      marks: 80,
      totalMarks: 100,
    }),
    // Batch 16 Sem 4 Quiz (without fatherName -> fallback '—')
    makeResult({
      id: 'r-b16s4-q1',
      examId: 'b16-s4-q1',
      studentId: '401',
      studentName: 'Hina Gul',
      kmuRegistrationNo: '2024/KMU/RCNS/3',
      batch: 'Batch 16th',
      semester: 'Semester 4',
      marks: 38,
      totalMarks: 40,
      status: 'published',
    }),
    // Batch 15 Sem 6 Midterm (tie test between #2 and #11)
    makeResult({
      id: 'r-b15s6-m1',
      examId: 'b15-s6-mid',
      studentId: '501',
      studentName: 'Sana Ullah',
      fatherName: 'Fazal Ullah',
      kmuRegistrationNo: '2023/KMU/RCNS/11',
      batch: 'Batch 15th',
      semester: 'Semester 6',
      examType: 'midterm',
      marks: 74,
      totalMarks: 80,
      status: 'reviewed',
    }),
    makeResult({
      id: 'r-b15s6-m2',
      examId: 'b15-s6-mid',
      studentId: '502',
      studentName: 'Nadia Shah',
      fatherName: 'Akbar Shah',
      kmuRegistrationNo: '2023/KMU/RCNS/2',
      batch: 'Batch 15th',
      semester: 'Semester 6',
      examType: 'midterm',
      marks: 74,
      totalMarks: 80,
      status: 'graded',
    }),
  ];

  // Verify individual result status filters
  assert.equal(isVerifiedFinalResult(results[6]), false, 'Pending result must be excluded');
  assert.equal(isVerifiedFinalResult(results[7]), false, 'Out-of-bounds marks must be excluded');

  const doc1 = computeAllCohortToppers({ exams, results, nowMs });

  const b16s2Key = buildCohortTopperKey('Batch 16th', 'Semester 2');
  const b16s4Key = buildCohortTopperKey('Batch 16th', 'Semester 4');
  const b15s6Key = buildCohortTopperKey('Batch 15th', 'Semester 6');

  const b16s2 = doc1.cohorts[b16s2Key];
  assert.ok(b16s2, 'Batch 16 Sem 2 cohort record must exist');
  assert.equal(b16s2.quizTopper?.eligibleExamCount, 2, 'Only conducted eligible quizzes counted');
  assert.deepEqual(b16s2.quizTopper?.winners, [
    {
      studentName: 'Bilal Ahmad',
      fatherName: 'Rashid Ahmad',
      kmuRegistrationNo: '2025/KMU/RCNS/10',
      overallPercentage: 75.71,
    },
  ]);
  assert.equal(b16s2.midtermTopper?.eligibleExamCount, 1);
  assert.deepEqual(b16s2.midtermTopper?.winners, [
    {
      studentName: 'Ayesha Khan',
      fatherName: 'Tariq Khan',
      kmuRegistrationNo: '2025/KMU/RCNS/1',
      overallPercentage: 92,
    },
  ]);

  // Privacy check: winners contain ONLY approved display fields (no uid, marks, or answers)
  const winnerKeys = Object.keys(b16s2.quizTopper!.winners[0]).sort();
  assert.deepEqual(winnerKeys, [
    'fatherName',
    'kmuRegistrationNo',
    'overallPercentage',
    'studentName',
  ]);

  // Verify missing fatherName detection & profile hydration fallback
  assert.deepEqual(findTopperWinnerUidsMissingFatherName({ exams, results, nowMs }), ['401']);
  const docHydrated = computeAllCohortToppers({
    exams,
    results,
    nowMs,
    studentFatherNamesByUid: { '401': 'Yousaf Gul' },
  });
  assert.deepEqual(docHydrated.cohorts[b16s4Key].quizTopper?.winners, [
    {
      studentName: 'Hina Gul',
      fatherName: 'Yousaf Gul',
      kmuRegistrationNo: '2024/KMU/RCNS/3',
      overallPercentage: 95,
    },
  ]);

  // Batch 16 Sem 4 without hydration keeps fatherName empty (no placeholder '—')
  const b16s4 = doc1.cohorts[b16s4Key];
  assert.ok(b16s4);
  assert.deepEqual(b16s4.quizTopper?.winners, [
    {
      studentName: 'Hina Gul',
      fatherName: '',
      kmuRegistrationNo: '2024/KMU/RCNS/3',
      overallPercentage: 95,
    },
  ]);
  assert.equal(b16s4.midtermTopper, null);

  // Batch 15 Sem 6 Tie A Joint 1st Position sorted numerically by KMU Reg # (2 before 11)
  const b15s6 = doc1.cohorts[b15s6Key];
  assert.ok(b15s6);
  assert.equal(b15s6.quizTopper, null);
  assert.deepEqual(b15s6.midtermTopper?.winners, [
    {
      studentName: 'Nadia Shah',
      fatherName: 'Akbar Shah',
      kmuRegistrationNo: '2023/KMU/RCNS/2',
      overallPercentage: 92.5,
    },
    {
      studentName: 'Sana Ullah',
      fatherName: 'Fazal Ullah',
      kmuRegistrationNo: '2023/KMU/RCNS/11',
      overallPercentage: 92.5,
    },
  ]);

  // Verify signature stability & automatic update when a new verified result changes the topper
  const sigBefore = serializeToppersSignature(doc1.cohorts);
  const docSame = computeAllCohortToppers({ exams, results, nowMs: nowMs + 60_000 });
  assert.equal(
    serializeToppersSignature(docSame.cohorts),
    sigBefore,
    'Signature must stay identical when winners do not change (avoiding redundant Firestore writes)'
  );

  // Now Ayesha finishes Q2 with 15/20 -> total 42+15=57/70 > Bilal 53/70 (81.43%)
  const updatedResults = [
    ...results,
    makeResult({
      id: 'r-s1-q2-new',
      examId: 'b16-s2-q2',
      studentId: '1',
      studentName: 'Ayesha Khan',
      fatherName: 'Tariq Khan',
      kmuRegistrationNo: '2025/KMU/RCNS/1',
      marks: 15,
      totalMarks: 20,
      status: 'graded',
    }),
  ];
  const docAfter = computeAllCohortToppers({ exams, results: updatedResults, nowMs: nowMs + 120_000 });
  assert.deepEqual(docAfter.cohorts[b16s2Key].quizTopper?.winners, [
    {
      studentName: 'Ayesha Khan',
      fatherName: 'Tariq Khan',
      kmuRegistrationNo: '2025/KMU/RCNS/1',
      overallPercentage: 81.43,
    },
  ]);
  assert.notEqual(
    serializeToppersSignature(docAfter.cohorts),
    sigBefore,
    'Signature must change when new verified result changes the topper'
  );

  // Source & CSS checks for slim gradient strip, 3-field layout, flash/shine CSS, and reduced-motion accessibility
  const rootDir = process.cwd();
  const stripSrc = fs.readFileSync(
    path.join(rootDir, 'src/components/student/TopperAnnouncementStrip.tsx'),
    'utf8'
  );
  assert.equal(stripSrc.includes('<marquee'), false, 'Deprecated <marquee> tag must NOT be used');
  assert.equal(
    stripSrc.includes('rcns-topper-strip-track') || stripSrc.includes('rcns-topper-strip-clone'),
    false,
    'Scrolling marquee track must NOT be used'
  );
  assert.equal(
    stripSrc.toUpperCase().includes('ROYAL COLLEGE OF NURSING SWAT'),
    false,
    'College name must not be repeated inside topper strip'
  );
  assert.equal(
    stripSrc.includes('kmuRegistrationNo'),
    false,
    'KMU Registration Number must NOT be displayed in slim topper strip'
  );
  assert.ok(
    stripSrc.includes("role !== 'student' && !isStaff") &&
      stripSrc.includes("role === 'teacher' || role === 'admin'"),
    'Strip must support student, teacher, and admin roles cleanly'
  );
  assert.ok(
    stripSrc.includes('rcns-topper-cohort-pill'),
    'Staff portals must include compact cohort switcher pills'
  );
  assert.ok(
    stripSrc.includes('QUIZ TOPPER') &&
      stripSrc.includes('MIDTERM TOPPER') &&
      stripSrc.includes('1ST POSITION'),
    'Separate QUIZ TOPPER and MIDTERM TOPPER strips with 1ST POSITION indicator required'
  );

  assert.equal(stripSrc.includes("'—'"), false, 'Strip must not render hardcoded em-dash placeholders');
  const posName = stripSrc.indexOf('winner.studentName');
  const posFather = stripSrc.indexOf('Father Name:');
  const posPct = stripSrc.indexOf('rcns-topper-strip-pct-value', posFather);
  assert.ok(
    posName > 0 && posName < posFather && posFather < posPct,
    'Strip must display Student Name, Father Name, and Overall Percentage in order'
  );

  const layoutSrc = fs.readFileSync(path.join(rootDir, 'src/layouts/AppLayout.tsx'), 'utf8');
  assert.ok(
    layoutSrc.includes(
      "{(role === 'student' || role === 'teacher' || role === 'admin') && <TopperAnnouncementStrip />}"
    ),
    'TopperAnnouncementStrip must be mounted for student, teacher, and admin portals in AppLayout'
  );

  const cssSrc = fs.readFileSync(path.join(rootDir, 'src/index.css'), 'utf8');
  assert.equal(
    cssSrc.includes('rcns-topper-marquee'),
    false,
    'Scrolling marquee CSS keyframes must be completely removed'
  );
  assert.ok(
    cssSrc.includes('.rcns-topper-strips') &&
      cssSrc.includes('.rcns-topper-strip') &&
      cssSrc.includes('@keyframes rcns-topper-shine-sweep') &&
      cssSrc.includes('@keyframes rcns-topper-trophy-glow') &&
      cssSrc.includes('prefers-reduced-motion: reduce'),
    'Slim gradient strip classes, flash/shine keyframes, and reduced-motion support required'
  );

  const serviceSrc = fs.readFileSync(path.join(rootDir, 'src/services/topperService.ts'), 'utf8');
  assert.ok(
    serviceSrc.includes("doc(db, 'settings', TOPPERS_SETTING_DOC_ID)") &&
      serviceSrc.includes('syncSingleCohortTopper') &&
      serviceSrc.includes('getAllCohortToppers')
  );
  assert.equal(
    serviceSrc.includes('setInterval') || serviceSrc.includes('onSnapshot'),
    false,
    'No polling or real-time listeners allowed'
  );

  const rulesSrc = fs.readFileSync(path.join(rootDir, 'firestore.rules'), 'utf8');
  assert.ok(
    rulesSrc.includes("settingId == 'cohortToppers' && isTeacher()"),
    'Firestore rules must grant Teacher write access strictly for settings/cohortToppers'
  );

  const resultSvcSrc = fs.readFileSync(path.join(rootDir, 'src/services/resultService.ts'), 'utf8');
  assert.ok(
    resultSvcSrc.includes('topperService') && resultSvcSrc.includes('syncSingleCohortTopper'),
    'Result finalization must trigger automatic cohort topper sync'
  );

  const writtenSvcSrc = fs.readFileSync(
    path.join(rootDir, 'src/services/writtenGradingService.ts'),
    'utf8'
  );
  assert.ok(
    writtenSvcSrc.includes('topperService') && writtenSvcSrc.includes('syncSingleCohortTopper'),
    'Written grading finalization must trigger automatic cohort topper sync'
  );

  const adminDashSrc = fs.readFileSync(
    path.join(rootDir, 'src/pages/admin/AdminDashboardPage.tsx'),
    'utf8'
  );
  assert.ok(adminDashSrc.includes('topperService.syncCohortToppersFromAdmin'));

  const teacherDashSrc = fs.readFileSync(
    path.join(rootDir, 'src/pages/teacher/TeacherDashboardPage.tsx'),
    'utf8'
  );
  assert.ok(teacherDashSrc.includes('topperService.syncSingleCohortTopper'));

  const reportsSrc = fs.readFileSync(
    path.join(rootDir, 'src/components/reports/ExamResultsReportsView.tsx'),
    'utf8'
  );
  assert.ok(
    reportsSrc.includes("userRole === 'admin' || userRole === 'teacher'") &&
      reportsSrc.includes('syncSingleExamCategoryFromAdminReport')
  );

  console.log('Topper calculation, privacy, isolation, and UI source checks verified successfully.');
}

runVerification();
