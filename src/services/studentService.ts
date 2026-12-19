import { clearAdminDashboardStatsCache, clearStorageMetricsCache } from './adminService';

// In-memory cache for student profiles to drastically reduce repeated Firestore reads
let cachedAllStudents: { list: StudentProfile[]; cachedAt: number } | null = null;
const cachedCohortStudents = new Map<string, { list: StudentProfile[]; cachedAt: number }>();
let cachedTotalStudentsCount: { count: number; cachedAt: number } | null = null;
let inFlightAllStudentsPromise: Promise<StudentProfile[]> | null = null;
const inFlightCohortPromises = new Map<string, Promise<StudentProfile[]>>();
let inFlightTotalCountPromise: Promise<number> | null = null;

export function clearStudentProfilesCache() {
  cachedAllStudents = null;
  cachedCohortStudents.clear();
  cachedTotalStudentsCount = null;
  clearAdminDashboardStatsCache();
  clearStorageMetricsCache();
}

import {
  doc,
  getDoc,
  updateDoc,
  collection,
  query,
  where,
  getDocs,
  getCountFromServer,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword, deleteUser } from 'firebase/auth';
import { firebaseConfig } from '../firebase/config';
import { db } from '../firebase/firestore';
import type { StudentProfile } from '../types/student';
import {
  normalizeKmuRegistration,
  generateKmuLookupCandidates,
  generateKmuEmail,
  sortStudentsByKmuRegistration,
} from '../utils/kmuRegistration';
import { normalizeCohortToken } from '../utils/resultReconciliation';

export const studentService = {
  /**
   * Retrieves a student's profile by UID.
   */
  async getStudentProfile(uid: string): Promise<StudentProfile | null> {
    const docRef = doc(db, 'students', uid);
    const snapshot = await getDoc(docRef);
    if (!snapshot.exists()) {
      return null;
    }
    return snapshot.data() as StudentProfile;
  },

  /**
   * Checks if a KMU registration number is already registered.
   */
  async isKmuNumberAvailable(kmuRegistrationNo: string): Promise<boolean> {
    const normalized = normalizeKmuRegistration(kmuRegistrationNo);
    const docRef = doc(db, 'kmuRegistrations', normalized);
    const snapshot = await getDoc(docRef);
    return !snapshot.exists();
  },

  /**
   * Updates student profile fields (excluding immutable keys like uid/role).
   */
  async updateStudentProfile(
    uid: string,
    data: Partial<Omit<StudentProfile, 'uid' | 'role' | 'createdAt'>>
  ): Promise<void> {
    const studentRef = doc(db, 'students', uid);
    await updateDoc(studentRef, {
      ...data,
      updatedAt: serverTimestamp(),
    });
    clearStudentProfilesCache();
  },

  /**
   * Authoritative admin update for student record across all relational collections:
   * 1. students/{uid} (name, fatherName, kmuRegistrationNo, program, department, batch, semester, phone, address)
   * 2. users/{uid} (name, updatedAt)
   * 3. kmuRegistrations (if kmuRegistrationNo changed: delete old doc and create new doc)
   * 4. Cascade updates studentName and kmuRegistrationNo in assignments & results
   */
  async updateStudentByAdmin(
    uid: string,
    previousStudent: StudentProfile,
    updatedData: {
      name: string;
      fatherName?: string;
      email?: string;
      kmuRegistrationNo: string;
      program?: string;
      department?: string;
      batch?: string;
      semester?: string;
      phone?: string;
      address?: string;
    }
  ): Promise<void> {
    const studentRef = doc(db, 'students', uid);
    const userRef = doc(db, 'users', uid);

    // 1. Resolve student email reliably from data, previous profile, or Firestore
    let studentEmail = (updatedData.email || previousStudent.email || '').trim();
    if (!studentEmail) {
      try {
        const userSnap = await getDoc(userRef);
        if (userSnap.exists() && userSnap.data()?.email) {
          studentEmail = userSnap.data().email.trim();
        }
      } catch (err) {
        console.warn('User email recovery warning:', err);
      }
    }
    if (!studentEmail) {
      try {
        const studentSnap = await getDoc(studentRef);
        if (studentSnap.exists() && studentSnap.data()?.email) {
          studentEmail = studentSnap.data().email.trim();
        }
      } catch (err) {
        console.warn('Student email recovery warning:', err);
      }
    }

    const oldKmu = previousStudent.kmuRegistrationNo?.trim() || '';
    const newKmu = updatedData.kmuRegistrationNo?.trim() || '';
    const oldNorm = oldKmu ? normalizeKmuRegistration(oldKmu) : '';
    const newNorm = newKmu ? normalizeKmuRegistration(newKmu) : '';
    const isKmuChanged = Boolean(newNorm && oldNorm !== newNorm);
    const isNameChanged = updatedData.name.trim() !== (previousStudent.name || '').trim();

    // 2. If KMU changed, check availability of new KMU number
    if (newNorm && isKmuChanged) {
      const checkSnap = await getDoc(doc(db, 'kmuRegistrations', newNorm));
      if (checkSnap.exists()) {
        const ownerUid = checkSnap.data()?.uid;
        if (ownerUid && ownerUid !== uid) {
          throw new Error(`KMU Registration Number "${newKmu}" is already assigned to another candidate.`);
        }
      }
    }

    // 3. Prepare batch write with safe merge so missing documents never cause rejection
    const batch = writeBatch(db);

    batch.set(
      studentRef,
      {
        name: updatedData.name.trim(),
        fatherName: (updatedData.fatherName || '').trim(),
        kmuRegistrationNo: newKmu,
        ...(studentEmail ? { email: studentEmail } : {}),
        ...(updatedData.program ? { program: updatedData.program } : {}),
        ...(updatedData.department ? { department: updatedData.department } : {}),
        ...(updatedData.batch ? { batch: updatedData.batch } : {}),
        ...(updatedData.semester ? { semester: updatedData.semester } : {}),
        phone: (updatedData.phone || '').trim(),
        address: (updatedData.address || '').trim(),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    batch.set(
      userRef,
      {
        uid,
        role: 'student',
        name: updatedData.name.trim(),
        kmuRegistrationNo: newKmu,
        ...(studentEmail ? { email: studentEmail } : {}),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    // 4. Update kmuRegistrations collection with all lookup candidates
    if (oldKmu && isKmuChanged) {
      const oldKeys = generateKmuLookupCandidates(oldKmu);
      oldKeys.forEach((key) => {
        batch.delete(doc(db, 'kmuRegistrations', key));
      });
    }

    if (newKmu) {
      const newKeys = generateKmuLookupCandidates(newKmu);
      newKeys.forEach((key) => {
        batch.set(
          doc(db, 'kmuRegistrations', key),
          {
            uid,
            email: studentEmail,
            kmuRegistrationNo: newKmu,
            normalizedRegistrationNo: newNorm,
            registeredAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      });
    }

    await batch.commit();

    // 4. Cascade updates to candidate's existing assignments and results if name or KMU changed
    if (isNameChanged || isKmuChanged) {
      try {
        const [assignSnap, resultsSnap] = await Promise.all([
          getDocs(query(collection(db, 'assignments'), where('studentId', '==', uid))),
          getDocs(query(collection(db, 'results'), where('studentId', '==', uid))),
        ]);

        const cascadeDocs = [
          ...assignSnap.docs.map((d) => d.ref),
          ...resultsSnap.docs.map((d) => d.ref),
        ];

        const BATCH_LIMIT = 250;
        for (let i = 0; i < cascadeDocs.length; i += BATCH_LIMIT) {
          const cascadeBatch = writeBatch(db);
          const chunk = cascadeDocs.slice(i, i + BATCH_LIMIT);
          chunk.forEach((ref) => {
            cascadeBatch.update(ref, {
              ...(isNameChanged ? { studentName: updatedData.name.trim() } : {}),
              ...(isKmuChanged ? { kmuRegistrationNo: newKmu } : {}),
              updatedAt: serverTimestamp(),
            });
          });
          await cascadeBatch.commit();
        }
      } catch (cascadeErr) {
        console.warn('Non-critical cascade update warning:', cascadeErr);
      }
    }

    clearStudentProfilesCache();
  },

  /**
   * Retrieves the authoritative total count of enrolled students using Firestore aggregation.
   * Costs exactly 1 read per 1,000 index items instead of scanning all documents.
   * Includes in-flight deduplication and safe 5-minute memory caching.
   */
  async getTotalStudentsCount(forceRefresh: boolean = false): Promise<number> {
    if (!forceRefresh && cachedTotalStudentsCount && Date.now() - cachedTotalStudentsCount.cachedAt < 5 * 60 * 1000) {
      return cachedTotalStudentsCount.count;
    }
    if (inFlightTotalCountPromise) {
      return inFlightTotalCountPromise;
    }
    inFlightTotalCountPromise = (async () => {
      try {
        const snap = await getCountFromServer(collection(db, 'students'));
        const count = snap.data().count;
        cachedTotalStudentsCount = { count, cachedAt: Date.now() };
        return count;
      } finally {
        inFlightTotalCountPromise = null;
      }
    })();
    return inFlightTotalCountPromise;
  },

  /**
   * Retrieves all student profiles in the institution.
   * Includes in-flight deduplication and safe 5-minute memory caching.
   */
  async getAllStudents(forceRefresh: boolean = false): Promise<StudentProfile[]> {
    if (!forceRefresh && cachedAllStudents && Date.now() - cachedAllStudents.cachedAt < 5 * 60 * 1000) {
      return cachedAllStudents.list;
    }
    if (inFlightAllStudentsPromise) {
      return inFlightAllStudentsPromise;
    }
    inFlightAllStudentsPromise = (async () => {
      try {
        const studentsCol = collection(db, 'students');
        const snapshot = await getDocs(studentsCol);
        const list = sortStudentsByKmuRegistration(
          snapshot.docs.map((docSnap) => docSnap.data() as StudentProfile)
        );
        cachedAllStudents = { list, cachedAt: Date.now() };
        return list;
      } finally {
        inFlightAllStudentsPromise = null;
      }
    })();
    return inFlightAllStudentsPromise;
  },

  /**
   * Retrieves students belonging to a specific program and semester.
   */
  async getStudentsByProgramAndSemester(program: string, semester: string): Promise<StudentProfile[]> {
    const studentsCol = collection(db, 'students');
    const q = query(
      studentsCol,
      where('program', '==', program),
      where('semester', '==', semester)
    );
    const snapshot = await getDocs(q);
    return sortStudentsByKmuRegistration(
      snapshot.docs.map((docSnap) => docSnap.data() as StudentProfile)
    );
  },

  /**
   * Retrieves all registered students matching a specific Batch and Semester
   * using targeted single-field Firestore queries and 3-minute cohort caching
   * to avoid full-collection scans.
   */
  async getStudentsByBatchAndSemester(
    batch: string,
    semester: string,
    forceRefresh: boolean = false
  ): Promise<StudentProfile[]> {
    const cleanBatch = (batch || '').trim();
    const cleanSemester = (semester || '').trim();
    if (!cleanBatch || !cleanSemester) return [];

    const normBatch = normalizeCohortToken(cleanBatch);
    const normSem = normalizeCohortToken(cleanSemester);
    const cacheKey = `${normBatch}__${normSem}`;

    // Reuse in-memory all-students cache if fresh (0 Firestore reads)
    if (!forceRefresh && cachedAllStudents && Date.now() - cachedAllStudents.cachedAt < 5 * 60 * 1000) {
      return sortStudentsByKmuRegistration(
        cachedAllStudents.list.filter(
          (s) =>
            normalizeCohortToken(s.batch) === normBatch &&
            normalizeCohortToken(s.semester) === normSem
        )
      );
    }

    const cachedCohort = cachedCohortStudents.get(cacheKey);
    if (!forceRefresh && cachedCohort && Date.now() - cachedCohort.cachedAt < 3 * 60 * 1000) {
      return cachedCohort.list;
    }

    const inFlight = inFlightCohortPromises.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const promise = (async () => {
      try {
        const studentsCol = collection(db, 'students');
        let list: StudentProfile[] = [];

        // Query by batch first (single-field index, avoids reading other batches)
        const batchSnap = await getDocs(query(studentsCol, where('batch', '==', cleanBatch)));
        if (!batchSnap.empty) {
          list = batchSnap.docs
            .map((d) => d.data() as StudentProfile)
            .filter((s) => normalizeCohortToken(s.semester) === normSem);
        } else {
          // Fallback if batch string uses a formatting variant (e.g., "15th Batch" vs "Batch 15th")
          const semSnap = await getDocs(query(studentsCol, where('semester', '==', cleanSemester)));
          list = semSnap.docs
            .map((d) => d.data() as StudentProfile)
            .filter((s) => normalizeCohortToken(s.batch) === normBatch);
        }

        const sorted = sortStudentsByKmuRegistration(list);
        cachedCohortStudents.set(cacheKey, { list: sorted, cachedAt: Date.now() });
        return sorted;
      } finally {
        inFlightCohortPromises.delete(cacheKey);
      }
    })();

    inFlightCohortPromises.set(cacheKey, promise);
    return promise;
  },

  /**
   * Permanently deletes a student record across all institutional collections:
   * 1. students/{uid}
   * 2. users/{uid}
   * 3. kmuRegistrations/{normalizedKmu}
   * 4. Cascade deletes candidate assignments (assignments where studentId == uid)
   * 5. Cascade deletes candidate results (results where studentId == uid)
   */
  async deleteStudentPermanently(student: StudentProfile): Promise<void> {
    if (!student || !student.uid) {
      throw new Error('Valid student profile is required for permanent deletion.');
    }

    const { uid, kmuRegistrationNo } = student;

    // 1. References for direct profile and identity documents
    const studentRef = doc(db, 'students', uid);
    const userRef = doc(db, 'users', uid);

    // 2. Comprehensive KMU registry cleanup (all candidate lookup variations)
    const candidateKeys = kmuRegistrationNo ? generateKmuLookupCandidates(kmuRegistrationNo) : [];
    const candidateDocRefs = candidateKeys.map((key) => doc(db, 'kmuRegistrations', key));

    // 3. Query candidate assignments, results, and KMU registry docs by UID
    const [assignSnap, resultsSnap, kmuByUidSnap] = await Promise.all([
      getDocs(query(collection(db, 'assignments'), where('studentId', '==', uid))),
      getDocs(query(collection(db, 'results'), where('studentId', '==', uid))),
      getDocs(query(collection(db, 'kmuRegistrations'), where('uid', '==', uid))).catch(() => null),
    ]);

    // Use a Map by document path to prevent duplicate DocumentReference entries in atomic batch
    const docRefMap = new Map<string, any>();
    const addRef = (ref: any) => {
      if (ref && ref.path) docRefMap.set(ref.path, ref);
    };

    addRef(studentRef);
    addRef(userRef);
    candidateDocRefs.forEach(addRef);
    if (kmuByUidSnap) kmuByUidSnap.docs.forEach((d) => addRef(d.ref));
    assignSnap.docs.forEach((d) => addRef(d.ref));
    resultsSnap.docs.forEach((d) => addRef(d.ref));

    const allDocRefs = Array.from(docRefMap.values());

    // Delete in atomic chunks of 250
    const BATCH_LIMIT = 250;
    for (let i = 0; i < allDocRefs.length; i += BATCH_LIMIT) {
      const batch = writeBatch(db);
      const chunk = allDocRefs.slice(i, i + BATCH_LIMIT);
      chunk.forEach((ref) => batch.delete(ref));
      await batch.commit();
    }

    // 4. Also delete the Auth record from Firebase Authentication if passKey is available
    const candidateEmail = student.email || (kmuRegistrationNo ? generateKmuEmail(kmuRegistrationNo) : '');
    const currentPass = (student.passKey || (student as any).studentPassKey || '').trim();
    if (candidateEmail && currentPass) {
      try {
        const secondaryAppName = `DeleteAuth_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
        const secondaryApp = initializeApp(firebaseConfig, secondaryAppName);
        const secondaryAuth = getAuth(secondaryApp);
        try {
          const userCred = await signInWithEmailAndPassword(secondaryAuth, candidateEmail, currentPass);
          if (userCred.user) {
            await deleteUser(userCred.user);
          }
        } catch (authDelErr) {
          console.warn('Could not delete Firebase Auth user via secondary app:', authDelErr);
        } finally {
          try {
            await deleteApp(secondaryApp);
          } catch {}
        }
      } catch (secAppErr) {
        console.warn('Could not initialize secondary app for student Auth deletion:', secAppErr);
      }
    }

    clearStudentProfilesCache();
  },
};

export default studentService;
