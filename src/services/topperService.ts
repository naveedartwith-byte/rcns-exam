import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebase/firestore';
import type { Exam } from '../types/exam';
import type { Result } from '../types/result';
import { classifyExamCategory } from '../utils/examAnalytics';
import {
  buildCohortTopperKey,
  computeAllCohortToppers,
  findTopperWinnerUidsMissingFatherName,
  serializeToppersSignature,
  type CategoryTopperSummary,
  type CohortTopperRecord,
  type CohortToppersDocument,
} from '../utils/topperCalculation';

const TOPPERS_SETTING_DOC_ID = 'cohortToppers';
const STUDENT_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes / per-session memory cache

let cachedToppersDoc: { data: CohortToppersDocument; cachedAt: number } | null = null;
let inFlightToppersRead: Promise<CohortToppersDocument | null> | null = null;
let lastSyncedSignature: string | null = null;
const winnerFatherNameCache = new Map<string, string>();

export function clearToppersCache() {
  cachedToppersDoc = null;
  lastSyncedSignature = null;
  winnerFatherNameCache.clear();
}

/**
 * Resolves fatherName from students/{uid} ONLY for selected topper winners whose
 * result documents lacked fatherName, cached per session so zero extra reads repeat.
 */
async function resolveMissingWinnerFatherNames(
  exams: Exam[],
  results: Result[]
): Promise<Record<string, string>> {
  const missingUids = findTopperWinnerUidsMissingFatherName({ exams, results });
  if (missingUids.length === 0) {
    return {};
  }

  const uncachedUids = missingUids.filter((uid) => !winnerFatherNameCache.has(uid));
  if (uncachedUids.length > 0) {
    await Promise.all(
      uncachedUids.map(async (uid) => {
        try {
          const studentSnap = await getDoc(doc(db, 'students', uid));
          if (studentSnap.exists()) {
            const rawFather = String(studentSnap.data()?.fatherName || '').trim();
            if (rawFather) {
              winnerFatherNameCache.set(uid, rawFather);
            }
          }
        } catch {
          // Graceful fallback if single profile read fails
        }
      })
    );
  }

  const resolved: Record<string, string> = {};
  for (const uid of missingUids) {
    const cached = winnerFatherNameCache.get(uid);
    if (cached) {
      resolved[uid] = cached;
    }
  }
  return resolved;
}

async function fetchCohortToppersDoc(): Promise<CohortToppersDocument | null> {
  if (cachedToppersDoc && Date.now() - cachedToppersDoc.cachedAt < STUDENT_CACHE_TTL_MS) {
    return cachedToppersDoc.data;
  }

  if (inFlightToppersRead) {
    return inFlightToppersRead;
  }

  inFlightToppersRead = (async () => {
    try {
      const snap = await getDoc(doc(db, 'settings', TOPPERS_SETTING_DOC_ID));
      if (!snap.exists()) {
        const emptyDoc: CohortToppersDocument = {
          cohorts: {},
          updatedAt: new Date().toISOString(),
        };
        cachedToppersDoc = { data: emptyDoc, cachedAt: Date.now() };
        return emptyDoc;
      }

      const raw = snap.data() as Partial<CohortToppersDocument>;
      const parsed: CohortToppersDocument = {
        cohorts: raw?.cohorts && typeof raw.cohorts === 'object' ? raw.cohorts : {},
        updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      };
      cachedToppersDoc = { data: parsed, cachedAt: Date.now() };
      return parsed;
    } catch (err) {
      console.warn('[topperService] Could not load cohort toppers summary:', err);
      return null;
    } finally {
      inFlightToppersRead = null;
    }
  })();

  return inFlightToppersRead;
}

export const topperService = {
  /**
   * Student Portal read: fetches ONLY the cached settings/cohortToppers summary doc
   * (1 read per session) and extracts toppers strictly for the student's Batch & Semester.
   * Never queries classmates' results or exposes marks/answers/father names.
   */
  async getTopperForStudentCohort(
    batch?: string,
    semester?: string
  ): Promise<{
    quizTopper: CategoryTopperSummary | null;
    midtermTopper: CategoryTopperSummary | null;
  }> {
    const cohortKey = buildCohortTopperKey(batch, semester);
    if (!cohortKey) {
      return { quizTopper: null, midtermTopper: null };
    }

    const toppersDoc = await fetchCohortToppersDoc();
    const record = toppersDoc?.cohorts?.[cohortKey];
    if (!record) {
      return { quizTopper: null, midtermTopper: null };
    }

    return {
      quizTopper: record.quizTopper?.winners?.length ? record.quizTopper : null,
      midtermTopper: record.midtermTopper?.winners?.length ? record.midtermTopper : null,
    };
  },

  /**
   * Admin Dashboard sync (Option 1): recomputes Quiz & Midterm toppers from
   * already-fetched Admin exams & results (0 extra exam/result queries) and
   * updates settings/cohortToppers ONLY when topper winners actually change.
   */
  async syncCohortToppersFromAdmin(exams: Exam[], results: Result[]): Promise<void> {
    if (!Array.isArray(exams) || !Array.isArray(results)) return;
    if (exams.length === 0 && results.length === 0) return;

    const studentFatherNamesByUid = await resolveMissingWinnerFatherNames(exams, results);
    const computed = computeAllCohortToppers({
      exams,
      results,
      studentFatherNamesByUid,
    });
    const nextSignature = serializeToppersSignature(computed.cohorts);

    if (lastSyncedSignature === nextSignature) {
      return;
    }

    try {
      const existing = await fetchCohortToppersDoc();
      if (existing && serializeToppersSignature(existing.cohorts) === nextSignature) {
        lastSyncedSignature = nextSignature;
        return;
      }

      await setDoc(doc(db, 'settings', TOPPERS_SETTING_DOC_ID), computed);
      lastSyncedSignature = nextSignature;
      cachedToppersDoc = { data: computed, cachedAt: Date.now() };
    } catch (err) {
      console.warn('[topperService] Admin topper sync notice:', err);
    }
  },

  /**
   * Admin Results & Reports sync (0 extra exam/result queries):
   * When Admin opens a report whose cohort has a single conducted exam in that category
   * (e.g., 1 Midterm or 1 Quiz), updates that category in settings/cohortToppers immediately
   * if winners changed, without triggering extra collection scans.
   */
  async syncSingleExamCategoryFromAdminReport(params: {
    exams: Exam[];
    selectedExam: Exam | null;
    examResults: Result[];
  }): Promise<void> {
    const { exams, selectedExam, examResults } = params;
    if (!selectedExam || !selectedExam.batch || !selectedExam.semester) return;

    const category = classifyExamCategory(selectedExam);
    if (category !== 'quiz' && category !== 'midterm') return;

    const cohortKey = buildCohortTopperKey(selectedExam.batch, selectedExam.semester);
    if (!cohortKey) return;

    const cohortCategoryExams = exams.filter(
      (ex) =>
        ex.status !== 'draft' &&
        ex.status !== 'archived' &&
        !(ex as any).deleted &&
        !(ex as any).cancelled &&
        buildCohortTopperKey(ex.batch, ex.semester) === cohortKey &&
        classifyExamCategory(ex) === category
    );

    // Only safe to compute directly from single-exam results if this is the sole exam in its category
    if (cohortCategoryExams.length !== 1 || cohortCategoryExams[0].id !== selectedExam.id) {
      return;
    }

    const studentFatherNamesByUid = await resolveMissingWinnerFatherNames([selectedExam], examResults);
    const partialDoc = computeAllCohortToppers({
      exams: [selectedExam],
      results: examResults,
      studentFatherNamesByUid,
    });
    const partialRecord = partialDoc.cohorts[cohortKey];
    const updatedCategory =
      category === 'quiz' ? partialRecord?.quizTopper || null : partialRecord?.midtermTopper || null;

    try {
      const existing = (await fetchCohortToppersDoc()) || {
        cohorts: {},
        updatedAt: new Date().toISOString(),
      };
      const prevRecord: CohortTopperRecord = existing.cohorts[cohortKey] || {
        cohortKey,
        batch: selectedExam.batch.trim(),
        semester: selectedExam.semester.trim(),
        quizTopper: null,
        midtermTopper: null,
        updatedAt: partialDoc.updatedAt,
      };

      const nextRecord: CohortTopperRecord = {
        ...prevRecord,
        quizTopper: category === 'quiz' ? updatedCategory : prevRecord.quizTopper,
        midtermTopper: category === 'midterm' ? updatedCategory : prevRecord.midtermTopper,
        updatedAt: partialDoc.updatedAt,
      };

      const nextCohorts = {
        ...existing.cohorts,
        [cohortKey]: nextRecord,
      };
      if (!nextRecord.quizTopper && !nextRecord.midtermTopper) {
        delete nextCohorts[cohortKey];
      }

      const prevSig = serializeToppersSignature(existing.cohorts);
      const nextSig = serializeToppersSignature(nextCohorts);
      if (prevSig === nextSig) {
        return;
      }

      const nextDoc: CohortToppersDocument = {
        cohorts: nextCohorts,
        updatedAt: partialDoc.updatedAt,
      };
      await setDoc(doc(db, 'settings', TOPPERS_SETTING_DOC_ID), nextDoc);
      lastSyncedSignature = nextSig;
      cachedToppersDoc = { data: nextDoc, cachedAt: Date.now() };
    } catch (err) {
      console.warn('[topperService] Report topper sync notice:', err);
    }
  },
};

export default topperService;
