/**
 * Shared helpers for candidate answer resolution, normalization, and submission state protection.
 * Prevents shuffled-exam answer scrambling and duplicate-submission overwrites.
 */

export function isValidSelectedAnswer(val: unknown): val is string | number {
  return (
    val !== undefined &&
    val !== null &&
    val !== -1 &&
    String(val).trim() !== '' &&
    String(val) !== '-1'
  );
}

/**
 * Determines whether an assignment already has a finalized submission.
 * Protects against re-opening or overwriting even if a cohort re-assign accidentally
 * mutated `status` back to `'assigned'` after `submittedAt` and answers were recorded.
 */
export function isAssignmentAlreadySubmitted(assign: any): boolean {
  if (!assign || typeof assign !== 'object') return false;
  if (assign.status === 'submitted' || assign.status === 'graded') return true;
  const hasAnswers = Boolean(
    assign.answers && typeof assign.answers === 'object' && Object.keys(assign.answers).length > 0
  );
  const hasWritten = Boolean(
    assign.writtenAnswers &&
      typeof assign.writtenAnswers === 'object' &&
      Object.keys(assign.writtenAnswers).length > 0
  );
  return Boolean(assign.submittedAt && (hasAnswers || hasWritten));
}

/**
 * Resolves the candidate's selected answer for a question in `examQuestions[displayIdx]`.
 * Strictly prioritizes `question.id` BEFORE `displayIdx` so canonical numeric keys ("0".."N-1")
 * restored from Firestore NEVER override shuffled question answers.
 */
export function resolveChosenAnswerValue(
  selectedMap: Record<string | number, any> | undefined | null,
  question: { id?: string },
  displayIdx: number
): string | number | undefined {
  if (!selectedMap || typeof selectedMap !== 'object') return undefined;

  if (question?.id && isValidSelectedAnswer(selectedMap[question.id])) {
    return selectedMap[question.id];
  }

  const byIdx = selectedMap[displayIdx] ?? selectedMap[String(displayIdx)];
  if (isValidSelectedAnswer(byIdx)) {
    return byIdx;
  }

  return undefined;
}

/**
 * Re-indexes restored answers (from localStorage or Firestore `assign.answers`)
 * into a clean map keyed strictly by `[displayIdx]` and `[q.id]` matching the
 * student's current `examQuestions` session order.
 */
export function remapRestoredAnswersToSessionOrder(
  examQuestions: Array<{ id?: string; order?: number; originalIndex?: number }>,
  rawAnswers: Record<string | number, any> | undefined | null
): Record<string | number, number> {
  const clean: Record<string | number, number> = {};
  if (!Array.isArray(examQuestions) || !rawAnswers || typeof rawAnswers !== 'object') {
    return clean;
  }

  examQuestions.forEach((q, displayIdx) => {
    const chosen = resolveChosenAnswerValue(rawAnswers, q, displayIdx);
    if (chosen === undefined) return;
    const num = Number(chosen);
    if (!Number.isNaN(num)) {
      clean[displayIdx] = num;
      if (q.id) {
        clean[q.id] = num;
      }
    }
  });

  return clean;
}

/**
 * Builds the persisted MCQ answers map using stable `q.id`, canonical 0-based `origIdx`,
 * and prefixed 1-based keys (`q-N`, `qN`). Never writes bare `(origIdx + 1)` integers,
 * eliminating cross-question collisions in shuffled loops.
 */
export function buildNormalizedMcqAnswers(
  examQuestions: Array<{ id?: string; order?: number; originalIndex?: number }>,
  finalSelected: Record<string | number, any>
): { normalizedMcqAnswers: Record<string, any>; answeredCount: number } {
  const normalizedMcqAnswers: Record<string, any> = {};
  let answeredCount = 0;

  if (!Array.isArray(examQuestions)) {
    return { normalizedMcqAnswers, answeredCount };
  }

  examQuestions.forEach((q, idx) => {
    const chosenVal = resolveChosenAnswerValue(finalSelected, q, idx);
    if (chosenVal === undefined) return;

    answeredCount++;
    if (q.id) {
      normalizedMcqAnswers[q.id] = chosenVal;
    }

    const origIdx =
      q.originalIndex !== undefined
        ? q.originalIndex
        : q.order !== undefined
        ? q.order - 1
        : idx;

    normalizedMcqAnswers[String(origIdx)] = chosenVal;
    normalizedMcqAnswers[`q-${origIdx + 1}`] = chosenVal;
    normalizedMcqAnswers[`q${origIdx + 1}`] = chosenVal;

    if (q.order !== undefined) {
      normalizedMcqAnswers[`q-${q.order}`] = chosenVal;
      normalizedMcqAnswers[`q${q.order}`] = chosenVal;
    }
  });

  return { normalizedMcqAnswers, answeredCount };
}
