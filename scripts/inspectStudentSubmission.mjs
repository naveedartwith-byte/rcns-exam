/**
 * ROYAL COLLEGE OF NURSING SWAT
 * Strictly Read-Only Investigation Tool for a Single Student's Submission
 *
 * USAGE:
 *   node scripts/inspectStudentSubmission.mjs --key "C:\path\to\serviceAccount.json" --kmu "2024/KMU/RCNS/24"
 */

import fs from 'node:fs';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

const TARGET_PROJECT_ID = 'royal-college-exam-system';

function parseArgs(argv) {
  const opts = {
    keyPath: process.env.GOOGLE_APPLICATION_CREDENTIALS || '',
    kmu: '2024/KMU/RCNS/24',
    uid: '',
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--key' && argv[i + 1]) opts.keyPath = argv[++i];
    else if (argv[i] === '--kmu' && argv[i + 1]) opts.kmu = argv[++i].trim();
    else if (argv[i] === '--uid' && argv[i + 1]) opts.uid = argv[++i].trim();
  }
  return opts;
}

function normalizeKmuCandidates(raw) {
  const trimmed = raw.trim().toUpperCase();
  const set = new Set([trimmed.replace(/\//g, '_')]);
  const m = trimmed.match(/^(\d{4})[/-]KMU[/-]RCNS[/-](\d{1,})$/i);
  if (m) {
    const [, year, numStr] = m;
    const n = parseInt(numStr, 10);
    [n.toString().padStart(2, '0'), n.toString().padStart(3, '0'), n.toString(), numStr].forEach((seq) => {
      set.add(`${year}_KMU_RCNS_${seq}`);
      set.add(`${year}_KMU-RCNS_${seq}`);
    });
  }
  return Array.from(set);
}

function sanitizeDoc(data) {
  if (!data) return null;
  const copy = { ...data };
  delete copy.passKey;
  delete copy.studentPassKey;
  return copy;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.keyPath || !fs.existsSync(opts.keyPath)) {
    console.error('ERROR: Provide valid service-account JSON via `--key <path>` or GOOGLE_APPLICATION_CREDENTIALS.');
    process.exit(1);
  }

  const sa = JSON.parse(fs.readFileSync(opts.keyPath, 'utf8'));
  if (sa.project_id !== TARGET_PROJECT_ID) {
    console.error(`SECURITY HALT: Expected project_id "${TARGET_PROJECT_ID}", got "${sa.project_id}".`);
    process.exit(1);
  }

  const app = initializeApp({ credential: cert(sa) });
  const db = getFirestore(app);
  const auth = getAuth(app);

  let uid = opts.uid;
  const kmuKeys = normalizeKmuCandidates(opts.kmu);
  const kmuDocs = [];
  for (const key of kmuKeys) {
    const snap = await db.collection('kmuRegistrations').doc(key).get();
    if (snap.exists) {
      kmuDocs.push({ id: snap.id, ...snap.data() });
      if (!uid && snap.data()?.uid) uid = snap.data().uid;
    }
  }

  if (!uid) {
    console.error(`No student UID found for KMU "${opts.kmu}".`);
    process.exit(1);
  }

  const [authUser, studentSnap, userSnap, assignSnap, resultsSnap] = await Promise.all([
    auth.getUser(uid).catch(() => null),
    db.collection('students').doc(uid).get(),
    db.collection('users').doc(uid).get(),
    db.collection('assignments').where('studentId', '==', uid).get(),
    db.collection('results').where('studentId', '==', uid).get(),
  ]);

  const assignments = assignSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const examIds = Array.from(new Set(assignments.map((a) => a.examId).filter(Boolean)));
  const examDocs = await Promise.all(
    examIds.map(async (eId) => {
      const eSnap = await db.collection('exams').doc(eId).get();
      if (!eSnap.exists) return { id: eId, exists: false };
      const e = eSnap.data();
      return {
        id: eId,
        exists: true,
        title: e.title,
        type: e.type,
        subject: e.subject,
        batch: e.batch,
        semester: e.semester,
        program: e.program,
        status: e.status,
        totalMarks: e.totalMarks,
        passingMarks: e.passingMarks,
        questionCount: e.questionCount,
        startAt: e.startAt,
        endAt: e.endAt,
      };
    })
  );

  // Also check any active/completed exams for this student's batch/semester in case assignment doc wasn't linked
  const studentData = sanitizeDoc(studentSnap.exists ? studentSnap.data() : null);
  let cohortExams = [];
  if (studentData?.semester) {
    const cSnap = await db.collection('exams').where('semester', '==', studentData.semester).get();
    cohortExams = cSnap.docs.map((d) => {
      const e = d.data();
      return {
        id: d.id,
        title: e.title,
        type: e.type,
        batch: e.batch,
        semester: e.semester,
        status: e.status,
        startAt: e.startAt,
        endAt: e.endAt,
      };
    });
  }

  console.log(
    JSON.stringify(
      {
        mode: 'READ_ONLY_INSPECTION',
        uid,
        auth: authUser
          ? {
              uid: authUser.uid,
              email: authUser.email,
              disabled: authUser.disabled,
              creationTime: authUser.metadata?.creationTime,
              lastSignInTime: authUser.metadata?.lastSignInTime,
            }
          : null,
        student: studentData,
        user: sanitizeDoc(userSnap.exists ? userSnap.data() : null),
        kmuRegistrations: kmuDocs,
        assignments: assignments.map((a) => ({
          ...a,
          answersKeysCount: a.answers ? Object.keys(a.answers).length : 0,
        })),
        results: resultsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
        assignedExams: examDocs,
        cohortExams,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('Inspection failed:', err?.message || err);
  process.exit(1);
});
