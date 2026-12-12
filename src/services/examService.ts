import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  collection,
  query,
  where,
  getDocs,
  orderBy,
  limit,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase/firestore';
import type { Exam } from '../types/exam';
import { clearAdminDashboardStatsCache, clearStorageMetricsCache } from './adminService';

let inFlightRecentExamsPromise: Promise<Exam[]> | null = null;
let inFlightAllExamsPromise: Promise<Exam[]> | null = null;
let cachedAllExams: { list: Exam[]; cachedAt: number } | null = null;

export function clearAllExamsCache() {
  cachedAllExams = null;
}

function sortExamsNewestFirst(exams: Exam[]): Exam[] {
  return exams.sort((a, b) => {
    const parseTime = (val: any) => {
      if (!val) return 0;
      if (typeof val === 'number') return val;
      if (typeof val?.toMillis === 'function') return val.toMillis();
      if (typeof val?.toDate === 'function') return val.toDate().getTime();
      const d = new Date(val).getTime();
      return isNaN(d) ? 0 : d;
    };
    const timeA = parseTime(a.createdAt || a.updatedAt || a.startAt);
    const timeB = parseTime(b.createdAt || b.updatedAt || b.startAt);
    return timeB - timeA;
  });
}

export const examService = {
  /**
   * Retrieves an exam by ID.
   */
  async getExamById(examId: string): Promise<Exam | null> {
    const docRef = doc(db, 'exams', examId);
    const snapshot = await getDoc(docRef);
    if (!snapshot.exists()) {
      return null;
    }
    return { id: snapshot.id, ...snapshot.data() } as Exam;
  },

  /**
   * Retrieves the most recent N exams across the institution for overview cards/tables.
   * Utilizes limit() to avoid scanning the entire examination registry.
   * Includes in-flight deduplication.
   */
  async getRecentExams(limitCount: number = 4): Promise<Exam[]> {
    if (inFlightRecentExamsPromise) {
      return inFlightRecentExamsPromise;
    }

    inFlightRecentExamsPromise = (async () => {
      try {
        const examsCol = collection(db, 'exams');
        try {
          const q = query(examsCol, orderBy('createdAt', 'desc'), limit(limitCount));
          const snapshot = await getDocs(q);
          const list = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Exam));
          if (list.length > 0) {
            return sortExamsNewestFirst(list);
          }
        } catch (orderErr) {
          console.warn('[getRecentExams] Direct orderBy fallback:', orderErr);
        }

        // Fallback with simple limit if index or createdAt field is pending
        const qFallback = query(examsCol, limit(limitCount));
        const fbSnap = await getDocs(qFallback);
        const fbList = fbSnap.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Exam));
        return sortExamsNewestFirst(fbList);
      } finally {
        inFlightRecentExamsPromise = null;
      }
    })();

    return inFlightRecentExamsPromise;
  },

  /**
   * Retrieves all exams across the institution, sorted newest first.
   * Preserves complete examination registry functionality.
   * Includes in-flight deduplication and safe 3-minute memory caching.
   */
  async getAllExams(forceRefresh: boolean = false): Promise<Exam[]> {
    if (!forceRefresh && cachedAllExams && Date.now() - cachedAllExams.cachedAt < 3 * 60 * 1000) {
      return cachedAllExams.list;
    }
    if (inFlightAllExamsPromise) {
      return inFlightAllExamsPromise;
    }

    inFlightAllExamsPromise = (async () => {
      try {
        const examsCol = collection(db, 'exams');
        const snapshot = await getDocs(examsCol);
        const list = sortExamsNewestFirst(
          snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Exam))
        );
        cachedAllExams = { list, cachedAt: Date.now() };
        return list;
      } finally {
        inFlightAllExamsPromise = null;
      }
    })();

    return inFlightAllExamsPromise;
  },

  /**
   * Retrieves exams created by a specific teacher, sorted newest first.
   * If Dr. Tariq or demo faculty, also safely includes initial seeded exams authored by 'teacher-1'.
   */
  async getExamsByTeacher(teacherId: string, email?: string): Promise<Exam[]> {
    const examsCol = collection(db, 'exams');
    const q = query(examsCol, where('teacherId', '==', teacherId));
    const snapshot = await getDocs(q);
    const exams = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Exam));

    if (email === 'dr.tariq@royalcollege.edu.pk' || teacherId === 'teacher-1') {
      if (teacherId !== 'teacher-1') {
        try {
          const qSeeded = query(examsCol, where('teacherId', '==', 'teacher-1'));
          const seededSnap = await getDocs(qSeeded);
          const seededExams = seededSnap.docs
            .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Exam))
            .filter((se) => !exams.some((e) => e.id === se.id));
          return sortExamsNewestFirst([...exams, ...seededExams]);
        } catch (seededErr) {
          console.warn('Seeded exams retrieval note:', seededErr);
        }
      }
    }
    return sortExamsNewestFirst(exams);
  },

  /**
   * Retrieves exams for a specific program and semester, sorted newest first.
   */
  async getExamsByProgramAndSemester(program: string, semester: string): Promise<Exam[]> {
    const examsCol = collection(db, 'exams');
    const q = query(
      examsCol,
      where('program', '==', program),
      where('semester', '==', semester)
    );
    const snapshot = await getDocs(q);
    const list = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() } as Exam));
    return sortExamsNewestFirst(list);
  },

  /**
   * Creates a new exam document.
   */
  async createExam(examData: Omit<Exam, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): Promise<string> {
    const examsCol = collection(db, 'exams');
    const examRef = examData.id ? doc(db, 'exams', examData.id) : doc(examsCol);
    
    await setDoc(examRef, {
      ...examData,
      id: examRef.id,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    clearAllExamsCache();
    clearAdminDashboardStatsCache();
    clearStorageMetricsCache();

    return examRef.id;
  },

  /**
   * Updates an existing exam document.
   */
  async updateExam(examId: string, data: Partial<Omit<Exam, 'id' | 'createdAt'>>): Promise<void> {
    const examRef = doc(db, 'exams', examId);
    await updateDoc(examRef, {
      ...data,
      updatedAt: serverTimestamp(),
    });

    clearAllExamsCache();
    clearAdminDashboardStatsCache();
    clearStorageMetricsCache();
  },

  /**
   * Permanently deletes an exam and cascades across all associated collections:
   * 1. Master questions in questions collection where examId == examId
   * 2. Written questions in writtenQuestions collection where examId == examId
   * 3. Candidate assignments where examId == examId
   * 4. Candidate results where examId == examId
   * 5. Secret exam codes in examSecrets/{examId}
   * 6. Secret code hashes in examCodeHashes/{examId}
   * 7. Parent exam document in exams/{examId}
   */
  async deleteExamPermanently(examId: string): Promise<void> {
    if (!examId) return;

    // Fetch related documents across all collections in parallel
    const [qSnap, wqSnap, assignSnap, resSnap] = await Promise.all([
      getDocs(query(collection(db, 'questions'), where('examId', '==', examId))),
      getDocs(query(collection(db, 'writtenQuestions'), where('examId', '==', examId))),
      getDocs(query(collection(db, 'assignments'), where('examId', '==', examId))),
      getDocs(query(collection(db, 'results'), where('examId', '==', examId))),
    ]);

    const examRef = doc(db, 'exams', examId);
    const secretRef = doc(db, 'examSecrets', examId);
    const hashRef = doc(db, 'examCodeHashes', examId);

    const allRefs = [
      ...qSnap.docs.map((d) => d.ref),
      ...wqSnap.docs.map((d) => d.ref),
      ...assignSnap.docs.map((d) => d.ref),
      ...resSnap.docs.map((d) => d.ref),
      secretRef,
      hashRef,
      examRef,
    ];

    const BATCH_LIMIT = 250;
    for (let i = 0; i < allRefs.length; i += BATCH_LIMIT) {
      const batch = writeBatch(db);
      const chunk = allRefs.slice(i, i + BATCH_LIMIT);
      chunk.forEach((ref) => batch.delete(ref));
      await batch.commit();
    }

    clearAllExamsCache();
    clearAdminDashboardStatsCache();
    clearStorageMetricsCache();
  },

  /**
   * Deletes an exam document (cascades permanently to avoid orphaned questions/records).
   */
  async deleteExam(examId: string): Promise<void> {
    await this.deleteExamPermanently(examId);
  },
};

export default examService;
