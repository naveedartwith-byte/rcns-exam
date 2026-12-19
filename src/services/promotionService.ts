import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase/firestore';
import { clearStudentProfilesCache, studentService } from './studentService';
import {
  canAccessAdminSemesterPromotion,
  parseSemesterNumber,
  validateSemesterTransition,
} from '../utils/promotion';
import { normalizeCohortToken } from '../utils/resultReconciliation';
import type { StudentProfile } from '../types/student';
import type {
  PromotionExecutionResult,
  PromotionHistoryRecord,
  PromotionType,
} from '../types/promotion';
import type { UserRole } from '../types/user';

let cachedPromotionHistory: { list: PromotionHistoryRecord[]; cachedAt: number } | null = null;
let inFlightPromotionHistory: Promise<PromotionHistoryRecord[]> | null = null;

export function clearPromotionHistoryCache(): void {
  cachedPromotionHistory = null;
}

function parseTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.toDate === 'function') return val.toDate().getTime();
  const parsed = new Date(val).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

export const promotionService = {
  /**
   * Executes Admin-only individual or bulk student semester promotion.
   * - Updates ONLY students/{uid}.semester & updatedAt (preserves Auth UID, credentials,
   *   KMU registration #, batch, and all historical results/assignments untouched).
   * - Atomically records each individual promotion inside promotionHistory/{id} within
   *   chunked Firestore writeBatch commits (max 200 students = 400 writes per batch).
   * - Verifies live student cohort state to prevent duplicate/stale promotions.
   */
  async promoteStudents(params: {
    selectedStudents: StudentProfile[];
    sourceBatch: string;
    sourceSemester: string;
    destinationSemester: string;
    adminUid: string;
    adminName?: string;
    adminRole: UserRole | null | undefined;
  }): Promise<PromotionExecutionResult> {
    const {
      selectedStudents,
      sourceBatch,
      sourceSemester,
      destinationSemester,
      adminUid,
      adminName,
      adminRole,
    } = params;

    if (!adminUid || !canAccessAdminSemesterPromotion(adminRole)) {
      throw new Error('Unauthorized: Only System Administrators can promote students.');
    }

    const cleanBatch = (sourceBatch || '').trim();
    const cleanSourceSem = (sourceSemester || '').trim();
    if (!cleanBatch || !cleanSourceSem) {
      throw new Error('Source Batch and Current Semester are required.');
    }

    const transition = validateSemesterTransition(cleanSourceSem, destinationSemester);
    if (!transition.valid || !transition.normalizedDestination || !transition.fromNumber || !transition.toNumber) {
      throw new Error(transition.error || 'Invalid semester transition.');
    }

    const uniqueByUid = new Map<string, StudentProfile>();
    for (const st of selectedStudents || []) {
      if (st?.uid && !uniqueByUid.has(st.uid)) {
        uniqueByUid.set(st.uid, st);
      }
    }

    const requestedList = Array.from(uniqueByUid.values());
    if (requestedList.length === 0) {
      throw new Error('Please select at least one eligible student to promote.');
    }

    const promotionType: PromotionType = requestedList.length === 1 ? 'individual' : 'bulk';
    const promotionBatchId = `promo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const destSem = transition.normalizedDestination;
    const normSourceBatch = normalizeCohortToken(cleanBatch);

    // Verify against fresh cohort data in Firestore (1 cohort query) to block duplicate promotions
    const liveCohortStudents = await studentService.getStudentsByBatchAndSemester(
      cleanBatch,
      cleanSourceSem,
      true
    );
    const liveByUid = new Map(liveCohortStudents.map((s) => [s.uid, s]));

    const eligibleStudents: StudentProfile[] = [];
    const skippedReasons: Array<{ uid: string; studentName: string; reason: string }> = [];

    for (const candidate of requestedList) {
      const live = liveByUid.get(candidate.uid);
      if (!live) {
        skippedReasons.push({
          uid: candidate.uid,
          studentName: candidate.name || 'Student Candidate',
          reason: `Student is no longer in ${cleanBatch} (${cleanSourceSem}) and may already have been promoted.`,
        });
        continue;
      }

      if (normalizeCohortToken(live.batch) !== normSourceBatch) {
        skippedReasons.push({
          uid: live.uid,
          studentName: live.name || 'Student Candidate',
          reason: 'Student batch does not match the selected source batch.',
        });
        continue;
      }

      const liveSemNum = parseSemesterNumber(live.semester);
      if (liveSemNum !== transition.fromNumber) {
        skippedReasons.push({
          uid: live.uid,
          studentName: live.name || 'Student Candidate',
          reason: `Current semester (${live.semester}) already differs from ${cleanSourceSem}.`,
        });
        continue;
      }

      eligibleStudents.push(live);
    }

    const promotedUids: string[] = [];
    const failedReasons: Array<{ uid: string; studentName: string; reason: string }> = [];
    const historyRecords: PromotionHistoryRecord[] = [];

    // Atomic chunks of 200 students (400 writes: 200 student updates + 200 history creates < 500 limit)
    const CHUNK_SIZE = 200;
    const batchSlug = cleanBatch.toLowerCase().replace(/[^a-z0-9]+/g, '_');

    for (let i = 0; i < eligibleStudents.length; i += CHUNK_SIZE) {
      const chunk = eligibleStudents.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      const chunkHistory: PromotionHistoryRecord[] = [];
      const nowIso = new Date().toISOString();

      for (const student of chunk) {
        const studentRef = doc(db, 'students', student.uid);
        // Update ONLY semester & updatedAt; preserve all other student fields & historical records
        batch.update(studentRef, {
          semester: destSem,
          updatedAt: serverTimestamp(),
        });

        const recordId = `${batchSlug}_s${transition.fromNumber}_s${transition.toNumber}_${student.uid}_${Date.now()}`;
        const historyRef = doc(db, 'promotionHistory', recordId);
        const recordPayload: PromotionHistoryRecord = {
          id: recordId,
          studentUid: student.uid,
          studentName: (student.name || '').trim() || 'Student Candidate',
          fatherName: (student.fatherName || '').trim() || '',
          kmuRegistrationNo: (student.kmuRegistrationNo || '').trim() || 'N/A',
          previousBatch: (student.batch || cleanBatch).trim(),
          previousSemester: (student.semester || cleanSourceSem).trim(),
          newBatch: (student.batch || cleanBatch).trim(),
          newSemester: destSem,
          promotedAt: nowIso,
          promotedByAdminUid: adminUid,
          promotedByAdminName: (adminName || 'Administrator').trim(),
          promotionType,
          promotionBatchId,
        };

        batch.set(historyRef, {
          ...recordPayload,
          promotedAt: serverTimestamp(),
        });
        chunkHistory.push(recordPayload);
      }

      try {
        await batch.commit();
        chunk.forEach((s) => promotedUids.push(s.uid));
        historyRecords.push(...chunkHistory);
      } catch (err: any) {
        const msg =
          err?.code === 'permission-denied'
            ? 'Firestore security rules denied this promotion (Admin permission required).'
            : err?.message || 'Batch commit failed.';
        chunk.forEach((s) => {
          failedReasons.push({
            uid: s.uid,
            studentName: s.name || 'Student Candidate',
            reason: msg,
          });
        });
      }
    }

    if (promotedUids.length > 0) {
      clearStudentProfilesCache();
      clearPromotionHistoryCache();
    }

    return {
      promotionBatchId,
      promotionType,
      promotedCount: promotedUids.length,
      skippedCount: skippedReasons.length,
      failedCount: failedReasons.length,
      promotedUids,
      skippedReasons,
      failedReasons,
      historyRecords,
    };
  },

  /**
   * Loads recent Admin-only promotion audit records (capped at 150 docs, cached 3m).
   */
  async getPromotionHistory(
    adminRole: UserRole | null | undefined,
    forceRefresh: boolean = false
  ): Promise<PromotionHistoryRecord[]> {
    if (!canAccessAdminSemesterPromotion(adminRole)) {
      throw new Error('Unauthorized: Promotion history is restricted to Administrators.');
    }

    if (
      !forceRefresh &&
      cachedPromotionHistory &&
      Date.now() - cachedPromotionHistory.cachedAt < 3 * 60 * 1000
    ) {
      return cachedPromotionHistory.list;
    }

    if (inFlightPromotionHistory) {
      return inFlightPromotionHistory;
    }

    inFlightPromotionHistory = (async () => {
      try {
        const histCol = collection(db, 'promotionHistory');
        let snap;
        try {
          snap = await getDocs(query(histCol, orderBy('promotedAt', 'desc'), limit(150)));
        } catch {
          snap = await getDocs(query(histCol, limit(150)));
        }

        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as PromotionHistoryRecord))
          .sort((a, b) => parseTimestampMs(b.promotedAt) - parseTimestampMs(a.promotedAt));

        cachedPromotionHistory = { list, cachedAt: Date.now() };
        return list;
      } finally {
        inFlightPromotionHistory = null;
      }
    })();

    return inFlightPromotionHistory;
  },
};

export default promotionService;
