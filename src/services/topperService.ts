import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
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
const inFlightCohortSyncs = new Map<string, Promise<void>>();
const toppersListeners = new Set<() => void>();

export function clearToppersCache() {
  cachedToppersDoc = null;
  lastSyncedSignature = null;
  winnerFatherNameCache.clear();
}

export function subscribeToppersUpdate(listener: () => void): () => void {
  toppersListeners.add(listener);
  return () => {
    toppersListeners.delete(listener);
  };
}

function notifyToppersUpdated() {
  toppersListeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // Ignore UI subscriber callback errors
    }
  });
}

function compareCohortRecords(a: CohortTopperRecord, b: CohortTopperRecord): number {
  const numA = parseInt((a.batch || '').replace(/\D+/g, ''), 10) || 0;
  const numB = parseInt((b.batch || '').replace(/\D+/g, ''), 10) || 0;
  if (numA !== numB) return numB - numA;
  const semA = parseInt((a.semester || '').replace(/\D+/g, ''), 10) || 0;
  const semB = parseInt((b.semester || '').replace(/\D+/g, ''), 10) || 0;
  if (semA !== semB) return semA - semB;
  return (a.cohortKey || '').localeCompare(b.cohortKey || '');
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

async function fetchCohortToppersDoc(forceRefresh: boolean = false): Promise<CohortToppersDocument | null> {
  if (!forceRefresh && cachedToppersDoc && Date.now() - cachedToppersDoc.cachedAt < STUDENT_CACHE_TTL_MS) {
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
   * Teacher & Admin Portals read: reuses the SAME single cached settings/cohortToppers document
   * (0 additional reads) and returns all cohorts that currently have Quiz or Midterm toppers.
   */
  async getAllCohortToppers(forceRefresh: boolean = false): Promise<CohortTopperRecord[]> {
    const toppersDoc = await fetchCohortToppersDoc(forceRefresh);
    if (!toppersDoc?.cohorts) return [];

    return Object.values(toppersDoc.cohorts)
      .filter(
        (rec) =>
          Boolean(rec) &&
          ((rec.quizTopper?.winners?.length || 0) > 0 ||
            (rec.midtermTopper?.winners?.length || 0) > 0)
      )
      .sort(compareCohortRecords);
  },

  /**
   * Scoped automatic topper synchronization for a single (Batch, Semester) cohort.
   * Authorized for BOTH Admin and Teacher accounts under firestore.rules.
   * - Fetches only exams & results belonging to that cohort (never full-database scans).
   * - Preserves Policy A, Tie A, deduplication, and verified status filters.
   * - Merges ONLY cohorts[cohortKey] cleanly and skips setDoc if winners did not change.
   */
  async syncSingleCohortTopper(params: {
    batch?: string;
    semester?: string;
    forceRefreshDoc?: boolean;
  }): Promise<void> {
    const cleanBatch = (params.batch || '').trim();
    const cleanSemester = (params.semester || '').trim();
    const cohortKey = buildCohortTopperKey(cleanBatch, cleanSemester);
    if (!cohortKey) return;

    const existingFlight = inFlightCohortSyncs.get(cohortKey);
    if (existingFlight) {
      return existingFlight;
    }

    const syncPromise = (async () => {
      try {
        // 1. Load only exams matching this cohort (semester query with batch fallback)
        const examsCol = collection(db, 'exams');
        let exSnap = await getDocs(query(examsCol, where('semester', '==', cleanSemester)));
        if (exSnap.empty) {
          exSnap = await getDocs(query(examsCol, where('batch', '==', cleanBatch)));
        }

        const cohortExams = exSnap.docs
          .map((d) => ({ id: d.id, ...d.data() } as Exam))
          .filter((ex) => {
            if (buildCohortTopperKey(ex.batch, ex.semester) !== cohortKey) return false;
            const cat = classifyExamCategory(ex);
            return cat === 'quiz' || cat === 'midterm';
          });

        const examIds = Array.from(new Set(cohortExams.map((e) => e.id).filter(Boolean)));
        if (examIds.length === 0) return;

        // 2. Fetch results ONLY for this cohort's exam IDs (chunked by Firestore 30-item 'in' limit)
        const resultsCol = collection(db, 'results');
        const chunks: string[][] = [];
        for (let i = 0; i < examIds.length; i += 30) {
          chunks.push(examIds.slice(i, i + 30));
        }

        const resSnaps = await Promise.all(
          chunks.map((chunk) => getDocs(query(resultsCol, where('examId', 'in', chunk))))
        );
        const cohortResults: Result[] = [];
        resSnaps.forEach((snap) => {
          snap.docs.forEach((d) => cohortResults.push({ id: d.id, ...d.data() } as Result));
        });

        const studentFatherNamesByUid = await resolveMissingWinnerFatherNames(
          cohortExams,
          cohortResults
        );
        const computed = computeAllCohortToppers({
          exams: cohortExams,
          results: cohortResults,
          studentFatherNamesByUid,
        });

        const nextCohortRecord = computed.cohorts[cohortKey] || null;
        const existing = await fetchCohortToppersDoc(Boolean(params.forceRefreshDoc));
        const prevCohortRecord = existing?.cohorts?.[cohortKey] || null;

        const prevSlice: Record<string, CohortTopperRecord> = prevCohortRecord
          ? { [cohortKey]: prevCohortRecord }
          : {};
        const nextSlice: Record<string, CohortTopperRecord> = nextCohortRecord
          ? { [cohortKey]: nextCohortRecord }
          : {};

        if (serializeToppersSignature(prevSlice) === serializeToppersSignature(nextSlice)) {
          return;
        }

        if (!nextCohortRecord && !prevCohortRecord) {
          return;
        }

        const mergedCohorts: Record<string, CohortTopperRecord> = {
          ...(existing?.cohorts || {}),
        };
        if (nextCohortRecord) {
          mergedCohorts[cohortKey] = nextCohortRecord;
        } else {
          delete mergedCohorts[cohortKey];
        }

        await setDoc(
          doc(db, 'settings', TOPPERS_SETTING_DOC_ID),
          {
            cohorts: {
              [cohortKey]: nextCohortRecord,
            },
            updatedAt: computed.updatedAt,
          },
          { merge: true }
        );

        const nextDoc: CohortToppersDocument = {
          cohorts: mergedCohorts,
          updatedAt: computed.updatedAt,
        };
        cachedToppersDoc = { data: nextDoc, cachedAt: Date.now() };
        lastSyncedSignature = serializeToppersSignature(mergedCohorts);
        notifyToppersUpdated();
      } catch (err) {
        console.warn('[topperService] Scoped cohort topper sync notice:', err);
      } finally {
        inFlightCohortSyncs.delete(cohortKey);
      }
    })();

    inFlightCohortSyncs.set(cohortKey, syncPromise);
    return syncPromise;
  },

  /**
   * Admin Dashboard sync: recomputes Quiz & Midterm toppers from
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
      notifyToppersUpdated();
    } catch (err) {
      console.warn('[topperService] Admin topper sync notice:', err);
    }
  },

  /**
   * Report sync (Teacher & Admin, 0 extra exam/result queries when sole exam in cohort category):
   * - If the cohort has a single eligible exam in that category, uses the already-loaded
   *   report results directly (0 extra queries).
   * - If multiple quizzes/exams exist in that cohort category, safely calls syncSingleCohortTopper
   *   so other teachers' exams in the same cohort are always included accurately.
   */
  async syncSingleExamCategoryFromAdminReport(params: {
    exams: Exam[];
    selectedExam: Exam | null;
    examResults: Result[];
    userRole?: 'teacher' | 'admin';
  }): Promise<void> {
    const { exams, selectedExam, examResults, userRole = 'admin' } = params;
    if (!selectedExam || !selectedExam.batch || !selectedExam.semester) return;

    const category = classifyExamCategory(selectedExam);
    if (category !== 'quiz' && category !== 'midterm') return;

    const cohortKey = buildCohortTopperKey(selectedExam.batch, selectedExam.semester);
    if (!cohortKey) return;

    // For teachers (whose exams list excludes other faculty's quizzes) or multi-exam cohorts,
    // use scoped cohort sync so Policy A totals always include every eligible exam in the cohort.
    if (userRole !== 'admin') {
      await this.syncSingleCohortTopper({
        batch: selectedExam.batch,
        semester: selectedExam.semester,
      });
      return;
    }

    const cohortCategoryExams = exams.filter(
      (ex) =>
        ex.status !== 'draft' &&
        ex.status !== 'archived' &&
        !(ex as any).deleted &&
        !(ex as any).cancelled &&
        buildCohortTopperKey(ex.batch, ex.semester) === cohortKey &&
        classifyExamCategory(ex) === category
    );

    if (cohortCategoryExams.length !== 1 || cohortCategoryExams[0].id !== selectedExam.id) {
      await this.syncSingleCohortTopper({
        batch: selectedExam.batch,
        semester: selectedExam.semester,
      });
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

      await setDoc(
        doc(db, 'settings', TOPPERS_SETTING_DOC_ID),
        {
          cohorts: {
            [cohortKey]: nextRecord.quizTopper || nextRecord.midtermTopper ? nextRecord : null,
          },
          updatedAt: partialDoc.updatedAt,
        },
        { merge: true }
      );
      lastSyncedSignature = nextSig;
      cachedToppersDoc = {
        data: { cohorts: nextCohorts, updatedAt: partialDoc.updatedAt },
        cachedAt: Date.now(),
      };
      notifyToppersUpdated();
    } catch (err) {
      console.warn('[topperService] Report topper sync notice:', err);
    }
  },
};

export default topperService;
