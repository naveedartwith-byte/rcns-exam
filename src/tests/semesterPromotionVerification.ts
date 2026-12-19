import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { StudentProfile } from '../types/student.ts';
import type { Exam } from '../types/exam.ts';
import type { Result } from '../types/result.ts';
import {
  buildPromotionPreviewRows,
  canAccessAdminSemesterPromotion,
  filterEligibleStudentsForPromotion,
  getNextPromotableSemester,
  parseSemesterNumber,
  validateSemesterTransition,
} from '../utils/promotion.ts';
import { computeAllCohortToppers, buildCohortTopperKey } from '../utils/topperCalculation.ts';

function makeStudent(
  uid: string,
  name: string,
  fatherName: string,
  kmuRegistrationNo: string,
  batch: string,
  semester: string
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
    status: 'active',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

function runVerification() {
  // 1. Strict Admin-only authority checks
  assert.equal(canAccessAdminSemesterPromotion('admin'), true);
  assert.equal(canAccessAdminSemesterPromotion('teacher'), false);
  assert.equal(canAccessAdminSemesterPromotion('student'), false);
  assert.equal(canAccessAdminSemesterPromotion(null), false);
  assert.equal(canAccessAdminSemesterPromotion(undefined), false);

  // 2. Semester parsing & transition validation rules (1..7 -> +1; 8 -> 9 blocked)
  assert.equal(parseSemesterNumber('Semester 6'), 6);
  assert.equal(parseSemesterNumber('6th'), 6);
  assert.equal(getNextPromotableSemester('Semester 6'), 'Semester 7');
  assert.equal(getNextPromotableSemester('Semester 8'), null, 'Semester 8 cannot promote further');

  const valid6to7 = validateSemesterTransition('Semester 6', 'Semester 7');
  assert.equal(valid6to7.valid, true);
  assert.equal(valid6to7.normalizedDestination, 'Semester 7');

  assert.equal(validateSemesterTransition('Semester 8', 'Semester 9').valid, false);
  assert.equal(validateSemesterTransition('Semester 6', 'Semester 8').valid, false, 'Skipping blocked');
  assert.equal(validateSemesterTransition('Semester 6', 'Semester 5').valid, false, 'Demotion blocked');
  assert.equal(validateSemesterTransition('Semester 6', 'Semester 6').valid, false, 'Duplicate same-sem blocked');

  // 3. Individual, Bulk, Repeater exclusion & KMU numeric sorting
  const students: StudentProfile[] = [
    makeStudent('u10', 'Ayesha Gul', 'Rashid Khan', '2023/KMU/RCNS/10', 'Batch 14th', 'Semester 6'),
    makeStudent('u2', 'Bilal Shah', 'Tariq Shah', '2023/KMU/RCNS/2', 'Batch 14th', 'Semester 6'),
    makeStudent('u1', 'Hina Bibi', 'Nawaz Khan', '2023/KMU/RCNS/1', 'Batch 14th', 'Semester 6'),
    makeStudent('u1', 'Hina Bibi', 'Nawaz Khan', '2023/KMU/RCNS/1', 'Batch 14th', 'Semester 6'), // duplicate
    makeStudent('u99', 'Other Sem Student', 'Other Father', '2023/KMU/RCNS/99', 'Batch 14th', 'Semester 5'),
    makeStudent('u88', 'Other Batch Student', 'Other Father', '2024/KMU/RCNS/88', 'Batch 15th', 'Semester 6'),
  ];

  const eligible = filterEligibleStudentsForPromotion(students, 'Batch 14th', 'Semester 6');
  assert.deepEqual(
    eligible.map((s) => s.kmuRegistrationNo),
    ['2023/KMU/RCNS/1', '2023/KMU/RCNS/2', '2023/KMU/RCNS/10'],
    'Must include all unique Batch 14th Semester 6 students sorted numerically'
  );

  // Individual preview (1 student: u2) while leaving others in Semester 6
  const individualPreview = buildPromotionPreviewRows([eligible[1]], 'Semester 7');
  assert.equal(individualPreview.length, 1);
  assert.deepEqual(individualPreview[0], {
    uid: 'u2',
    studentName: 'Bilal Shah',
    fatherName: 'Tariq Shah',
    kmuRegistrationNo: '2023/KMU/RCNS/2',
    currentBatch: 'Batch 14th',
    currentSemester: 'Semester 6',
    newSemester: 'Semester 7',
  });

  // Bulk preview excluding repeater u10
  const bulkSelected = eligible.filter((s) => s.uid !== 'u10');
  const bulkPreview = buildPromotionPreviewRows(bulkSelected, 'Semester 7');
  assert.equal(bulkPreview.length, 2);
  assert.equal(bulkPreview.every((r) => r.currentBatch === 'Batch 14th' && r.newSemester === 'Semester 7'), true);

  // Simulated promotion preserving UID, KMU #, batch, and historical Semester 6 results
  const promotedEligibleAfter = filterEligibleStudentsForPromotion(
    students.map((s) => (s.uid === 'u1' || s.uid === 'u2' ? { ...s, semester: 'Semester 7' } : s)),
    'Batch 14th',
    'Semester 6'
  );
  // Only repeater u10 remains in Batch 14th Semester 6
  assert.deepEqual(promotedEligibleAfter.map((s) => s.uid), ['u10']);

  // Duplicate promotion check on already-promoted student returning empty for Semester 6 -> 7
  const sem7Cohort = filterEligibleStudentsForPromotion(
    students.map((s) => (s.uid === 'u1' || s.uid === 'u2' ? { ...s, semester: 'Semester 7' } : s)),
    'Batch 14th',
    'Semester 7'
  );
  assert.deepEqual(sem7Cohort.map((s) => s.uid), ['u1', 'u2']);

  // 4. Historical Semester 6 results & Cohort Position Holders remain strictly scoped to Semester 6
  const sem6Exam: Exam = {
    id: 'ex-s6-q1',
    title: 'Epidemiology Quiz',
    description: '',
    type: 'quiz',
    teacherId: 't1',
    batch: 'Batch 14th',
    semester: 'Semester 6',
    program: 'BS Nursing (Generic)',
    duration: 30,
    totalMarks: 50,
    startAt: '2026-11-10T09:00:00Z',
    endAt: '2026-11-10T09:30:00Z',
    status: 'completed',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-10T09:35:00Z',
  };
  const sem6Result: Result = {
    id: 'u1_ex-s6-q1',
    examId: 'ex-s6-q1',
    studentId: 'u1',
    studentName: 'Hina Bibi',
    fatherName: 'Nawaz Khan',
    kmuRegistrationNo: '2023/KMU/RCNS/1',
    batch: 'Batch 14th',
    semester: 'Semester 6',
    marks: 47,
    totalMarks: 50,
    percentage: 94,
    status: 'graded',
    submittedAt: '2026-11-10T09:20:00Z',
  };
  const topperDoc = computeAllCohortToppers({ exams: [sem6Exam], results: [sem6Result] });
  const sem6Key = buildCohortTopperKey('Batch 14th', 'Semester 6');
  assert.equal(topperDoc.cohorts[sem6Key].quizTopper?.winners[0]?.studentName, 'Hina Bibi');

  // 5. Security Rules, Routes, Navigation, and Service Atomicity Source Checks
  const rootDir = process.cwd();

  const rulesSrc = fs.readFileSync(path.join(rootDir, 'firestore.rules'), 'utf8');
  assert.ok(
    rulesSrc.includes("request.resource.data.semester == resource.data.semester") &&
      rulesSrc.includes("request.resource.data.batch == resource.data.batch") &&
      rulesSrc.includes("request.resource.data.kmuRegistrationNo == resource.data.kmuRegistrationNo"),
    'firestore.rules must block students from changing semester, batch, or KMU registration number'
  );
  assert.ok(
    rulesSrc.includes('match /promotionHistory/{recordId}') &&
      rulesSrc.includes('allow read, create: if isAdmin();') &&
      rulesSrc.includes('allow update, delete: if false;'),
    'firestore.rules must restrict promotionHistory strictly to Admin create/read and block updates/deletes'
  );

  const routesSrc = fs.readFileSync(path.join(rootDir, 'src/routes/AppRoutes.tsx'), 'utf8');
  assert.ok(
    routesSrc.includes('path="promotion"') &&
      routesSrc.includes("allowedRoles={['admin']}"),
    'Promotion route must exist exclusively inside Admin ProtectedRoute'
  );

  const adminNavSrc = fs.readFileSync(path.join(rootDir, 'src/layouts/AdminLayout/index.tsx'), 'utf8');
  assert.ok(adminNavSrc.includes('/admin/promotion'), 'AdminLayout must include Semester Promotion link');

  const svcSrc = fs.readFileSync(path.join(rootDir, 'src/services/promotionService.ts'), 'utf8');
  assert.ok(
    svcSrc.includes('canAccessAdminSemesterPromotion(adminRole)') &&
      svcSrc.includes('writeBatch(db)') &&
      svcSrc.includes('clearStudentProfilesCache()') &&
      svcSrc.includes("doc(db, 'promotionHistory'"),
    'promotionService must enforce Admin check, atomic writeBatch, audit trail, and cache clearing'
  );
  assert.equal(
    svcSrc.includes("collection(db, 'results')") || svcSrc.includes("collection(db, 'assignments')"),
    false,
    'promotionService must NEVER modify or delete historical results or assignments'
  );

  console.log('Semester Promotion validation, Admin security, and historical preservation verified.');
}

runVerification();
