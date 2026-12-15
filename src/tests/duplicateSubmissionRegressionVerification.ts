/**
 * ROYAL COLLEGE OF NURSING SWAT
 * Verification Test Suite: Duplicate Submission & Shuffled Answer Preservation
 *
 * Verifies:
 * 1. Shuffled 50-MCQ first submission stores clean answers without origIdx+1 collisions.
 * 2. Restoring answers from Firestore onto a shuffled session prioritizes q.id over canonical index.
 * 3. Repeated/resumed submission never scrambles a 49/50 score into ~13/50.
 * 4. isAssignmentAlreadySubmitted blocks reopening even if cohort re-assign reverted status.
 * 5. Clearing an answer clears both numeric and q.id entries cleanly without corrupting neighbors.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildNormalizedMcqAnswers,
  formatOptionDisplayText,
  hasAnyQuestionIdKey,
  isAssignmentAlreadySubmitted,
  remapRestoredAnswersToSessionOrder,
  resolveChosenAnswerValue,
  resolveStoredQuestionAnswer,
} from '../utils/examAnswerNormalization.ts';
import { prepareStudentQuestions } from '../utils/shuffle.ts';
import { gradeExamSubmission } from '../utils/secureGrading.ts';
import type { MasterQuestion } from '../types/question.ts';

console.log('========================================================================');
console.log('ROYAL COLLEGE OF NURSING SWAT - Duplicate Submission & Shuffle Suite');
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

const LETTERS = ['A', 'B', 'C', 'D'] as const;

// Build 50 canonical MCQs (mirrors Batch 16 Monthly quiz structure)
const canonicalQuestions: MasterQuestion[] = Array.from({ length: 50 }, (_, idx) => {
  const correctIdx = (idx * 3 + 1) % 4;
  return {
    id: `q-master-${idx + 1}`,
    examId: 'exam-b16-quiz',
    question: `Question ${idx + 1}`,
    options: ['Opt A', 'Opt B', 'Opt C', 'Opt D'],
    correctAnswer: LETTERS[correctIdx],
    marks: 1,
    order: idx + 1,
  };
});

it('1. Shuffled 50-MCQ submission avoids origIdx+1 collision and grades accurately (49/50)', () => {
  const studentQuestions = prepareStudentQuestions(
    canonicalQuestions,
    'exam-b16-quiz',
    'student-noman',
    undefined,
    true
  );

  // Student answers 49 correctly and misses only canonical question #10
  const uiSelected: Record<string | number, number> = {};
  studentQuestions.forEach((q, displayIdx) => {
    const canonicalIdx = (q as any).originalIndex as number;
    const correctIdx = LETTERS.indexOf(canonicalQuestions[canonicalIdx].correctAnswer as any);
    const chosen = canonicalIdx === 9 ? (correctIdx + 1) % 4 : correctIdx;
    uiSelected[displayIdx] = chosen;
    uiSelected[q.id] = chosen;
  });

  const { normalizedMcqAnswers, answeredCount } = buildNormalizedMcqAnswers(
    studentQuestions,
    uiSelected
  );
  assert.strictEqual(answeredCount, 50, 'All 50 MCQs should be counted as answered');

  // Verify bare canonical keys "0".."49" match each question's true answer (no origIdx+1 clobber!)
  for (let c = 0; c < 50; c++) {
    const q = canonicalQuestions[c];
    assert.strictEqual(
      normalizedMcqAnswers[String(c)],
      normalizedMcqAnswers[q.id],
      `Canonical numeric key ${c} must equal q.id answer (no neighbor overwrite)`
    );
  }
  assert.strictEqual(
    normalizedMcqAnswers['50'],
    undefined,
    'Should not emit bare integer key 50'
  );

  const graded = gradeExamSubmission(canonicalQuestions, normalizedMcqAnswers);
  assert.strictEqual(graded.obtainedMarks, 49);
  assert.strictEqual(graded.correctCount, 49);
  assert.strictEqual(graded.answersCount, 50);
  assert.ok(graded.grade && graded.grade.length > 0, 'Valid KMU grade must be produced');
});

it('2. Restoring Firestore answers onto shuffled session preserves 49/50 (never scrambles to ~13/50)', () => {
  const studentQuestions = prepareStudentQuestions(
    canonicalQuestions,
    'exam-b16-quiz',
    'student-noman',
    undefined,
    true
  );

  // First submission
  const firstUiSelected: Record<string | number, number> = {};
  studentQuestions.forEach((q, displayIdx) => {
    const c = (q as any).originalIndex as number;
    const correctIdx = LETTERS.indexOf(canonicalQuestions[c].correctAnswer as any);
    const chosen = c === 9 ? (correctIdx + 1) % 4 : correctIdx;
    firstUiSelected[displayIdx] = chosen;
    firstUiSelected[q.id] = chosen;
  });
  const firstNormalized = buildNormalizedMcqAnswers(studentQuestions, firstUiSelected).normalizedMcqAnswers;

  // Simulate reopening when localStorage is empty -> restored from Firestore assign.answers
  // Even if legacy assign.answers had corrupted canonical numeric keys "0".."49",
  // q.id must win cleanly!
  const legacyCorruptedAssignAnswers = {
    ...firstNormalized,
    '0': 3,
    '1': 3,
    '2': 3,
    '3': 3,
  };
  const savedOrder = studentQuestions.map((q) => q.id);
  const reloadedQuestions = prepareStudentQuestions(
    canonicalQuestions,
    'exam-b16-quiz',
    'student-noman',
    savedOrder,
    true
  );

  const remappedForUi = remapRestoredAnswersToSessionOrder(
    reloadedQuestions,
    legacyCorruptedAssignAnswers
  );

  // Re-submitting restored answers must still yield exact 49/50
  const secondNormalized = buildNormalizedMcqAnswers(reloadedQuestions, remappedForUi).normalizedMcqAnswers;
  const graded = gradeExamSubmission(canonicalQuestions, secondNormalized);
  assert.strictEqual(graded.obtainedMarks, 49, 'Re-submission must retain 49/50 score');
  assert.strictEqual(graded.correctCount, 49);
});

it('3. resolveChosenAnswerValue falls back to displayIdx only when q.id is missing', () => {
  const onlyByIdx: Record<string | number, number> = { 0: 2 };
  assert.strictEqual(resolveChosenAnswerValue(onlyByIdx, { id: 'q-99' }, 0), 2);

  const bothPresent: Record<string | number, number> = { 0: 3, 'q-99': 1 };
  assert.strictEqual(resolveChosenAnswerValue(bothPresent, { id: 'q-99' }, 0), 1);

  const clearedByUser: Record<string | number, number> = { 0: 2 };
  delete clearedByUser[0];
  assert.strictEqual(resolveChosenAnswerValue(clearedByUser, { id: 'q-99' }, 0), undefined);
});

it('4. isAssignmentAlreadySubmitted blocks reopening/re-verification even if status was reverted to assigned', () => {
  assert.strictEqual(isAssignmentAlreadySubmitted(null), false);
  assert.strictEqual(isAssignmentAlreadySubmitted({ status: 'assigned' }), false);
  assert.strictEqual(isAssignmentAlreadySubmitted({ status: 'started', startedAt: '2026-12-09T08:48:00Z' }), false);
  assert.strictEqual(isAssignmentAlreadySubmitted({ status: 'submitted' }), true);
  assert.strictEqual(isAssignmentAlreadySubmitted({ status: 'graded' }), true);
  assert.strictEqual(
    isAssignmentAlreadySubmitted({
      status: 'assigned',
      submittedAt: '2026-12-09T09:03:00Z',
      answers: { 'q-1': 0 },
    }),
    true,
    'Must detect reverted status when submittedAt + answers exist'
  );
  assert.strictEqual(
    isAssignmentAlreadySubmitted({
      status: 'started',
      submittedAt: '2026-12-09T09:03:00Z',
      writtenAnswers: { w1: { answerText: 'hello' } },
    }),
    true
  );
});

it('5. resolveStoredQuestionAnswer uses q.id strictly over colliding numeric idx & marks unanswered cleanly', () => {
  const qs = [
    { id: 'qA', order: 1, options: ['Alpha 1', 'Alpha 2', 'Alpha 3', 'Alpha 4'] },
    { id: 'qB', order: 2, options: ['Beta 1', 'Beta 2', 'Beta 3', 'Beta 4'] },
    { id: 'qC', order: 3, options: ['Gamma 1', 'Gamma 2', 'Gamma 3', 'Gamma 4'] },
    { id: 'qD', order: 4, options: [{ text: 'Delta 1' }, { text: 'Delta 2' }, { text: 'Delta 3' }, { text: 'Delta 4' }] },
  ];

  // Legacy corrupted numeric keys ('0'..'3' all = 0) alongside true distinct q.id selections
  const storedAnswers: Record<string | number, any> = {
    '0': 0,
    '1': 0,
    '2': 0,
    '3': 0,
    qA: 2, // Option C
    qB: 3, // Option D
    // qC intentionally unanswered!
    qD: 'B', // Letter format -> Option B
  };

  const hasQIds = hasAnyQuestionIdKey(storedAnswers, qs);
  assert.strictEqual(hasQIds, true);

  assert.strictEqual(resolveStoredQuestionAnswer(storedAnswers, qs[0], 0, hasQIds), 2);
  assert.strictEqual(formatOptionDisplayText(2, qs[0].options), 'Option C: Alpha 3');

  assert.strictEqual(resolveStoredQuestionAnswer(storedAnswers, qs[1], 1, hasQIds), 3);
  assert.strictEqual(formatOptionDisplayText(3, qs[1].options), 'Option D: Beta 4');

  // Unanswered question MUST stay undefined / "Not Answered", never hijack storedAnswers['2']!
  assert.strictEqual(resolveStoredQuestionAnswer(storedAnswers, qs[2], 2, hasQIds), undefined);
  assert.strictEqual(formatOptionDisplayText(undefined, qs[2].options), 'Not Answered');

  assert.strictEqual(resolveStoredQuestionAnswer(storedAnswers, qs[3], 3, hasQIds), 'B');
  assert.strictEqual(formatOptionDisplayText('B', qs[3].options), 'Option B: Delta 2');

  // Legacy record with NO q.id keys falls back to index/order safely
  const legacyNoIdAnswers = { '0': 1, '1': 2, 'q-3': 3 };
  const legacyHasIds = hasAnyQuestionIdKey(legacyNoIdAnswers, qs);
  assert.strictEqual(legacyHasIds, false);
  assert.strictEqual(resolveStoredQuestionAnswer(legacyNoIdAnswers, qs[0], 0, legacyHasIds), 1);
  assert.strictEqual(resolveStoredQuestionAnswer(legacyNoIdAnswers, qs[1], 1, legacyHasIds), 2);
  assert.strictEqual(resolveStoredQuestionAnswer(legacyNoIdAnswers, qs[2], 2, legacyHasIds), 3);
});

it('6. ExamResultsReportsView uses resolveStoredQuestionAnswer cleanly in read-only breakdown & error analysis', () => {
  const reportsSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/components/reports/ExamResultsReportsView.tsx'),
    'utf8'
  );
  assert.strictEqual(
    reportsSrc.includes('answers[idx] !== undefined ? answers[idx] : answers[q.id]'),
    false,
    'Old index-before-q.id bug must not exist anywhere in ExamResultsReportsView'
  );
  assert.ok(reportsSrc.includes('resolveStoredQuestionAnswer(answers, q, idx, hasQIdKeys)'));
  assert.ok(reportsSrc.includes("w.studentAnswer || 'Not Answered'"));
});

console.log(`\nSummary: ${passedTests}/${totalTests} checks passed.`);
if (passedTests !== totalTests) {
  process.exit(1);
}
