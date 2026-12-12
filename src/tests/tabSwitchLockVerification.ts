/**
 * ROYAL COLLEGE OF NURSING SWAT
 * Verification Test Suite: Tab-Switching Detection & Teacher Approval Lock
 */
import assert from 'node:assert';
import {
  shouldTriggerTabSwitchLock,
  computeRemainingSecondsWithElapsed,
  canTeacherAuthorizeResume,
  TAB_SWITCH_LOCK_REASON,
} from '../utils/examLockUtils.ts';

console.log('========================================================================');
console.log('RCNS — Tab-Switch Auto-Lock & Teacher Resume Verification Suite');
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

/**
 * Mirrors the exact student update rule in firestore.rules lines 295-360
 */
function simulateStudentAssignmentUpdate(
  resourceData: Record<string, any>,
  requestData: Record<string, any>
): { allowed: boolean; reason?: string } {
  if (resourceData.studentId !== 'student-1') return { allowed: false, reason: 'Not owner' };
  if (requestData.studentId !== resourceData.studentId || requestData.examId !== resourceData.examId) {
    return { allowed: false, reason: 'Immutable ID mismatch' };
  }
  if (!['assigned', 'started'].includes(resourceData.status)) {
    return { allowed: false, reason: 'Status finalized' };
  }
  if (!['assigned', 'started', 'submitted'].includes(requestData.status)) {
    return { allowed: false, reason: 'Invalid target status' };
  }
  if (resourceData.isLocked === true) {
    return { allowed: false, reason: 'Attempt is locked' };
  }

  const alwaysForbidden = [
    'marks', 'obtainedMarks', 'mcqMarks', 'writtenMarks',
    'shortQuestionsMarks', 'longQuestionsMarks', 'grade',
    'percentage', 'passed', 'evaluatedBy', 'writtenEvaluations', 'gradedAt',
  ];
  for (const k of alwaysForbidden) {
    if (k in requestData) return { allowed: false, reason: `Forbidden key: ${k}` };
  }

  const affectedKeys = new Set<string>();
  const allKeys = new Set([...Object.keys(resourceData), ...Object.keys(requestData)]);
  for (const k of allKeys) {
    if (JSON.stringify(resourceData[k]) !== JSON.stringify(requestData[k])) {
      affectedKeys.add(k);
    }
  }

  const touchesLock = ['isLocked', 'lockedAt', 'lockReason'].some((k) => affectedKeys.has(k));
  if (touchesLock) {
    if (!(requestData.isLocked === true && requestData.status === 'started')) {
      return { allowed: false, reason: 'Students may only perform one-way lock while started' };
    }
  }

  const permittedAffected = new Set([
    'answers', 'answersCount', 'writtenAnswers', 'writtenAnswersCount',
    'status', 'startedAt', 'lastActiveAt', 'submittedAt',
    'tabSwitchCount', 'timeLeftSeconds', 'currentQuestionIndex',
    'activeExamSection', 'flaggedQuestions', 'shuffledQuestionIds',
    'updatedAt', 'attemptId', 'codeVerified', 'codeVerifiedAt',
    'studentName', 'kmuRegistrationNo', 'fatherName',
    'isLocked', 'lockedAt', 'lockReason',
  ]);
  for (const k of affectedKeys) {
    if (!permittedAffected.has(k)) {
      return { allowed: false, reason: `Unpermitted affected key: ${k}` };
    }
  }

  return { allowed: true };
}

it('1. Stays unlocked during normal on-tab examination (documentHidden = false)', () => {
  const trigger = shouldTriggerTabSwitchLock({
    isTakingExam: true,
    isSubmitted: false,
    isSubmitting: false,
    isExamLocked: false,
    isLocking: false,
    documentHidden: false,
  });
  assert.strictEqual(trigger, false);
});

it('2. Triggers lock immediately when student switches tab (documentHidden = true)', () => {
  const trigger = shouldTriggerTabSwitchLock({
    isTakingExam: true,
    isSubmitted: false,
    isSubmitting: false,
    isExamLocked: false,
    isLocking: false,
    documentHidden: true,
  });
  assert.strictEqual(trigger, true);
});

it('3. Repeated tab switches while locked or locking do NOT trigger extra Firestore writes', () => {
  assert.strictEqual(
    shouldTriggerTabSwitchLock({
      isTakingExam: true,
      isSubmitted: false,
      isSubmitting: false,
      isExamLocked: true,
      isLocking: false,
      documentHidden: true,
    }),
    false
  );
  assert.strictEqual(
    shouldTriggerTabSwitchLock({
      isTakingExam: true,
      isSubmitted: false,
      isSubmitting: false,
      isExamLocked: false,
      isLocking: true,
      documentHidden: true,
    }),
    false
  );
});

it('4. Firestore rules allow one-way lock with preserved answers, deny self-unlock or submission while locked', () => {
  const activeAttempt = {
    id: 'exam1_student-1',
    examId: 'exam1',
    studentId: 'student-1',
    status: 'started',
    answers: { q1: 0, q2: 1 },
    answersCount: 2,
  };

  // One-way lock by student on tab switch -> ALLOWED
  const lockWrite = {
    ...activeAttempt,
    isLocked: true,
    lockedAt: '2026-12-09T10:00:00Z',
    lockReason: TAB_SWITCH_LOCK_REASON,
    tabSwitchCount: 1,
  };
  assert.strictEqual(simulateStudentAssignmentUpdate(activeAttempt, lockWrite).allowed, true);

  // Student tries to unlock via DevTools -> DENIED
  const selfUnlockAttempt = { ...lockWrite, isLocked: false };
  assert.strictEqual(simulateStudentAssignmentUpdate(lockWrite, selfUnlockAttempt).allowed, false);

  // Student tries to submit while locked -> DENIED
  const submitWhileLocked = { ...lockWrite, status: 'submitted' };
  assert.strictEqual(simulateStudentAssignmentUpdate(lockWrite, submitWhileLocked).allowed, false);

  // Student tries to lock and submit simultaneously -> DENIED
  const lockAndSubmit = { ...activeAttempt, isLocked: true, status: 'submitted' };
  assert.strictEqual(simulateStudentAssignmentUpdate(activeAttempt, lockAndSubmit).allowed, false);

  // Student tries to tamper with lockedBy / lockAuditTrail -> DENIED
  const tamperAudit = { ...activeAttempt, isLocked: true, lockedBy: 'student-1' };
  assert.strictEqual(simulateStudentAssignmentUpdate(activeAttempt, tamperAudit).allowed, false);
});

it('5. After teacher unlocks (isLocked: false + lockAuditTrail), student can continue & submit', () => {
  const teacherUnlockedAttempt = {
    id: 'exam1_student-1',
    examId: 'exam1',
    studentId: 'student-1',
    status: 'started',
    answers: { q1: 0, q2: 1 },
    answersCount: 2,
    isLocked: false,
    lockedAt: null,
    lockedBy: null,
    lockedByName: null,
    lockedByRole: null,
    lockReason: null,
    lockAuditTrail: [{ action: 'unlock', actorId: 't1', timestamp: '2026-12-09T10:05:00Z' }],
  };

  const finalSubmit = {
    ...teacherUnlockedAttempt,
    status: 'submitted',
    answers: { q1: 0, q2: 1, q3: 2 },
    answersCount: 3,
  };
  assert.strictEqual(simulateStudentAssignmentUpdate(teacherUnlockedAttempt, finalSubmit).allowed, true);
});

it('6. Authorizes only exam owner teacher or admin to click Resume Exam', () => {
  const exam = { teacherId: 'teacher-owner-uid' };

  assert.strictEqual(
    canTeacherAuthorizeResume({ actorRole: 'teacher', actorId: 'teacher-owner-uid', exam }),
    true
  );
  assert.strictEqual(
    canTeacherAuthorizeResume({ actorRole: 'admin', actorId: 'admin-uid', exam }),
    true
  );
  assert.strictEqual(
    canTeacherAuthorizeResume({ actorRole: 'teacher', actorId: 'other-teacher-uid', exam }),
    false
  );
  assert.strictEqual(
    canTeacherAuthorizeResume({ actorRole: 'student', actorId: 'student-1', exam }),
    false
  );
});

it('7. Timer does not reset or grant extra time across refresh or browser reopen', () => {
  const startedAt = '2026-12-09T10:00:00+05:00';
  const endAt = '2026-12-09T11:00:00+05:00';
  const nowAfter15Mins = Date.parse('2026-12-09T10:15:00+05:00');

  // Even if savedTimeLeftSeconds was 3500 (from before browser was closed), elapsed 15m caps it to 2700s (45m)
  const remaining = computeRemainingSecondsWithElapsed({
    durationMinutes: 60,
    savedTimeLeftSeconds: 3500,
    startedAt,
    endAt,
    nowMs: nowAfter15Mins,
  });
  assert.strictEqual(remaining, 45 * 60);

  // Near endAt (only 120s left before exam closes), remaining caps at 120s
  const nowNearEnd = Date.parse('2026-12-09T10:58:00+05:00');
  const remainingNearEnd = computeRemainingSecondsWithElapsed({
    durationMinutes: 60,
    savedTimeLeftSeconds: 1800,
    startedAt,
    endAt,
    nowMs: nowNearEnd,
  });
  assert.strictEqual(remainingNearEnd, 120);
});

console.log('\n========================================================================');
console.log(`VERIFICATION COMPLETE: ${passedTests} passed, ${totalTests - passedTests} failed`);
console.log('========================================================================');
