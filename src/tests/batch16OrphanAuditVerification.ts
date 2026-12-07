/**
 * Verification Test Suite for Batch 16th Semester 2 Orphan Auth Audit Tool
 */
import assert from 'node:assert';
import {
  classifyAuthUserSafety,
  parseCliArgs,
// @ts-expect-error ESM script module without .d.ts declaration
} from '../../scripts/auditBatch16OrphanAuth.mjs';

let passed = 0;
let total = 0;

function it(name: string, fn: () => void) {
  total++;
  try {
    fn();
    passed++;
    console.log(`  ✓ PASS: ${name}`);
  } catch (err: any) {
    console.error(`  ✗ FAIL: ${name} -> ${err?.message || err}`);
    process.exitCode = 1;
  }
}

console.log('========================================================================');
console.log('RCNS — Batch 16th Semester 2 Audit Tool Safety Verification');
console.log('========================================================================\n');

it('marks @student.rcns.internal user with zero Firestore links as verified orphan', () => {
  const res = classifyAuthUserSafety(
    { uid: 'uid-orphan-1', email: '2025_kmu_rcns_9@student.rcns.internal' },
    {
      hasStudentDoc: false,
      hasUserDoc: false,
      hasAdminDoc: false,
      hasTeacherDoc: false,
      assignmentsCount: 0,
      resultsCount: 0,
      kmuDocsCount: 0,
    }
  );
  assert.strictEqual(res.safeToDeleteOrphan, true);
  assert.deepStrictEqual(res.reasons, []);
});

it('blocks deletion if students/{uid} or users/{uid} exists', () => {
  const res1 = classifyAuthUserSafety(
    { uid: 'uid-active', email: '2025_kmu_rcns_10@student.rcns.internal' },
    {
      hasStudentDoc: true,
      hasUserDoc: false,
      hasAdminDoc: false,
      hasTeacherDoc: false,
      assignmentsCount: 0,
      resultsCount: 0,
      kmuDocsCount: 0,
    }
  );
  assert.strictEqual(res1.safeToDeleteOrphan, false);
  assert.ok(res1.reasons.includes('has_students_doc'));

  const res2 = classifyAuthUserSafety(
    { uid: 'uid-user', email: '2025_kmu_rcns_11@student.rcns.internal' },
    {
      hasStudentDoc: false,
      hasUserDoc: true,
      hasAdminDoc: false,
      hasTeacherDoc: false,
      assignmentsCount: 0,
      resultsCount: 0,
      kmuDocsCount: 0,
    }
  );
  assert.strictEqual(res2.safeToDeleteOrphan, false);
  assert.ok(res2.reasons.includes('has_users_doc'));
});

it('blocks deletion if any assignments, results, or kmuRegistrations exist', () => {
  const res = classifyAuthUserSafety(
    { uid: 'uid-exam', email: '2025_kmu_rcns_12@student.rcns.internal' },
    {
      hasStudentDoc: false,
      hasUserDoc: false,
      hasAdminDoc: false,
      hasTeacherDoc: false,
      assignmentsCount: 2,
      resultsCount: 1,
      kmuDocsCount: 1,
    }
  );
  assert.strictEqual(res.safeToDeleteOrphan, false);
  assert.ok(res.reasons.includes('has_assignments(2)'));
  assert.ok(res.reasons.includes('has_results(1)'));
  assert.ok(res.reasons.includes('has_kmuRegistrations(1)'));
});

it('blocks deletion for non-student or admin emails even with zero links', () => {
  const adminRes = classifyAuthUserSafety(
    { uid: 'uid-admin', email: 'naveedartwith@gmail.com' },
    {
      hasStudentDoc: false,
      hasUserDoc: false,
      hasAdminDoc: false,
      hasTeacherDoc: false,
      assignmentsCount: 0,
      resultsCount: 0,
      kmuDocsCount: 0,
    }
  );
  assert.strictEqual(adminRes.safeToDeleteOrphan, false);
  assert.ok(adminRes.reasons.includes('not_internal_student_domain'));
  assert.ok(adminRes.reasons.includes('protected_admin_email'));
});

it('parses CLI args safely and defaults deleteApproved to false', () => {
  const readOnly = parseCliArgs(['--key', 'key.json', '--year', '2025']);
  assert.strictEqual(readOnly.deleteApproved, false);
  assert.strictEqual(readOnly.year, '2025');
  assert.strictEqual(readOnly.keyPath, 'key.json');
  assert.deepStrictEqual(readOnly.emails, []);

  const approved = parseCliArgs([
    '--key',
    'key.json',
    '--delete-approved',
    '--emails',
    '2025_kmu_rcns_9@student.rcns.internal, 2025_kmu_rcns_10@student.rcns.internal',
  ]);
  assert.strictEqual(approved.deleteApproved, true);
  assert.deepStrictEqual(approved.emails, [
    '2025_kmu_rcns_9@student.rcns.internal',
    '2025_kmu_rcns_10@student.rcns.internal',
  ]);
});

console.log(`\nVERIFICATION COMPLETE: ${passed} passed, ${total - passed} failed`);
