import React, { useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  LoadingSpinner,
  Modal,
  Select,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui';
import { useAuth } from '../../hooks/useAuth';
import { studentService } from '../../services/studentService';
import { promotionService } from '../../services/promotionService';
import { MOCK_BATCHES, MOCK_SEMESTERS } from '../../mock/mockData';
import { formatPakistanDateTime } from '../../utils/dateTime';
import { getDefaultDashboardRoute } from '../../utils/permissions';
import {
  buildPromotionPreviewRows,
  canAccessAdminSemesterPromotion,
  filterEligibleStudentsForPromotion,
  getNextPromotableSemester,
  parseSemesterNumber,
  validateSemesterTransition,
} from '../../utils/promotion';
import type { StudentProfile } from '../../types/student';
import type { PromotionExecutionResult, PromotionHistoryRecord } from '../../types/promotion';

export const AdminSemesterPromotionPage: React.FC = () => {
  const { currentUser, userProfile, role, loading: authLoading } = useAuth();
  const isAuthorizedAdmin = canAccessAdminSemesterPromotion(role);

  const [activeTab, setActiveTab] = useState<'promote' | 'history'>('promote');

  // Cohort filter states
  const [selectedBatch, setSelectedBatch] = useState<string>('');
  const [currentSemester, setCurrentSemester] = useState<string>('');
  const [destinationSemester, setDestinationSemester] = useState<string>('');

  // Eligible students state
  const [cohortStudents, setCohortStudents] = useState<StudentProfile[]>([]);
  const [loadingStudents, setLoadingStudents] = useState<boolean>(false);
  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set());

  // Confirmation modal & execution feedback
  const [isConfirmOpen, setIsConfirmOpen] = useState<boolean>(false);
  const [isPromoting, setIsPromoting] = useState<boolean>(false);
  const [executionSummary, setExecutionSummary] = useState<PromotionExecutionResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Audit history state
  const [historyRecords, setHistoryRecords] = useState<PromotionHistoryRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);

  // Load cohort students whenever Batch & Current Semester are selected
  useEffect(() => {
    if (authLoading || !currentUser || !isAuthorizedAdmin) return;
    if (!selectedBatch || !currentSemester) {
      setCohortStudents([]);
      setSelectedUids(new Set());
      return;
    }

    let isMounted = true;
    const loadCohort = async () => {
      try {
        setLoadingStudents(true);
        setErrorMessage(null);
        const fetched = await studentService.getStudentsByBatchAndSemester(
          selectedBatch,
          currentSemester,
          true
        );
        if (!isMounted) return;
        const eligible = filterEligibleStudentsForPromotion(
          fetched,
          selectedBatch,
          currentSemester
        );
        setCohortStudents(eligible);
        setSelectedUids(new Set());
      } catch (err: any) {
        console.error('Error loading students for promotion:', err);
        if (isMounted) {
          setErrorMessage(err?.message || 'Failed to load students for the selected batch and semester.');
        }
      } finally {
        if (isMounted) setLoadingStudents(false);
      }
    };

    loadCohort();
    return () => {
      isMounted = false;
    };
  }, [authLoading, currentUser, isAuthorizedAdmin, selectedBatch, currentSemester]);

  // Load promotion history when switching to the History tab
  const loadPromotionHistory = async (forceRefresh: boolean = false) => {
    if (!isAuthorizedAdmin) return;
    try {
      setLoadingHistory(true);
      const list = await promotionService.getPromotionHistory(role, forceRefresh);
      setHistoryRecords(list);
    } catch (err: any) {
      console.error('Error loading promotion history:', err);
      setErrorMessage(err?.message || 'Failed to load promotion history.');
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'history' && isAuthorizedAdmin && currentUser) {
      loadPromotionHistory(false);
    }
  }, [activeTab, isAuthorizedAdmin, currentUser]);

  // Auto-suggest valid destination semester (Semester N -> N+1) whenever Current Semester changes
  const nextPromotable = useMemo(
    () => getNextPromotableSemester(currentSemester),
    [currentSemester]
  );

  const handleBatchChange = (batch: string) => {
    setSelectedBatch(batch);
    setSelectedUids(new Set());
    setExecutionSummary(null);
    setErrorMessage(null);
  };

  const handleCurrentSemesterChange = (semester: string) => {
    setCurrentSemester(semester);
    setDestinationSemester(getNextPromotableSemester(semester) || '');
    setSelectedUids(new Set());
    setExecutionSummary(null);
    setErrorMessage(null);
  };

  const selectedStudentsList = useMemo(
    () => cohortStudents.filter((s) => selectedUids.has(s.uid)),
    [cohortStudents, selectedUids]
  );

  const previewRows = useMemo(
    () => buildPromotionPreviewRows(selectedStudentsList, destinationSemester),
    [selectedStudentsList, destinationSemester]
  );

  const transitionValidation = useMemo(
    () =>
      currentSemester
        ? validateSemesterTransition(currentSemester, destinationSemester)
        : { valid: false, error: undefined },
    [currentSemester, destinationSemester]
  );

  const isSemester8 = parseSemesterNumber(currentSemester) === 8;

  const toggleStudentSelection = (uid: string) => {
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const handleSelectAll = () => {
    setSelectedUids(new Set(cohortStudents.map((s) => s.uid)));
  };

  const handleClearSelection = () => {
    setSelectedUids(new Set());
  };

  const handleOpenConfirmModal = () => {
    setErrorMessage(null);
    if (!selectedBatch || !currentSemester) {
      setErrorMessage('Please select Batch and Current Semester first.');
      return;
    }
    if (!transitionValidation.valid) {
      setErrorMessage(transitionValidation.error || 'Invalid semester transition.');
      return;
    }
    if (selectedStudentsList.length === 0) {
      setErrorMessage('Please select at least one student to promote.');
      return;
    }
    setIsConfirmOpen(true);
  };

  const handleExecutePromotion = async () => {
    if (!currentUser || !isAuthorizedAdmin) return;
    if (isPromoting) return;

    try {
      setIsPromoting(true);
      setErrorMessage(null);

      const res = await promotionService.promoteStudents({
        selectedStudents: selectedStudentsList,
        sourceBatch: selectedBatch,
        sourceSemester: currentSemester,
        destinationSemester,
        adminUid: currentUser.uid,
        adminName: userProfile?.name || 'System Administrator',
        adminRole: role,
      });

      setExecutionSummary(res);
      setIsConfirmOpen(false);

      // Remove promoted UIDs cleanly from current semester list without deleting historical results
      if (res.promotedUids.length > 0) {
        const promotedSet = new Set(res.promotedUids);
        setCohortStudents((prev) => prev.filter((s) => !promotedSet.has(s.uid)));
        setSelectedUids(new Set());
      }
    } catch (err: any) {
      console.error('Semester promotion execution error:', err);
      setErrorMessage(err?.message || 'Failed to complete semester promotion.');
      setIsConfirmOpen(false);
    } finally {
      setIsPromoting(false);
    }
  };

  // Strict Defense-in-Depth Authorization Check
  if (authLoading || (currentUser && role === null)) {
    return (
      <div style={{ padding: '3rem 0', display: 'flex', justifyContent: 'center' }}>
        <LoadingSpinner size="lg" text="Verifying Administrator Authority..." />
      </div>
    );
  }

  if (!currentUser || !isAuthorizedAdmin) {
    return <Navigate to={getDefaultDashboardRoute(role)} replace />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Header Banner */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.25rem' }}>
            <Badge variant="primary">Admin-Only • Academic Registry</Badge>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-slate-500)', fontWeight: 600 }}>
              Preserves All Accounts, KMU Numbers &amp; Historical Results
            </span>
          </div>
          <h1
            style={{
              fontSize: '1.75rem',
              fontWeight: 800,
              color: 'var(--color-slate-900)',
              margin: 0,
              fontFamily: 'var(--font-heading)',
            }}
          >
            Student Semester Promotion
          </h1>
          <p style={{ fontSize: '0.9rem', color: 'var(--color-slate-500)', marginTop: '0.25rem' }}>
            Promote eligible students individually or in bulk to their next semester while keeping previous semester quizzes and midterms intact.
          </p>
        </div>

        {/* Section Tabs */}
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <Button
            variant={activeTab === 'promote' ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setActiveTab('promote')}
          >
            Promote Students
          </Button>
          <Button
            variant={activeTab === 'history' ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setActiveTab('history')}
          >
            Promotion History
          </Button>
        </div>
      </div>

      {errorMessage && (
        <Alert type="danger" onDismiss={() => setErrorMessage(null)}>
          {errorMessage}
        </Alert>
      )}

      {executionSummary && (
        <Alert
          type={executionSummary.failedCount > 0 ? 'warning' : 'success'}
          onDismiss={() => setExecutionSummary(null)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
            <strong>
              Promotion Complete ({executionSummary.promotionType === 'bulk' ? 'Bulk' : 'Individual'}):{' '}
              {executionSummary.promotedCount} promoted
              {executionSummary.skippedCount > 0 ? `, ${executionSummary.skippedCount} skipped` : ''}
              {executionSummary.failedCount > 0 ? `, ${executionSummary.failedCount} failed` : ''}.
            </strong>
            <span style={{ fontSize: '0.84rem' }}>
              All promoted student accounts, KMU Registration Numbers, login credentials, and previous semester examination results remain preserved.
            </span>
            {executionSummary.skippedReasons.length > 0 && (
              <span style={{ fontSize: '0.8rem' }}>
                Skipped: {executionSummary.skippedReasons.map((s) => `${s.studentName} (${s.reason})`).join('; ')}
              </span>
            )}
            {executionSummary.failedReasons.length > 0 && (
              <span style={{ fontSize: '0.8rem' }}>
                Failed: {executionSummary.failedReasons.map((f) => `${f.studentName} (${f.reason})`).join('; ')}
              </span>
            )}
          </div>
        </Alert>
      )}

      {activeTab === 'promote' ? (
        <>
          {/* Filter & Transition Card */}
          <Card>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                gap: '1rem',
                alignItems: 'flex-end',
              }}
            >
              <div>
                <label
                  htmlFor="promo-batch-select"
                  style={{
                    display: 'block',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    color: 'var(--color-slate-700)',
                    textTransform: 'uppercase',
                    marginBottom: '0.35rem',
                  }}
                >
                  Step 1 • Select Batch
                </label>
                <Select
                  id="promo-batch-select"
                  options={[
                    { value: '', label: '-- Select Batch --' },
                    ...MOCK_BATCHES.map((b) => ({ value: b, label: b })),
                  ]}
                  value={selectedBatch}
                  onChange={(e) => handleBatchChange(e.target.value)}
                />
              </div>

              <div>
                <label
                  htmlFor="promo-current-sem-select"
                  style={{
                    display: 'block',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    color: 'var(--color-slate-700)',
                    textTransform: 'uppercase',
                    marginBottom: '0.35rem',
                  }}
                >
                  Step 2 • Current Semester
                </label>
                <Select
                  id="promo-current-sem-select"
                  options={[
                    { value: '', label: selectedBatch ? '-- Select Current Semester --' : '-- Select Batch First --' },
                    ...MOCK_SEMESTERS.map((s) => ({ value: s, label: s })),
                  ]}
                  value={currentSemester}
                  onChange={(e) => handleCurrentSemesterChange(e.target.value)}
                  disabled={!selectedBatch}
                />
              </div>

              <div>
                <label
                  htmlFor="promo-dest-sem-select"
                  style={{
                    display: 'block',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    color: 'var(--color-slate-700)',
                    textTransform: 'uppercase',
                    marginBottom: '0.35rem',
                  }}
                >
                  Step 3 • Destination Semester
                </label>
                <Select
                  id="promo-dest-sem-select"
                  options={
                    !currentSemester
                      ? [{ value: '', label: '-- Select Current Semester First --' }]
                      : isSemester8
                      ? [{ value: '', label: 'Final Semester (Cannot Promote Further)' }]
                      : [
                          { value: '', label: '-- Select Next Semester --' },
                          ...(nextPromotable ? [{ value: nextPromotable, label: nextPromotable }] : []),
                        ]
                  }
                  value={destinationSemester}
                  onChange={(e) => setDestinationSemester(e.target.value)}
                  disabled={!currentSemester || isSemester8}
                />
              </div>

              <div>
                <Button
                  variant="primary"
                  size="md"
                  fullWidth
                  onClick={handleOpenConfirmModal}
                  disabled={
                    !selectedBatch ||
                    !currentSemester ||
                    !transitionValidation.valid ||
                    selectedStudentsList.length === 0 ||
                    isPromoting
                  }
                  style={{ backgroundColor: '#0f2744', fontWeight: 700 }}
                >
                  Preview &amp; Promote ({selectedStudentsList.length})
                </Button>
              </div>
            </div>

            {isSemester8 && (
              <div
                style={{
                  marginTop: '0.9rem',
                  padding: '0.65rem 0.9rem',
                  backgroundColor: '#fef2f2',
                  border: '1px solid #fecaca',
                  borderRadius: 'var(--radius-sm)',
                  fontSize: '0.84rem',
                  color: '#991b1b',
                  fontWeight: 600,
                }}
              >
                Semester 8 is the final academic semester. Students in Semester 8 cannot be promoted to Semester 9.
              </div>
            )}
          </Card>

          {/* Student Selection Table */}
          {!selectedBatch || !currentSemester ? (
            <Card>
              <EmptyState
                title="Select Batch & Current Semester"
                description="Choose a Batch (e.g. Batch 14th) and Current Semester (e.g. Semester 6) above to view eligible registered students."
              />
            </Card>
          ) : loadingStudents ? (
            <Card>
              <div style={{ padding: '2.5rem 0', display: 'flex', justifyContent: 'center' }}>
                <LoadingSpinner text={`Loading registered students in ${selectedBatch} • ${currentSemester}...`} />
              </div>
            </Card>
          ) : cohortStudents.length === 0 ? (
            <Card>
              <EmptyState
                title="No Students Found in Selected Cohort"
                description={`No registered students are currently enrolled in ${selectedBatch} • ${currentSemester}.`}
              />
            </Card>
          ) : (
            <Card>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '0.75rem',
                  marginBottom: '1rem',
                }}
              >
                <div>
                  <h2 style={{ fontSize: '1.1rem', fontWeight: 800, color: '#0f2744', margin: 0 }}>
                    Eligible Students — {selectedBatch} • {currentSemester} ({cohortStudents.length})
                  </h2>
                  <p style={{ fontSize: '0.82rem', color: 'var(--color-slate-500)', margin: '0.2rem 0 0 0' }}>
                    Leave repeaters or ineligible candidates unchecked so only approved students advance to {destinationSemester || 'the next semester'}.
                  </p>
                </div>

                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <Badge variant={selectedUids.size > 0 ? 'primary' : 'outline'}>
                    {selectedUids.size} / {cohortStudents.length} Selected
                  </Badge>
                  <Button variant="outline" size="sm" onClick={handleSelectAll} disabled={isSemester8}>
                    Select All Eligible
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleClearSelection}
                    disabled={selectedUids.size === 0}
                  >
                    Clear Selection
                  </Button>
                </div>
              </div>

              <TableContainer>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead style={{ width: '48px', textAlign: 'center' }}>
                        <input
                          type="checkbox"
                          aria-label="Toggle all eligible students"
                          disabled={isSemester8}
                          checked={
                            cohortStudents.length > 0 &&
                            selectedUids.size === cohortStudents.length
                          }
                          onChange={(e) =>
                            e.target.checked ? handleSelectAll() : handleClearSelection()
                          }
                        />
                      </TableHead>
                      <TableHead style={{ width: '60px' }}>S.No.</TableHead>
                      <TableHead>KMU Registration #</TableHead>
                      <TableHead>Student Name</TableHead>
                      <TableHead>Father Name</TableHead>
                      <TableHead>Batch</TableHead>
                      <TableHead>Current Semester</TableHead>
                      <TableHead style={{ textAlign: 'right' }}>Quick Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {cohortStudents.map((student, idx) => {
                      const isChecked = selectedUids.has(student.uid);
                      return (
                        <TableRow key={student.uid}>
                          <TableCell style={{ textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              aria-label={`Select ${student.name}`}
                              disabled={isSemester8}
                              checked={isChecked}
                              onChange={() => toggleStudentSelection(student.uid)}
                            />
                          </TableCell>
                          <TableCell style={{ fontWeight: 700, color: 'var(--color-slate-500)' }}>
                            {idx + 1}
                          </TableCell>
                          <TableCell style={{ fontFamily: 'monospace', fontWeight: 700, color: '#0f2744' }}>
                            {student.kmuRegistrationNo || 'N/A'}
                          </TableCell>
                          <TableCell style={{ fontWeight: 700, color: 'var(--color-slate-900)' }}>
                            {student.name}
                          </TableCell>
                          <TableCell style={{ color: 'var(--color-slate-700)' }}>
                            {student.fatherName || '—'}
                          </TableCell>
                          <TableCell>{student.batch || selectedBatch}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{student.semester}</Badge>
                          </TableCell>
                          <TableCell style={{ textAlign: 'right' }}>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={isSemester8 || !transitionValidation.valid}
                              onClick={() => {
                                setSelectedUids(new Set([student.uid]));
                                setIsConfirmOpen(true);
                              }}
                            >
                              Promote
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </TableContainer>
            </Card>
          )}
        </>
      ) : (
        /* Admin-Only Promotion History Audit Tab */
        <Card>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.75rem',
              marginBottom: '1rem',
            }}
          >
            <div>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 800, color: '#0f2744', margin: 0 }}>
                Institutional Promotion Audit Trail
              </h2>
              <p style={{ fontSize: '0.82rem', color: 'var(--color-slate-500)', margin: '0.2rem 0 0 0' }}>
                Immutable Admin-only record of individual and bulk semester promotions.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => loadPromotionHistory(true)}
              disabled={loadingHistory}
            >
              Refresh History
            </Button>
          </div>

          {loadingHistory ? (
            <div style={{ padding: '2.5rem 0', display: 'flex', justifyContent: 'center' }}>
              <LoadingSpinner text="Loading promotion history..." />
            </div>
          ) : historyRecords.length === 0 ? (
            <EmptyState
              title="No Promotions Recorded Yet"
              description="Once you confirm a student semester promotion, individual audit records will appear here."
            />
          ) : (
            <TableContainer>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date &amp; Time</TableHead>
                    <TableHead>KMU Registration #</TableHead>
                    <TableHead>Student Name</TableHead>
                    <TableHead>Previous</TableHead>
                    <TableHead>Promoted To</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Admin</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {historyRecords.map((rec) => (
                    <TableRow key={rec.id}>
                      <TableCell style={{ fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                        {formatPakistanDateTime(rec.promotedAt)}
                      </TableCell>
                      <TableCell style={{ fontFamily: 'monospace', fontWeight: 700, color: '#0f2744' }}>
                        {rec.kmuRegistrationNo}
                      </TableCell>
                      <TableCell style={{ fontWeight: 700 }}>{rec.studentName}</TableCell>
                      <TableCell>
                        {rec.previousBatch} • {rec.previousSemester}
                      </TableCell>
                      <TableCell>
                        <Badge variant="success">
                          {rec.newBatch} • {rec.newSemester}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">
                          {rec.promotionType === 'bulk' ? 'Bulk' : 'Individual'}
                        </Badge>
                      </TableCell>
                      <TableCell style={{ fontSize: '0.8rem', color: 'var(--color-slate-600)' }}>
                        {rec.promotedByAdminName || rec.promotedByAdminUid}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Card>
      )}

      {/* Explicit Admin Confirmation Modal */}
      {isConfirmOpen && (
        <Modal
          isOpen={isConfirmOpen}
          onClose={() => !isPromoting && setIsConfirmOpen(false)}
          title={`Confirm Semester Promotion (${previewRows.length} Student${previewRows.length === 1 ? '' : 's'})`}
          maxWidth="xl"
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <Alert type="info">
              Promoting <strong>{previewRows.length} student(s)</strong> in{' '}
              <strong>{selectedBatch}</strong> from <strong>{currentSemester}</strong> to{' '}
              <strong>{destinationSemester}</strong>. All existing Firebase Auth logins, KMU Registration Numbers, and prior semester results will remain untouched.
            </Alert>

            <div style={{ maxHeight: '340px', overflowY: 'auto', border: '1px solid var(--color-slate-200)', borderRadius: 'var(--radius-md)' }}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Student Name</TableHead>
                    <TableHead>Father Name</TableHead>
                    <TableHead>KMU Registration #</TableHead>
                    <TableHead>Current Batch</TableHead>
                    <TableHead>Current Sem</TableHead>
                    <TableHead>New Sem</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {previewRows.map((row) => (
                    <TableRow key={row.uid}>
                      <TableCell style={{ fontWeight: 700 }}>{row.studentName}</TableCell>
                      <TableCell>{row.fatherName}</TableCell>
                      <TableCell style={{ fontFamily: 'monospace', fontWeight: 700 }}>
                        {row.kmuRegistrationNo}
                      </TableCell>
                      <TableCell>{row.currentBatch}</TableCell>
                      <TableCell>{row.currentSemester}</TableCell>
                      <TableCell>
                        <Badge variant="success">{row.newSemester}</Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '0.5rem' }}>
              <Button
                variant="outline"
                onClick={() => setIsConfirmOpen(false)}
                disabled={isPromoting}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                onClick={handleExecutePromotion}
                isLoading={isPromoting}
                style={{ backgroundColor: '#059669', borderColor: '#059669', fontWeight: 700 }}
              >
                Confirm &amp; Promote {previewRows.length} Student{previewRows.length === 1 ? '' : 's'}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

export default AdminSemesterPromotionPage;
