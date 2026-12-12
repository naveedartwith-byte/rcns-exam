/**
 * KMU Registration Number Utilities
 * Format: YYYY/KMU-RCNS/NNN
 * Examples:
 *  - 2026/KMU-RCNS/001
 *  - 2026/KMU-RCNS/002
 *  - 2026/KMU-RCNS/1050 (supports growth beyond 999)
 */

// Matches YYYY / KMU / RCNS / digits (e.g. 2026/KMU/RCNS/01, 2026/KMU/RCNS/001, 2026/KMU-RCNS/001)
export const KMU_REGISTRATION_REGEX = /^(\d{4})[/-]KMU[/-]RCNS[/-](\d{1,})$/i;

/**
 * Normalizes a KMU registration string for uniform storage and registry checks.
 * Strips extra whitespace, converts to uppercase, and replaces separators.
 */
export function normalizeKmuRegistration(rawRegistration: string): string {
  if (!rawRegistration) return '';
  const trimmed = rawRegistration.trim().toUpperCase();
  // Safe normalization for Firestore document IDs (replace '/' with '_')
  return trimmed.replace(/\//g, '_');
}

/**
 * Generates all possible normalized key candidates for Firestore kmuRegistrations lookup.
 * Handles both '/' and '-' separator conventions and 2-digit vs 3-digit padding.
 */
export function generateKmuLookupCandidates(rawRegistration: string): string[] {
  if (!rawRegistration) return [];
  const trimmed = rawRegistration.trim().toUpperCase();
  const directNorm = normalizeKmuRegistration(trimmed);
  const candidates = new Set<string>();
  candidates.add(directNorm);

  const match = trimmed.match(/^(\d{4})[/-]KMU[/-]RCNS[/-](\d{1,})$/i);
  if (match) {
    const year = match[1];
    const numStr = match[2];
    const numInt = parseInt(numStr, 10);
    const pad2 = numInt.toString().padStart(2, '0');
    const pad3 = numInt.toString().padStart(3, '0');
    const rawNum = numInt.toString();

    [pad2, pad3, rawNum, numStr].forEach((seq) => {
      candidates.add(`${year}_KMU_RCNS_${seq}`);
      candidates.add(`${year}_KMU-RCNS_${seq}`);
    });
  }

  return Array.from(candidates);
}

/**
 * Generates a deterministic internal student email from a KMU registration number
 * for Firebase Authentication (e.g., "2026/KMU-RCNS/001" -> "2026_kmu-rcns_001@student.rcns.internal").
 */
export function generateKmuEmail(rawRegistration: string): string {
  if (!rawRegistration) return '';
  const norm = normalizeKmuRegistration(rawRegistration).toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  return `${norm}@student.rcns.internal`;
}

/**
 * Validates whether a given string matches the KMU registration pattern.
 */
export function isValidKmuRegistration(registrationNo: string): boolean {
  if (!registrationNo || typeof registrationNo !== 'string') return false;
  return KMU_REGISTRATION_REGEX.test(registrationNo.trim());
}

/**
 * Parses components of a KMU registration number.
 */
export function parseKmuRegistration(registrationNo: string): {
  year: number;
  sequenceNumber: number;
  raw: string;
} | null {
  if (!isValidKmuRegistration(registrationNo)) {
    return null;
  }
  const match = registrationNo.trim().match(KMU_REGISTRATION_REGEX);
  if (!match) return null;

  return {
    year: parseInt(match[1], 10),
    sequenceNumber: parseInt(match[2], 10),
    raw: registrationNo.trim().toUpperCase(),
  };
}

/**
 * Formats year and sequence number into a valid KMU registration number.
 */
export function formatKmuRegistration(year: number, sequenceNumber: number): string {
  const paddedSeq = sequenceNumber.toString().padStart(2, '0');
  return `${year}/KMU/RCNS/${paddedSeq}`;
}

export interface KmuRegistrationSortKey {
  hasNumericSuffix: boolean;
  prefix: string;
  sequenceNumber: number;
  raw: string;
}

/**
 * Extracts a structured sort key from a registration number by splitting on the last '/'.
 * Ensures final numeric sequences compare strictly as numbers (e.g. 1, 2, ..., 9, 10, 11, 12)
 * while keeping distinct registration prefixes consistently grouped.
 */
export function extractKmuSortKey(rawRegistration?: string | null): KmuRegistrationSortKey {
  if (!rawRegistration || typeof rawRegistration !== 'string') {
    return {
      hasNumericSuffix: false,
      prefix: '',
      sequenceNumber: Number.MAX_SAFE_INTEGER,
      raw: '',
    };
  }

  const raw = rawRegistration.trim().toUpperCase();
  if (!raw) {
    return {
      hasNumericSuffix: false,
      prefix: '',
      sequenceNumber: Number.MAX_SAFE_INTEGER,
      raw: '',
    };
  }

  const lastSlashIdx = raw.lastIndexOf('/');
  if (lastSlashIdx !== -1) {
    const prefix = raw.slice(0, lastSlashIdx).trim();
    const tail = raw.slice(lastSlashIdx + 1).trim();
    if (/^\d+$/.test(tail)) {
      return {
        hasNumericSuffix: true,
        prefix,
        sequenceNumber: parseInt(tail, 10),
        raw,
      };
    }
  }

  // Support hyphenated KMU format (e.g. 2026-KMU-RCNS-001) safely without failing
  const match = raw.match(KMU_REGISTRATION_REGEX);
  if (match) {
    const lastDashIdx = raw.lastIndexOf('-');
    const prefix = lastDashIdx !== -1 ? raw.slice(0, lastDashIdx).trim() : match[1];
    return {
      hasNumericSuffix: true,
      prefix,
      sequenceNumber: parseInt(match[2], 10),
      raw,
    };
  }

  return {
    hasNumericSuffix: false,
    prefix: '',
    sequenceNumber: Number.MAX_SAFE_INTEGER,
    raw,
  };
}

/**
 * Pure comparator for KMU Registration Numbers:
 * - Valid numeric-suffix entries precede missing/invalid entries
 * - Distinct prefixes/years stay consistently grouped
 * - Final numeric sequence compares strictly numerically (1, 2, ..., 9, 10, 11, 12)
 */
export function compareKmuRegistrationNumbers(
  regA?: string | null,
  regB?: string | null,
  fallbackNameA?: string | null,
  fallbackNameB?: string | null
): number {
  const keyA = extractKmuSortKey(regA);
  const keyB = extractKmuSortKey(regB);

  if (keyA.hasNumericSuffix !== keyB.hasNumericSuffix) {
    return keyA.hasNumericSuffix ? -1 : 1;
  }

  if (keyA.hasNumericSuffix && keyB.hasNumericSuffix) {
    if (keyA.prefix !== keyB.prefix) {
      return keyA.prefix.localeCompare(keyB.prefix, undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    }
    if (keyA.sequenceNumber !== keyB.sequenceNumber) {
      return keyA.sequenceNumber - keyB.sequenceNumber;
    }
    if (keyA.raw !== keyB.raw) {
      return keyA.raw.localeCompare(keyB.raw);
    }
  } else {
    const rawCmp = keyA.raw.localeCompare(keyB.raw, undefined, { sensitivity: 'base' });
    if (rawCmp !== 0) return rawCmp;
  }

  const nameA = (fallbackNameA || '').trim();
  const nameB = (fallbackNameB || '').trim();
  return nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
}

/**
 * Returns a new array of student/result/roster items sorted numerically by KMU Registration Number.
 */
export function sortStudentsByKmuRegistration<
  T extends { kmuRegistrationNo?: string | null; name?: string | null; studentName?: string | null }
>(items: T[]): T[] {
  return [...items].sort((a, b) =>
    compareKmuRegistrationNumbers(
      a.kmuRegistrationNo,
      b.kmuRegistrationNo,
      a.name || a.studentName,
      b.name || b.studentName
    )
  );
}
