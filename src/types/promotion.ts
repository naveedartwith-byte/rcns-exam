import type { Timestamp } from 'firebase/firestore';

export type PromotionType = 'individual' | 'bulk';

export interface PromotionHistoryRecord {
  id: string;
  studentUid: string;
  studentName: string;
  fatherName: string;
  kmuRegistrationNo: string;
  previousBatch: string;
  previousSemester: string;
  newBatch: string;
  newSemester: string;
  promotedAt: Timestamp | string;
  promotedByAdminUid: string;
  promotedByAdminName?: string;
  promotionType: PromotionType;
  promotionBatchId: string;
}

export interface PromotionPreviewRow {
  uid: string;
  studentName: string;
  fatherName: string;
  kmuRegistrationNo: string;
  currentBatch: string;
  currentSemester: string;
  newSemester: string;
}

export interface PromotionExecutionResult {
  promotionBatchId: string;
  promotionType: PromotionType;
  promotedCount: number;
  skippedCount: number;
  failedCount: number;
  promotedUids: string[];
  skippedReasons: Array<{ uid: string; studentName: string; reason: string }>;
  failedReasons: Array<{ uid: string; studentName: string; reason: string }>;
  historyRecords: PromotionHistoryRecord[];
}
