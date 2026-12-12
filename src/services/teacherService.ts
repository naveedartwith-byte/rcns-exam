import {
  doc,
  getDoc,
  updateDoc,
  collection,
  getDocs,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase/firestore';
import type { TeacherProfile } from '../types/teacher';

let cachedAllTeachers: { list: TeacherProfile[]; cachedAt: number } | null = null;
let inFlightAllTeachersPromise: Promise<TeacherProfile[]> | null = null;

export function clearAllTeachersCache() {
  cachedAllTeachers = null;
}

export const teacherService = {
  /**
   * Retrieves a teacher's profile by UID.
   */
  async getTeacherProfile(uid: string): Promise<TeacherProfile | null> {
    const docRef = doc(db, 'teachers', uid);
    const snapshot = await getDoc(docRef);
    if (!snapshot.exists()) {
      return null;
    }
    return snapshot.data() as TeacherProfile;
  },

  /**
   * Updates teacher profile details.
   */
  async updateTeacherProfile(
    uid: string,
    data: Partial<Omit<TeacherProfile, 'uid' | 'role' | 'createdAt'>>
  ): Promise<void> {
    const docRef = doc(db, 'teachers', uid);
    await updateDoc(docRef, {
      ...data,
      updatedAt: serverTimestamp(),
    });
    clearAllTeachersCache();
  },

  /**
   * Retrieves all teacher profiles with in-flight deduplication and safe 3-minute memory caching.
   */
  async getAllTeachers(forceRefresh: boolean = false): Promise<TeacherProfile[]> {
    if (!forceRefresh && cachedAllTeachers && Date.now() - cachedAllTeachers.cachedAt < 3 * 60 * 1000) {
      return cachedAllTeachers.list;
    }
    if (inFlightAllTeachersPromise) {
      return inFlightAllTeachersPromise;
    }

    inFlightAllTeachersPromise = (async () => {
      try {
        const teachersCol = collection(db, 'teachers');
        const snapshot = await getDocs(teachersCol);
        const list = snapshot.docs.map((docSnap) => {
          const data = docSnap.data() as TeacherProfile;
          return { ...data, uid: data.uid || docSnap.id };
        });
        cachedAllTeachers = { list, cachedAt: Date.now() };
        return list;
      } finally {
        inFlightAllTeachersPromise = null;
      }
    })();

    return inFlightAllTeachersPromise;
  },

  /**
   * Permanently deletes a faculty member record from teachers and users collections.
   * Safeguards against deleting Super Administrator accounts.
   */
  async deleteTeacherPermanently(teacherUid: string, email?: string): Promise<void> {
    if (!teacherUid) {
      throw new Error('Valid faculty UID is required for deletion.');
    }

    const normalizedEmail = (email || '').trim().toLowerCase();
    if (
      normalizedEmail === 'naveedartwith@gmail.com' ||
      normalizedEmail === 'admin@royalcollege.edu.pk' ||
      normalizedEmail.startsWith('admin@')
    ) {
      throw new Error('Security Notice: The institutional Super Administrator account is protected and cannot be deleted.');
    }

    const teacherRef = doc(db, 'teachers', teacherUid);
    const userRef = doc(db, 'users', teacherUid);

    const batch = writeBatch(db);
    batch.delete(teacherRef);
    batch.delete(userRef);
    await batch.commit();
    clearAllTeachersCache();
  },
};

export default teacherService;
