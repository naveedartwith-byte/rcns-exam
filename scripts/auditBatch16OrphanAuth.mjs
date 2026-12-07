/**
 * ROYAL COLLEGE OF NURSING SWAT
 * Safe Read-Only Audit & Approved Orphan Auth Recovery Tool (Batch 16th, Semester 2)
 *
 * SAFETY GUARANTEES:
 * 1. Strictly READ-ONLY by default. Makes ZERO changes unless BOTH `--delete-approved`
 *    AND `--emails <comma-separated-list>` are explicitly passed.
 * 2. Validates `project_id === 'royal-college-exam-system'` before running.
 * 3. Never embeds or prints credentials, tokens, or passwords.
 * 4. Never deletes any account that has a document in `students`, `users`, `admins`,
 *    `teachers`, `assignments`, `results`, or `kmuRegistrations`.
 * 5. Only operates on `@student.rcns.internal` student Auth identities.
 *
 * USAGE:
 *   # Step 1: Read-Only Audit (recommended first step)
 *   node scripts/auditBatch16OrphanAuth.mjs --key C:\secure\serviceAccount.json --year 2025
 *
 *   # Step 2: Check specific KMU email(s)
 *   node scripts/auditBatch16OrphanAuth.mjs --key C:\secure\serviceAccount.json --emails 2025_kmu_rcns_9@student.rcns.internal
 *
 *   # Step 3: ONLY AFTER Admin verifies the audit output and approves exact emails:
 *   node scripts/auditBatch16OrphanAuth.mjs --key C:\secure\serviceAccount.json --delete-approved --emails 2025_kmu_rcns_9@student.rcns.internal
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

export const TARGET_PROJECT_ID = 'royal-college-exam-system';
export const STUDENT_INTERNAL_DOMAIN = '@student.rcns.internal';
export const PROTECTED_ADMIN_EMAILS = new Set([
  'naveedartwith@gmail.com',
  'admin@royalcollege.edu.pk',
]);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const BACKUPS_DIR = path.resolve(ROOT_DIR, 'backups');

export function parseCliArgs(argv) {
  const args = {
    keyPath: process.env.GOOGLE_APPLICATION_CREDENTIALS || '',
    year: '',
    emails: [],
    deleteApproved: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--key' && argv[i + 1]) {
      args.keyPath = argv[++i];
    } else if (token === '--year' && argv[i + 1]) {
      args.year = String(argv[++i]).trim();
    } else if (token === '--emails' && argv[i + 1]) {
      args.emails = String(argv[++i])
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);
    } else if (token === '--delete-approved') {
      args.deleteApproved = true;
    }
  }
  return args;
}

/**
 * Pure safety classifier: returns { safeToDeleteOrphan, reasons }.
 * Any linked Firestore document or non-student email immediately blocks deletion.
 */
export function classifyAuthUserSafety(userSummary, links) {
  const email = (userSummary.email || '').trim().toLowerCase();
  const reasons = [];

  if (!email.endsWith(STUDENT_INTERNAL_DOMAIN)) {
    reasons.push('not_internal_student_domain');
  }
  if (PROTECTED_ADMIN_EMAILS.has(email)) {
    reasons.push('protected_admin_email');
  }
  if (links.hasStudentDoc) reasons.push('has_students_doc');
  if (links.hasUserDoc) reasons.push('has_users_doc');
  if (links.hasAdminDoc) reasons.push('has_admins_doc');
  if (links.hasTeacherDoc) reasons.push('has_teachers_doc');
  if (links.assignmentsCount > 0) reasons.push(`has_assignments(${links.assignmentsCount})`);
  if (links.resultsCount > 0) reasons.push(`has_results(${links.resultsCount})`);
  if (links.kmuDocsCount > 0) reasons.push(`has_kmuRegistrations(${links.kmuDocsCount})`);

  return {
    safeToDeleteOrphan: reasons.length === 0,
    reasons,
  };
}

async function inspectUidLinks(db, uid) {
  const [
    studentSnap,
    userSnap,
    adminSnap,
    teacherSnap,
    assignSnap,
    resultsSnap,
    kmuSnap,
  ] = await Promise.all([
    db.collection('students').doc(uid).get(),
    db.collection('users').doc(uid).get(),
    db.collection('admins').doc(uid).get(),
    db.collection('teachers').doc(uid).get(),
    db.collection('assignments').where('studentId', '==', uid).get(),
    db.collection('results').where('studentId', '==', uid).get(),
    db.collection('kmuRegistrations').where('uid', '==', uid).get(),
  ]);

  return {
    hasStudentDoc: studentSnap.exists,
    hasUserDoc: userSnap.exists,
    hasAdminDoc: adminSnap.exists,
    hasTeacherDoc: teacherSnap.exists,
    assignmentsCount: assignSnap.size,
    resultsCount: resultsSnap.size,
    kmuDocsCount: kmuSnap.size,
    studentBatch: studentSnap.exists ? studentSnap.data()?.batch || '' : '',
    studentSemester: studentSnap.exists ? studentSnap.data()?.semester || '' : '',
    studentKmu: studentSnap.exists ? studentSnap.data()?.kmuRegistrationNo || '' : '',
  };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));

  if (!opts.keyPath) {
    console.error(
      'ERROR: Service account JSON path required. Pass `--key <path>` or set GOOGLE_APPLICATION_CREDENTIALS.'
    );
    process.exit(1);
  }
  if (!fs.existsSync(opts.keyPath)) {
    console.error(`ERROR: Service account file not found at: ${opts.keyPath}`);
    process.exit(1);
  }

  const serviceAccount = JSON.parse(fs.readFileSync(opts.keyPath, 'utf8'));
  if (serviceAccount.project_id !== TARGET_PROJECT_ID) {
    console.error(
      `SECURITY HALT: Service account project_id "${serviceAccount.project_id}" does not match "${TARGET_PROJECT_ID}".`
    );
    process.exit(1);
  }

  if (opts.deleteApproved && opts.emails.length === 0) {
    console.error(
      'SECURITY HALT: `--delete-approved` requires explicit `--emails <email1,email2,...>` from the verified audit.'
    );
    process.exit(1);
  }

  const app = initializeApp({ credential: cert(serviceAccount) });
  const auth = getAuth(app);
  const db = getFirestore(app);

  console.log('========================================================================');
  console.log('RCNS — BATCH 16th SEMESTER 2 AUTH ORPHAN AUDIT TOOL');
  console.log('========================================================================');
  console.log(`Project:        ${TARGET_PROJECT_ID}`);
  console.log(`Mode:           ${opts.deleteApproved ? 'APPROVED ORPHAN CLEANUP' : 'READ-ONLY AUDIT (No writes/deletes)'}`);
  console.log(`Year filter:    ${opts.year || 'ALL'}`);
  console.log(`Emails filter:  ${opts.emails.length > 0 ? opts.emails.join(', ') : 'ALL @student.rcns.internal'}`);
  console.log('========================================================================\n');

  // 1. List all Firebase Auth users
  const allAuthUsers = [];
  let nextPageToken;
  do {
    const res = await auth.listUsers(1000, nextPageToken);
    allAuthUsers.push(...res.users);
    nextPageToken = res.pageToken;
  } while (nextPageToken);

  // Filter strictly to @student.rcns.internal (and optional year / email list)
  const targetEmailSet = new Set(opts.emails);
  const matchingUsers = allAuthUsers.filter((u) => {
    const email = (u.email || '').trim().toLowerCase();
    if (!email.endsWith(STUDENT_INTERNAL_DOMAIN)) return false;
    if (opts.year && !email.startsWith(`${opts.year.toLowerCase()}_`)) return false;
    if (targetEmailSet.size > 0 && !targetEmailSet.has(email)) return false;
    return true;
  });

  console.log(`Total Auth users scanned: ${allAuthUsers.length}`);
  console.log(`Matching student Auth users: ${matchingUsers.length}\n`);

  const orphanedAccounts = [];
  const activeOrLinkedAccounts = [];

  for (const u of matchingUsers) {
    const email = (u.email || '').trim().toLowerCase();
    const links = await inspectUidLinks(db, u.uid);
    const safety = classifyAuthUserSafety({ uid: u.uid, email }, links);

    const record = {
      uid: u.uid,
      email,
      createdAt: u.metadata?.creationTime || null,
      lastSignInAt: u.metadata?.lastSignInTime || null,
      links,
      safeToDeleteOrphan: safety.safeToDeleteOrphan,
      reasons: safety.reasons,
    };

    if (safety.safeToDeleteOrphan) {
      orphanedAccounts.push(record);
    } else {
      activeOrLinkedAccounts.push(record);
    }
  }

  console.log('--- VERIFIED ORPHANED AUTH ACCOUNTS (0 Firestore profile/exam links) ---');
  if (orphanedAccounts.length === 0) {
    console.log('  None found.');
  } else {
    orphanedAccounts.forEach((acc, i) => {
      console.log(`  ${i + 1}. ${acc.email} | UID: ${acc.uid} | Created: ${acc.createdAt || 'N/A'}`);
    });
  }

  console.log('\n--- ACTIVE / LINKED ACCOUNTS (PROTECTED — NEVER TOUCHED) ---');
  if (activeOrLinkedAccounts.length === 0) {
    console.log('  None in filter.');
  } else {
    activeOrLinkedAccounts.forEach((acc, i) => {
      console.log(
        `  ${i + 1}. ${acc.email} | UID: ${acc.uid} | Batch: ${acc.links.studentBatch || 'N/A'} | Sem: ${acc.links.studentSemester || 'N/A'} | Reasons: ${acc.reasons.join(', ')}`
      );
    });
  }

  // Save audit report (no secrets)
  if (!fs.existsSync(BACKUPS_DIR)) {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  }
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = path.join(BACKUPS_DIR, `audit-batch16-orphan-auth-${ts}.json`);
  fs.writeFileSync(
    reportPath,
    JSON.stringify(
      {
        projectId: TARGET_PROJECT_ID,
        auditedAt: new Date().toISOString(),
        mode: opts.deleteApproved ? 'delete-approved' : 'read-only-audit',
        totalAuthScanned: allAuthUsers.length,
        matchingUsersCount: matchingUsers.length,
        orphanedCount: orphanedAccounts.length,
        protectedLinkedCount: activeOrLinkedAccounts.length,
        orphanedAccounts,
        activeOrLinkedAccounts,
      },
      null,
      2
    ),
    'utf8'
  );
  console.log(`\nAudit report saved to: ${reportPath}`);

  // If NOT in delete-approved mode, stop safely here
  if (!opts.deleteApproved) {
    console.log('\n[READ-ONLY COMPLETE] No Firebase Auth accounts were modified or deleted.');
    return;
  }

  // Delete ONLY explicitly requested AND verified orphaned accounts
  console.log('\n--- EXECUTING APPROVED ORPHAN AUTH CLEANUP ---');
  let deletedCount = 0;
  for (const emailToClean of opts.emails) {
    const match = orphanedAccounts.find((a) => a.email === emailToClean);
    if (!match) {
      console.warn(`  [SKIPPED] ${emailToClean} is either not found or has protected Firestore links.`);
      continue;
    }
    await auth.deleteUser(match.uid);
    deletedCount++;
    console.log(`  [DELETED ORPHAN AUTH] ${match.email} (UID: ${match.uid})`);
  }

  console.log(`\nCleanup complete. Deleted ${deletedCount} verified orphaned Auth account(s).`);
}

// Run CLI only when executed directly
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error('Audit script failed:', err?.message || err);
    process.exit(1);
  });
}
