import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Exam } from '../types/exam.ts';
import type { Result } from '../types/result.ts';
import type { StudentProfile } from '../types/student.ts';
import {
  buildConsolidatedReport,
  canAccessAdminConsolidatedResults,
  countGenuineSubmittedStudentsByExam,
  selectCandidateCohortExams,
  selectConsolidatedExams,
  type VerifiedAttendanceRecord,
} from '../utils/consolidatedResults.ts';

function makeExam(overrides: Partial<Exam> & Pick<Exam, 'id' | 'title' | 'type'>): Exam {
  return {
    description: 'Verification exam',
    teacherId: 't1',
    batch: 'Batch 14th',
    semester: 'Semester 6',
    program: 'BS Nursing (Generic)',
    duration: 60,
    totalMarks: 50,
    startAt: '2026-12-01T09:00:00Z',
    endAt: '2026-12-01T10:00:00Z',
    status: 'completed',
    createdAt: '2026-11-25T08:00:00Z',
    updatedAt: '2026-12-01T10:05:00Z',
    ...overrides,
  };
}

function makeResult(
  overrides: Partial<Result> & Pick<Result, 'id' | 'examId' | 'studentId' | 'marks' | 'totalMarks'>
): Result {
  return {
    studentName: `Student ${overrides.studentId}`,
    fatherName: `Father ${overrides.studentId}`,
    kmuRegistrationNo: `2023/KMU/RCNS/${overrides.studentId}`,
    batch: 'Batch 14th',
    semester: 'Semester 6',
    examTitle: 'Paper',
    examType: 'midterm',
    percentage: (overrides.marks / overrides.totalMarks) * 100,
    status: 'graded',
    submittedAt: '2026-12-01T09:50:00Z',
    ...overrides,
  };
}

function makeStudent(
  uid: string,
  name: string,
  fatherName: string,
  kmuRegistrationNo: string,
  batch = 'Batch 14th',
  semester = 'Semester 6'
): StudentProfile {
  return {
    uid,
    role: 'student',
    name,
    fatherName,
    email: `${uid}@student.rcns.internal`,
    kmuRegistrationNo,
    batch,
    semester,
    program: 'BS Nursing (Generic)',
    department: 'Nursing & Allied Health Sciences',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

function runVerification() {
  // 1. Strictly Admin-only authority check
  assert.equal(canAccessAdminConsolidatedResults('admin'), true);
  assert.equal(canAccessAdminConsolidatedResults('teacher'), false);
  assert.equal(canAccessAdminConsolidatedResults('student'), false);
  assert.equal(canAccessAdminConsolidatedResults(null), false);

  // 2. Dynamic Midterm & Quiz exam selection for Batch 14th, Semester 6 (excludes draft/archived/other cohorts)
  const exams: Exam[] = [
    makeExam({
      id: 'm-fon',
      title: 'FON',
      subject: 'Fundamentals of Nursing',
      type: 'midterm',
      totalMarks: 50,
      startAt: '2026-12-01T09:00:00Z',
    }),
    makeExam({
      id: 'm-ha',
      title: 'HA',
      subject: 'Health Assessment',
      type: 'midterm',
      totalMarks: 40,
      startAt: '2026-12-02T09:00:00Z',
    }),
    makeExam({
      id: 'm-psy',
      title: 'Psychology',
      subject: 'Behavioral Psychology',
      type: 'midterm',
      totalMarks: 60,
      startAt: '2026-12-03T09:00:00Z',
    }),
    makeExam({
      id: 'm-future-unattempted',
      title: 'Future Psychology Scheduled',
      subject: 'Future Scheduled Paper',
      type: 'midterm',
      status: 'scheduled',
      totalMarks: 50,
      startAt: '2027-01-15T09:00:00Z',
    }),
    makeExam({
      id: 'm-pending-only',
      title: 'Unfinalized Written Paper',
      type: 'midterm',
      status: 'completed',
      totalMarks: 50,
      startAt: '2026-12-03T11:00:00Z',
    }),
    makeExam({
      id: 'm-draft',
      title: 'Draft Midterm',
      type: 'midterm',
      totalMarks: 50,
      status: 'draft',
    }),
    makeExam({
      id: 'm-archived',
      title: 'Archived Midterm',
      type: 'midterm',
      totalMarks: 50,
      status: 'archived',
    }),
    makeExam({
      id: 'q-1',
      title: 'Epidemiology Quiz',
      type: 'quiz',
      totalMarks: 25,
      startAt: '2026-12-04T09:00:00Z',
    }),
    makeExam({
      id: 'q-2',
      title: 'Ethics Quiz',
      type: 'quiz',
      totalMarks: 75,
      startAt: '2026-12-05T09:00:00Z',
    }),
    makeExam({
      id: 'q-unattempted',
      title: 'Assigned Unattempted Quiz',
      type: 'quiz',
      status: 'scheduled',
      totalMarks: 30,
      startAt: '2026-12-06T09:00:00Z',
    }),
    makeExam({
      id: 'other-cohort',
      title: 'Batch 15th Midterm',
      type: 'midterm',
      batch: 'Batch 15th',
      semester: 'Semester 6',
      totalMarks: 100,
    }),
  ];

  // 3. Students & Results:
  // - u10: Genuine 0 in HA, 45/50 in FON, 45/60 in Psychology => 90/150 = 60.00% (Grade C)
  // - u2: 40/50 in FON, MISSING HA (Not Attempted), PENDING written Psychology (excluded!), + duplicate FON result => 40/150 = 26.67%
  // - u1: Registered in Batch 14th Sem 6, did not attempt FON/Psychology; verified Absent in HA => stays in report
  const students: StudentProfile[] = [
    makeStudent('u10', 'Bilal Khan', 'Tariq Khan', '2023/KMU/RCNS/10'),
    makeStudent('u2', 'Ayesha Bibi', 'Nawaz Ali', '2023/KMU/RCNS/2'),
    makeStudent('u1', 'Zainab Gul', 'Rashid Gul', '2023/KMU/RCNS/1'),
    makeStudent('u99', 'Other Batch Student', 'Other Father', '2024/KMU/RCNS/1', 'Batch 15th', 'Semester 6'),
  ];

  const results: Result[] = [
    makeResult({ id: 'r1', examId: 'm-fon', studentId: 'u10', marks: 45, totalMarks: 50, status: 'graded' }),
    makeResult({ id: 'r2', examId: 'm-ha', studentId: 'u10', marks: 0, totalMarks: 40, status: 'published' }), // genuine zero!
    makeResult({ id: 'r3', examId: 'm-psy', studentId: 'u10', marks: 45, totalMarks: 60, status: 'reviewed' }), // exactly 1 genuine attempt qualifies Psychology
    makeResult({ id: 'r4', examId: 'm-fon', studentId: 'u2', marks: 40, totalMarks: 50, status: 'graded' }),
    makeResult({ id: 'r4-dup', examId: 'm-fon', studentId: 'u2', marks: 40, totalMarks: 50, status: 'graded' }), // duplicate!
    makeResult({ id: 'r5-pending', examId: 'm-psy', studentId: 'u2', marks: 55, totalMarks: 60, status: 'pending' }), // pending excluded!
    makeResult({ id: 'r6-pending-only', examId: 'm-pending-only', studentId: 'u10', marks: 35, totalMarks: 50, status: 'pending' }), // pending-only paper excluded!
    makeResult({ id: 'r-quiz-ignore', examId: 'q-1', studentId: 'u10', marks: 25, totalMarks: 25, examType: 'quiz' }),
  ];

  // Candidate exam list includes scheduled future exams for fetching results only
  const candidateMidterm = selectCandidateCohortExams({
    exams,
    examType: 'midterm',
    batch: 'Batch 14th',
    semester: 'Semester 6',
  });
  assert.equal(candidateMidterm.length, 5);

  // Qualifying papers EXCLUDE future unattempted, draft, archived, and pending-only exams;
  // INCLUDE Psychology with exactly 1 genuine submitted finalized attempt;
  // Duplicate submission for u2 on m-fon counts as 1 attempt (u2 + u10 = 2 distinct attempts, not 3).
  const attemptCounts = countGenuineSubmittedStudentsByExam({
    results,
    batch: 'Batch 14th',
    semester: 'Semester 6',
  });
  assert.equal(attemptCounts.get('m-fon'), 2);
  assert.equal(attemptCounts.get('m-psy'), 1);
  assert.equal(attemptCounts.get('m-future-unattempted'), undefined);
  assert.equal(attemptCounts.get('m-pending-only'), undefined);

  const midtermPapers = selectConsolidatedExams({
    exams,
    examType: 'midterm',
    batch: 'Batch 14th',
    semester: 'Semester 6',
    results,
  });
  assert.deepEqual(
    midtermPapers.map((p) => p.title),
    ['FON', 'HA', 'Psychology'],
    'Midterm must select only conducted Batch 14 Sem 6 papers with >= 1 genuine submitted record'
  );

  const quizResults: Result[] = [
    makeResult({ id: 'rq1', examId: 'q-1', studentId: 'u10', marks: 20, totalMarks: 25, examType: 'quiz' }),
    makeResult({ id: 'rq2', examId: 'q-2', studentId: 'u10', marks: 60, totalMarks: 75, examType: 'quiz' }),
  ];
  const quizPapers = selectConsolidatedExams({
    exams,
    examType: 'quiz',
    batch: 'Batch 14th',
    semester: 'Semester 6',
    results: quizResults,
  });
  assert.deepEqual(
    quizPapers.map((p) => p.title),
    ['Epidemiology Quiz', 'Ethics Quiz'],
    'Assigned unattempted quiz with zero submissions must be excluded'
  );

  const verifiedAttendance: VerifiedAttendanceRecord[] = [
    { examId: 'm-ha', studentId: 'u1', attendanceStatus: 'absent', verified: true },
  ];

  const midtermReport = buildConsolidatedReport({
    papers: midtermPapers,
    results,
    cohortStudents: students,
    attendanceRecords: verifiedAttendance,
    examType: 'midterm',
    batch: 'Batch 14th',
    semester: 'Semester 6',
  });

  // Sorted numerically by KMU Reg #: 1 -> 2 -> 10
  assert.deepEqual(
    midtermReport.rows.map((r) => r.kmuRegistrationNo),
    ['2023/KMU/RCNS/1', '2023/KMU/RCNS/2', '2023/KMU/RCNS/10']
  );

  // Student u1: registered unattempted on FON & Psychology, verified Absent on HA
  const rowU1 = midtermReport.rows[0];
  assert.equal(rowU1.paperScores['m-fon'].status, 'not_attempted');
  assert.equal(rowU1.paperScores['m-ha'].status, 'absent');
  assert.strictEqual(rowU1.paperScores['m-ha'].marks, null);
  assert.equal(rowU1.paperScores['m-psy'].status, 'not_attempted');
  assert.equal(rowU1.grade, 'N/A');
  assert.equal(rowU1.totalMaximumMarks, 150);

  // Student u2: FON=40, HA=not_attempted (must NOT be mislabelled Absent or 0), Psychology=not_attempted (pending excluded), duplicate ignored -> 40/150 = 26.67%
  const rowU2 = midtermReport.rows[1];
  assert.equal(rowU2.paperScores['m-fon'].marks, 40);
  assert.equal(rowU2.paperScores['m-ha'].status, 'not_attempted');
  assert.equal(rowU2.paperScores['m-psy'].status, 'not_attempted');
  assert.equal(rowU2.totalObtainedMarks, 40);
  assert.equal(rowU2.totalMaximumMarks, 150);
  assert.equal(rowU2.overallPercentage, 26.67);

  // Student u10: FON=45, HA=0 (genuine 0 preserved!), Psychology=45 -> 90/150 = 60%, Grade C
  const rowU10 = midtermReport.rows[2];
  assert.equal(rowU10.paperScores['m-ha'].status, 'finalized');
  assert.strictEqual(rowU10.paperScores['m-ha'].marks, 0);
  assert.equal(rowU10.totalObtainedMarks, 90);
  assert.equal(rowU10.totalMaximumMarks, 150);
  assert.equal(rowU10.overallPercentage, 60);
  assert.equal(rowU10.grade, 'C');

  // Totals row verification
  assert.equal(midtermReport.totals.paperSums['m-fon'], 85);
  assert.equal(midtermReport.totals.paperSums['m-ha'], 0);
  assert.equal(midtermReport.totals.paperSums['m-psy'], 45);
  assert.equal(midtermReport.totals.grandTotalObtained, 130);
  assert.equal(midtermReport.totals.grandTotalMaximum, 450);

  // 4. Quiz Consolidated weighted percentage across differing max marks (25 + 75 = 100)
  const quizReport = buildConsolidatedReport({
    papers: quizPapers,
    results: quizResults,
    cohortStudents: students,
    examType: 'quiz',
    batch: 'Batch 14th',
    semester: 'Semester 6',
  });
  const quizRowU10 = quizReport.rows[2];
  assert.equal(quizRowU10.totalObtainedMarks, 80);
  assert.equal(quizRowU10.totalMaximumMarks, 100);
  assert.equal(quizRowU10.overallPercentage, 80);
  assert.equal(quizRowU10.grade, 'A');

  // 4b. Subset Subject / Paper Selection excludes unchecked papers from totals & percentage
  const subsetMidtermPapers = midtermPapers.filter((p) => p.examId !== 'm-psy');
  const subsetMidtermReport = buildConsolidatedReport({
    papers: subsetMidtermPapers,
    results,
    cohortStudents: students,
    examType: 'midterm',
    batch: 'Batch 14th',
    semester: 'Semester 6',
  });
  assert.deepEqual(
    subsetMidtermReport.papers.map((p) => p.examId),
    ['m-fon', 'm-ha']
  );
  const subsetRowU10 = subsetMidtermReport.rows[2];
  assert.equal(subsetRowU10.totalObtainedMarks, 45);
  assert.equal(subsetRowU10.totalMaximumMarks, 90);
  assert.equal(subsetRowU10.overallPercentage, 50);

  const subsetQuizReport = buildConsolidatedReport({
    papers: [quizPapers[0]],
    results: quizResults,
    cohortStudents: students,
    examType: 'quiz',
    batch: 'Batch 14th',
    semester: 'Semester 6',
  });
  assert.equal(subsetQuizReport.papers.length, 1);
  assert.equal(subsetQuizReport.rows[2].totalObtainedMarks, 20);
  assert.equal(subsetQuizReport.rows[2].totalMaximumMarks, 25);
  assert.equal(subsetQuizReport.rows[2].overallPercentage, 80);

  // 5. Verify Signature Designations & Admin-Only Guards in Source Files
  const rootDir = process.cwd();
  const reportsSrc = fs.readFileSync(
    path.join(rootDir, 'src/components/reports/ExamResultsReportsView.tsx'),
    'utf8'
  );
  assert.equal(
    reportsSrc.includes('Invigilator') || reportsSrc.includes('Controller of Examinations'),
    false,
    'Old Invigilator / Controller of Examinations labels must be replaced on Result print sheets'
  );
  assert.ok(
    reportsSrc.includes('IT Incharge') &&
      reportsSrc.includes('Principal') &&
      reportsSrc.includes('Course Instructor / Examiner') &&
      reportsSrc.includes('Examiner Signature') &&
      reportsSrc.includes('Head of Department'),
    'Updated signature labels + unchanged third signatures must exist on Result print sheets'
  );
  assert.ok(
    reportsSrc.includes("userRole === 'admin' && canAccessAdminConsolidatedResults(role)") &&
      reportsSrc.includes('<AdminConsolidatedResultsView'),
    'Consolidated results tab must be strictly restricted to Admin'
  );

  const exportSrc = fs.readFileSync(
    path.join(rootDir, 'src/utils/consolidatedExport.ts'),
    'utf8'
  );
  assert.ok(
    exportSrc.includes('exportConsolidatedResultsToExcel') &&
      exportSrc.includes('exportConsolidatedResultsToPdf') &&
      exportSrc.includes("orientation: 'landscape'") &&
      exportSrc.includes("showHead: 'everyPage'") &&
      exportSrc.includes("rowPageBreak: 'avoid'") &&
      exportSrc.includes("t = 's'") &&
      exportSrc.includes('ROYAL COLLEGE OF NURSING SWAT') &&
      exportSrc.includes('Affiliated with Khyber Medical University (KMU) Peshawar') &&
      exportSrc.includes('CONSOLIDATED EXAMINATION RESULT') &&
      exportSrc.includes('tableWidth: printableWidth') &&
      exportSrc.includes('sigLineY = pageHeight - 15') &&
      exportSrc.includes('pageHeight - 4.5') &&
      exportSrc.includes("'Absent'") &&
      exportSrc.includes("'Not Attempted'") &&
      exportSrc.includes('doc.setFontSize(14.5)') &&
      exportSrc.includes('rcns-logo.png'),
    'Excel & PDF exporters must preserve KMU text formatting, A4 landscape fit, repeated headers, Absent/Not Attempted distinction, clearer print boldness, and signature/footer separation'
  );

  const consolidatedViewSrc = fs.readFileSync(
    path.join(rootDir, 'src/components/reports/AdminConsolidatedResultsView.tsx'),
    'utf8'
  );
  assert.ok(
    consolidatedViewSrc.includes('selectCandidateCohortExams') &&
      consolidatedViewSrc.includes('selectedPaperIds') &&
      consolidatedViewSrc.includes('togglePaperSelection') &&
      consolidatedViewSrc.includes('Select All') &&
      consolidatedViewSrc.includes('Print A4 Result') &&
      consolidatedViewSrc.includes('exportConsolidatedResultsToExcel') &&
      consolidatedViewSrc.includes('exportConsolidatedResultsToPdf') &&
      consolidatedViewSrc.includes('consolidated-results-table') &&
      consolidatedViewSrc.includes("'absent'") &&
      consolidatedViewSrc.includes('Affiliated with Khyber Medical University (KMU) Peshawar') &&
      consolidatedViewSrc.includes('Course Instructor / Examiner') &&
      consolidatedViewSrc.includes('IT Incharge') &&
      consolidatedViewSrc.includes('Principal'),
    'AdminConsolidatedResultsView must qualify papers with results, distinguish Absent/Not Attempted, and support Print A4 / Excel / PDF exports'
  );

  const indexCssSrc = fs.readFileSync(path.join(rootDir, 'src/index.css'), 'utf8');
  assert.ok(
    indexCssSrc.includes('.consolidated-results-table'),
    'Dedicated print styling for consolidated-results-table must exist without altering class-results-table'
  );

  console.log('Consolidated Results calculation, Excel/PDF export checks, and Signature designations verified.');
}

runVerification();
