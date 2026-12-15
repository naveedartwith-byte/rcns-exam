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

/**
 * Checks whether a submitted answers map contains any Firestore question-ID keys
 * belonging to the provided master questions.
 */
export function hasAnyQuestionIdKey(
  answers: Record<string | number, any> | undefined | null,
  questions: Array<{ id?: string }> | undefined | null
): boolean {
  if (!answers || typeof answers !== 'object' || !Array.isArray(questions)) {
    return false;
  }
  return questions.some((q) => Boolean(q?.id && answers[q.id] !== undefined));
}

/**
 * Resolves a candidate's submitted answer for a specific master question on result/report views.
 * - Strictly prioritizes `question.id` over array index/order keys so shuffled sessions
 *   never display another question's numeric answer.
 * - When `hasQuestionIdKeys` is true, an unanswered `question.id` returns `undefined`
 *   instead of falling back to colliding numeric keys.
 */
export function resolveStoredQuestionAnswer(
  answers: Record<string | number, any> | undefined | null,
  question: { id?: string; order?: number },
  idx: number,
  hasQuestionIdKeys?: boolean
): string | number | undefined {
  if (!answers || typeof answers !== 'object') return undefined;

  if (question?.id) {
    const byId = answers[question.id];
    if (isValidSelectedAnswer(byId)) {
      return byId;
    }
    if (byId !== undefined || hasQuestionIdKeys) {
      return undefined;
    }
  }

  const fallbackKeys: Array<string | number | undefined> = [
    idx,
    String(idx),
    `q-${idx + 1}`,
    `q${idx + 1}`,
    question?.order !== undefined ? question.order - 1 : undefined,
    question?.order !== undefined ? String(question.order - 1) : undefined,
    question?.order !== undefined ? `q-${question.order}` : undefined,
    question?.order !== undefined ? `q${question.order}` : undefined,
    question?.order,
  ];

  for (const key of fallbackKeys) {
    if (key === undefined || key === null) continue;
    const candidate = answers[key];
    if (isValidSelectedAnswer(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

/**
 * Formats a candidate's stored MCQ selection into readable option text (e.g. "Option B: ...")
 * or "Not Answered" when unanswered.
 */
export function formatOptionDisplayText(
  rawAnswer: string | number | undefined | null,
  options: any
): string {
  if (!isValidSelectedAnswer(rawAnswer)) {
    return 'Not Answered';
  }

  const optsArray: any[] = Array.isArray(options)
    ? options
    : typeof options === 'object' && options !== null
    ? [options.optionA, options.optionB, options.optionC, options.optionD].filter(
        (v) => v !== undefined && v !== null
      )
    : [];

  const extractOptText = (opt: any): string => {
    if (opt === undefined || opt === null) return '';
    if (typeof opt === 'string') return opt.trim();
    if (typeof opt === 'number') return String(opt).trim();
    return String(opt.text ?? opt.value ?? opt.label ?? opt.title ?? '').trim();
  };

  const trimmed = String(rawAnswer).trim();
  const numIdx = Number(trimmed);
  if (
    trimmed !== '' &&
    !Number.isNaN(numIdx) &&
    Number.isInteger(numIdx) &&
    numIdx >= 0 &&
    numIdx < optsArray.length
  ) {
    const letter = String.fromCharCode(65 + numIdx);
    const optText = extractOptText(optsArray[numIdx]);
    return optText ? `Option ${letter}: ${optText}` : `Option ${letter}`;
  }

  const cleanLetter = trimmed.replace(/^OPTION\s+/i, '').trim().toUpperCase();
  const letterMap: Record<string, number> = { A: 0, B: 1, C: 2, D: 3, E: 4 };
  if (letterMap[cleanLetter] !== undefined) {
    const letterIdx = letterMap[cleanLetter];
    if (optsArray[letterIdx] !== undefined) {
      const optText = extractOptText(optsArray[letterIdx]);
      return optText ? `Option ${cleanLetter}: ${optText}` : `Option ${cleanLetter}`;
    }
    return `Option ${cleanLetter}`;
  }

  return trimmed;
}
