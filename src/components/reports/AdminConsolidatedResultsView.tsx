import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  LoadingSpinner,
  Select,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from '../ui';
import { useAuth } from '../../hooks/useAuth';
import { resultService } from '../../services/resultService';
import { studentService } from '../../services/studentService';
import { MOCK_BATCHES, MOCK_SEMESTERS } from '../../mock/mockData';
import { formatPakistanDateTime } from '../../utils/dateTime';
import { normalizeCohortToken } from '../../utils/resultReconciliation';
import {
  buildConsolidatedReport,
  canAccessAdminConsolidatedResults,
  selectCandidateCohortExams,
  selectConsolidatedExams,
  type ConsolidatedExamCategory,
} from '../../utils/consolidatedResults';
import {
  exportConsolidatedResultsToExcel,
  exportConsolidatedResultsToPdf,
} from '../../utils/consolidatedExport';
import type { Exam } from '../../types/exam';
import type { Result } from '../../types/result';
import type { StudentProfile } from '../../types/student';

interface AdminConsolidatedResultsViewProps {
  exams: Exam[];
  studentsMap: Record<string, StudentProfile>;
}

export const AdminConsolidatedResultsView: React.FC<AdminConsolidatedResultsViewProps> = ({
  exams,
  studentsMap,
}) => {
  const { role } = useAuth();
  const isAuthorizedAdmin = canAccessAdminConsolidatedResults(role);

  const [examType, setExamType] = useState<ConsolidatedExamCategory>('midterm');
  const [selectedBatch, setSelectedBatch] = useState<string>('');
  const [selectedSemester, setSelectedSemester] = useState<string>('');
  const [selectedPaperIds, setSelectedPaperIds] = useState<string[]>([]);
  const [printOrientation, setPrintOrientation] = useState<'landscape' | 'portrait'>('landscape');

  const [paperResults, setPaperResults] = useState<Result[]>([]);
  const [loadedCohortKey, setLoadedCohortKey] = useState<string>('');
  const [cohortStudents, setCohortStudents] = useState<StudentProfile[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [exportingPdf, setExportingPdf] = useState<boolean>(false);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const currentCohortKey =
    selectedBatch && selectedSemester ? `${examType}__${selectedBatch}__${selectedSemester}` : '';

  // Batch & Semester dropdown options merged cleanly with any cohort labels on existing exams
  const batchOptions = useMemo(() => {
    const list = [...MOCK_BATCHES];
    exams.forEach((ex) => {
      const b = (ex.batch || '').trim();
      if (b && !list.some((item) => item.toLowerCase() === b.toLowerCase())) {
        list.push(b);
      }
    });
    return list;
  }, [exams]);

  const semesterOptions = useMemo(() => {
    const list = [...MOCK_SEMESTERS];
    exams.forEach((ex) => {
      const s = (ex.semester || '').trim();
      if (s && !list.some((item) => item.toLowerCase() === s.toLowerCase())) {
        list.push(s);
      }
    });
    return list;
  }, [exams]);

  // All cohort candidate exam IDs (used solely to query Firestore `results` once per cohort)
  const candidateCohortPapers = useMemo(
    () =>
      selectCandidateCohortExams({
        exams,
        examType,
        batch: selectedBatch,
        semester: selectedSemester,
      }),
    [exams, examType, selectedBatch, selectedSemester]
  );
  const candidateExamIdsSignature = candidateCohortPapers.map((p) => p.examId).join(',');

  // Load cohort results ONCE per (examType, selectedBatch, selectedSemester)
  useEffect(() => {
    if (!isAuthorizedAdmin || !selectedBatch || !selectedSemester) {
      setPaperResults([]);
      setCohortStudents([]);
      setLoadedCohortKey('');
      return;
    }

    const candidateIds = candidateCohortPapers.map((p) => p.examId);
    let isMounted = true;

    const loadConsolidatedData = async () => {
      try {
        setLoading(true);
        setErrorMessage(null);

        const targetBatch = normalizeCohortToken(selectedBatch);
        const targetSem = normalizeCohortToken(selectedSemester);
        const mapStudents = Object.values(studentsMap).filter(
          (s) =>
            normalizeCohortToken(s.batch) === targetBatch &&
            normalizeCohortToken(s.semester) === targetSem
        );

        const studentsPromise =
          mapStudents.length > 0
            ? Promise.resolve(mapStudents)
            : studentService.getStudentsByBatchAndSemester(selectedBatch, selectedSemester);

        const resultsPromise =
          candidateIds.length > 0
            ? resultService.getResultsByExamIds(candidateIds)
            : Promise.resolve([] as Result[]);

        const [fetchedStudents, fetchedResults] = await Promise.all([
          studentsPromise,
          resultsPromise,
        ]);

        if (isMounted) {
          setCohortStudents(fetchedStudents);
          setPaperResults(fetchedResults);
          setLoadedCohortKey(`${examType}__${selectedBatch}__${selectedSemester}`);
        }
      } catch (err: any) {
        console.error('Error loading consolidated result data:', err);
        if (isMounted) {
          setErrorMessage(err?.message || 'Failed to load consolidated examination results.');
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadConsolidatedData();
    return () => {
      isMounted = false;
    };
  }, [isAuthorizedAdmin, selectedBatch, selectedSemester, examType, candidateExamIdsSignature]);

  const scopedPaperResults =
    loadedCohortKey && loadedCohortKey === currentCohortKey ? paperResults : [];

  // Qualifying papers ONLY: at least 1 genuine submitted result record required
  const matchingPapers = useMemo(
    () =>
      selectConsolidatedExams({
        exams,
        examType,
        batch: selectedBatch,
        semester: selectedSemester,
        results: scopedPaperResults,
      }),
    [exams, examType, selectedBatch, selectedSemester, scopedPaperResults]
  );

  const excludedUnattemptedCount =
    loadedCohortKey === currentCohortKey && !loading
      ? Math.max(0, candidateCohortPapers.length - matchingPapers.length)
      : 0;

  // Reset checked papers to all qualifying papers whenever Exam Type, Batch, Semester, or qualifying list changes
  const matchingPaperIdsSignature = matchingPapers.map((p) => p.examId).join(',');
  useEffect(() => {
    setSelectedPaperIds(matchingPapers.map((p) => p.examId));
  }, [examType, selectedBatch, selectedSemester, matchingPaperIdsSignature]);

  // Checked qualifying papers chosen by Admin for Consolidated Result viewing, printing, and download
  const selectedPaperIdSet = useMemo(() => new Set(selectedPaperIds), [selectedPaperIds]);
  const selectedPapers = useMemo(
    () => matchingPapers.filter((p) => selectedPaperIdSet.has(p.examId)),
    [matchingPapers, selectedPaperIdSet]
  );

  const report = useMemo(() => {
    if (!selectedBatch || !selectedSemester || selectedPapers.length === 0 || loading) {
      return null;
    }
    return buildConsolidatedReport({
      papers: selectedPapers,
      results: scopedPaperResults,
      cohortStudents,
      examType,
      batch: selectedBatch,
      semester: selectedSemester,
    });
  }, [
    selectedPapers,
    scopedPaperResults,
    cohortStudents,
    examType,
    selectedBatch,
    selectedSemester,
    loading,
  ]);

  if (!isAuthorizedAdmin) {
    return null;
  }

  const togglePaperSelection = (examId: string) => {
    setSelectedPaperIds((prev) =>
      prev.includes(examId) ? prev.filter((id) => id !== examId) : [...prev, examId]
    );
  };

  const handlePrintA4 = () => {
    if (!report || report.rows.length === 0) return;
    window.print();
  };

  const handleDownloadExcel = () => {
    if (!report || report.papers.length === 0 || report.rows.length === 0) return;
    try {
      exportConsolidatedResultsToExcel(report);
      setNoticeMessage('Consolidated Excel result sheet downloaded (.xlsx).');
      setTimeout(() => setNoticeMessage(null), 4000);
    } catch (err: any) {
      console.error('Consolidated Excel export error:', err);
      setErrorMessage(err?.message || 'Failed to export consolidated Excel workbook.');
    }
  };

  const handleDownloadPdf = async () => {
    if (!report || report.papers.length === 0 || report.rows.length === 0) return;
    try {
      setExportingPdf(true);
      setErrorMessage(null);
      await exportConsolidatedResultsToPdf(report);
      setNoticeMessage('Consolidated A4 Landscape PDF report downloaded (.pdf).');
      setTimeout(() => setNoticeMessage(null), 4000);
    } catch (err: any) {
      console.error('Consolidated PDF export error:', err);
      setErrorMessage(err?.message || 'Failed to generate consolidated PDF report.');
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {noticeMessage && (
        <div className="no-print">
          <Alert type="success" onDismiss={() => setNoticeMessage(null)}>
            {noticeMessage}
          </Alert>
        </div>
      )}
      {errorMessage && (
        <div className="no-print">
          <Alert type="danger" onDismiss={() => setErrorMessage(null)}>
            {errorMessage}
          </Alert>
        </div>
      )}

      {/* Step Controls Card (Screen Only) */}
      <Card className="no-print">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.75rem',
            }}
          >
            <div>
              <h2 style={{ fontSize: '1.15rem', fontWeight: 800, color: '#0f2744', margin: 0 }}>
                Consolidated Batch / Semester Examination Results
              </h2>
              <p style={{ fontSize: '0.84rem', color: 'var(--color-slate-500)', margin: '0.2rem 0 0 0' }}>
                Select the subjects / papers to combine, preview the master sheet, and Print A4 or Download Excel / PDF.
              </p>
            </div>

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.25rem',
                  backgroundColor: '#f1f5f9',
                  padding: '0.2rem 0.45rem',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid #cbd5e1',
                }}
              >
                <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#334155' }}>Print:</span>
                <button
                  type="button"
                  onClick={() => setPrintOrientation('landscape')}
                  style={{
                    padding: '0.18rem 0.5rem',
                    borderRadius: 'var(--radius-xs)',
                    border: 'none',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    backgroundColor: printOrientation === 'landscape' ? '#0f2744' : 'transparent',
                    color: printOrientation === 'landscape' ? '#ffffff' : '#64748b',
                  }}
                >
                  Landscape
                </button>
                <button
                  type="button"
                  onClick={() => setPrintOrientation('portrait')}
                  style={{
                    padding: '0.18rem 0.5rem',
                    borderRadius: 'var(--radius-xs)',
                    border: 'none',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    backgroundColor: printOrientation === 'portrait' ? '#0f2744' : 'transparent',
                    color: printOrientation === 'portrait' ? '#ffffff' : '#64748b',
                  }}
                >
                  Portrait
                </button>
              </div>

              <Button
                variant="outline"
                size="sm"
                onClick={handlePrintA4}
                disabled={!report || report.rows.length === 0 || loading}
                style={{ borderColor: '#0f2744', color: '#0f2744', fontWeight: 700 }}
              >
                🖨️ Print A4 Result
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleDownloadExcel}
                disabled={!report || report.rows.length === 0 || loading}
                style={{ backgroundColor: '#059669', borderColor: '#059669', fontWeight: 700 }}
              >
                Download Excel (.xlsx)
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleDownloadPdf}
                isLoading={exportingPdf}
                disabled={!report || report.rows.length === 0 || loading || exportingPdf}
                style={{ backgroundColor: '#0f2744', borderColor: '#0f2744', fontWeight: 700 }}
              >
                Download PDF (.pdf)
              </Button>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: '1rem',
              alignItems: 'flex-end',
            }}
          >
            <div>
              <label
                htmlFor="consolidated-type-select"
                style={{
                  display: 'block',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  color: 'var(--color-slate-700)',
                  textTransform: 'uppercase',
                  marginBottom: '0.35rem',
                }}
              >
                1. Examination Type
              </label>
              <Select
                id="consolidated-type-select"
                options={[
                  { value: 'midterm', label: 'Midterm Examinations' },
                  { value: 'quiz', label: 'Quiz Examinations' },
                ]}
                value={examType}
                onChange={(e) => setExamType(e.target.value as ConsolidatedExamCategory)}
              />
            </div>

            <div>
              <label
                htmlFor="consolidated-batch-select"
                style={{
                  display: 'block',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  color: 'var(--color-slate-700)',
                  textTransform: 'uppercase',
                  marginBottom: '0.35rem',
                }}
              >
                2. Select Batch
              </label>
              <Select
                id="consolidated-batch-select"
                options={[
                  { value: '', label: '-- Select Batch --' },
                  ...batchOptions.map((b) => ({ value: b, label: b })),
                ]}
                value={selectedBatch}
                onChange={(e) => setSelectedBatch(e.target.value)}
              />
            </div>

            <div>
              <label
                htmlFor="consolidated-semester-select"
                style={{
                  display: 'block',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  color: 'var(--color-slate-700)',
                  textTransform: 'uppercase',
                  marginBottom: '0.35rem',
                }}
              >
                3. Select Semester
              </label>
              <Select
                id="consolidated-semester-select"
                options={[
                  { value: '', label: '-- Select Semester --' },
                  ...semesterOptions.map((s) => ({ value: s, label: s })),
                ]}
                value={selectedSemester}
                onChange={(e) => setSelectedSemester(e.target.value)}
              />
            </div>
          </div>

          {/* 4. Interactive Subject / Paper Checkboxes */}
          {selectedBatch && selectedSemester && (
            <div
              style={{
                padding: '0.85rem 1rem',
                backgroundColor: 'var(--color-slate-50)',
                border: '1px solid var(--color-slate-200)',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.6rem',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '0.5rem',
                }}
              >
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#0f2744', textTransform: 'uppercase' }}>
                  4. Select Subjects / Papers to Include ({selectedPapers.length} / {matchingPapers.length})
                </span>
                {matchingPapers.length > 0 && (
                  <div style={{ display: 'flex', gap: '0.45rem' }}>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedPaperIds(matchingPapers.map((p) => p.examId))}
                    >
                      Select All
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedPaperIds([])}
                      disabled={selectedPaperIds.length === 0}
                    >
                      Clear
                    </Button>
                  </div>
                )}
              </div>

              {loading ? (
                <span style={{ fontSize: '0.82rem', color: 'var(--color-slate-500)' }}>
                  Checking qualifying papers with genuine submitted student attempts...
                </span>
              ) : matchingPapers.length === 0 ? (
                <span style={{ fontSize: '0.82rem', color: '#b45309' }}>
                  No qualifying {examType === 'midterm' ? 'Midterm' : 'Quiz'} papers with genuine submitted records found for{' '}
                  {selectedBatch} • {selectedSemester}. (Future/scheduled or unattempted papers are excluded.)
                </span>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.55rem' }}>
                    {matchingPapers.map((paper) => {
                      const isChecked = selectedPaperIdSet.has(paper.examId);
                      return (
                        <label
                          key={paper.examId}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.45rem',
                            padding: '0.4rem 0.75rem',
                            borderRadius: 'var(--radius-sm)',
                            border: `1.5px solid ${isChecked ? '#0f2744' : 'var(--color-slate-300)'}`,
                            backgroundColor: isChecked ? '#eef5fc' : '#ffffff',
                            color: isChecked ? '#0f2744' : 'var(--color-slate-600)',
                            fontSize: '0.82rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => togglePaperSelection(paper.examId)}
                            style={{ width: '15px', height: '15px', cursor: 'pointer' }}
                          />
                          <span>{paper.title}</span>
                          <span style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-slate-600)' }}>
                            (Max {paper.maxMarks})
                          </span>
                        </label>
                      );
                    })}
                  </div>
                  {excludedUnattemptedCount > 0 && (
                    <span style={{ fontSize: '0.76rem', color: '#475569', fontWeight: 600 }}>
                      Note: {excludedUnattemptedCount} scheduled/unattempted paper(s) with zero genuine submitted attempts were excluded automatically.
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </Card>

      {/* Preview & Printable Area (Exact gggg Master Sheet Design) */}
      {!selectedBatch || !selectedSemester ? (
        <div className="no-print">
          <Card>
            <EmptyState
              title="Select Exam Type, Batch & Semester"
              description="Choose Midterm or Quiz, along with a Batch and Semester above to select papers and view/download the consolidated result sheet."
            />
          </Card>
        </div>
      ) : loading ? (
        <div className="no-print">
          <Card>
            <div style={{ padding: '2.5rem 0', display: 'flex', justifyContent: 'center' }}>
              <LoadingSpinner text="Compiling verified consolidated cohort results..." />
            </div>
          </Card>
        </div>
      ) : matchingPapers.length === 0 ? (
        <div className="no-print">
          <Card>
            <EmptyState
              title="No Qualifying Conducted Papers Found"
              description={`No ${examType === 'midterm' ? 'Midterm' : 'Quiz'} papers with genuine submitted student attempts exist for ${selectedBatch} • ${selectedSemester}. Future or unattempted papers are excluded.`}
            />
          </Card>
        </div>
      ) : selectedPapers.length === 0 ? (
        <div className="no-print">
          <Card>
            <EmptyState
              title="No Subjects / Papers Selected"
              description="Check at least one subject or paper above to generate the consolidated result sheet."
              actionLabel="Select All Papers"
              onAction={() => setSelectedPaperIds(matchingPapers.map((p) => p.examId))}
            />
          </Card>
        </div>
      ) : !report || report.rows.length === 0 ? (
        <div className="no-print">
          <Card>
            <EmptyState
              title="No Student Records Found"
              description={`No registered candidates or verified results found for ${selectedBatch} • ${selectedSemester}.`}
            />
          </Card>
        </div>
      ) : (
        <div
          className={`a4-print-sheet ${printOrientation === 'landscape' ? 'a4-landscape-page' : ''}`}
          style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}
        >
          {/* Official gggg College Header for Print & Screen */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '1.25rem',
              backgroundColor: '#ffffff',
              borderRadius: 'var(--radius-md)',
              border: '1.75px solid #0f2744',
              boxShadow: 'var(--shadow-sm)',
              gap: '1rem',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem' }}>
              <img
                src="/rcns-logo.png"
                alt="Royal College of Nursing Swat"
                style={{ width: '64px', height: '64px', objectFit: 'contain' }}
                onError={(e) => {
                  (e.target as any).style.display = 'none';
                }}
              />
              <div>
                <h2
                  style={{
                    fontSize: '1.42rem',
                    fontWeight: 900,
                    color: '#0f2744',
                    margin: 0,
                    textTransform: 'uppercase',
                    letterSpacing: '0.02em',
                  }}
                >
                  ROYAL COLLEGE OF NURSING SWAT
                </h2>
                <div style={{ fontSize: '0.88rem', fontWeight: 700, color: '#047857', marginTop: '2px' }}>
                  Affiliated with Khyber Medical University (KMU) Peshawar
                </div>
                <div style={{ fontSize: '0.84rem', fontWeight: 700, color: '#0f172a', marginTop: '3px' }}>
                  Official Consolidated Examination Result Master Sheet
                </div>
              </div>
            </div>

            <div style={{ textAlign: 'right', fontSize: '0.88rem', fontWeight: 600, color: '#0f2744', lineHeight: 1.45 }}>
              <div>
                <strong style={{ fontWeight: 800 }}>Examination:</strong>{' '}
                <span style={{ fontWeight: 700 }}>
                  {report.examType === 'midterm' ? 'Midterm Examination' : 'Quiz Examination'}
                </span>
              </div>
              <div>
                <strong style={{ fontWeight: 800 }}>Subjects ({report.papers.length}):</strong>{' '}
                <span style={{ fontWeight: 700 }}>
                  {report.papers.map((p) => p.title).join(', ')}
                </span>
              </div>
              <div>
                <strong style={{ fontWeight: 800 }}>Cohort:</strong>{' '}
                <span style={{ fontWeight: 700 }}>{report.batch} • {report.semester}</span>
              </div>
              <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#334155', marginTop: '0.25rem' }}>
                Session: {report.academicSession} • Date: {formatPakistanDateTime(report.generatedAtIso)}
              </div>
            </div>
          </div>

          <Card padding="none">
            <TableContainer className="print-table-container" style={{ border: 'none', borderRadius: 'var(--radius-lg)' }}>
              <Table className="consolidated-results-table">
                <TableHeader>
                  <TableRow style={{ backgroundColor: '#0f2744', color: '#ffffff' }}>
                    <TableHead style={{ color: '#ffffff', fontWeight: 800, width: '44px' }}>#</TableHead>
                    <TableHead style={{ color: '#ffffff', fontWeight: 800 }}>KMU Registration #</TableHead>
                    <TableHead style={{ color: '#ffffff', fontWeight: 800 }}>Candidate Name</TableHead>
                    <TableHead style={{ color: '#ffffff', fontWeight: 800 }}>Father&apos;s Name</TableHead>
                    {report.papers.map((paper) => (
                      <TableHead key={paper.examId} style={{ color: '#ffffff', fontWeight: 800, textAlign: 'center' }}>
                        <div style={{ fontWeight: 800 }}>{paper.title}</div>
                        <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#e2e8f0' }}>
                          (Max {paper.maxMarks})
                        </div>
                      </TableHead>
                    ))}
                    <TableHead style={{ color: '#ffffff', fontWeight: 800, textAlign: 'center' }}>Obtained</TableHead>
                    <TableHead style={{ color: '#ffffff', fontWeight: 800, textAlign: 'center' }}>Max</TableHead>
                    <TableHead style={{ color: '#ffffff', fontWeight: 800, textAlign: 'center' }}>Overall %</TableHead>
                    <TableHead style={{ color: '#ffffff', fontWeight: 800, textAlign: 'center' }}>Grade</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.rows.map((row) => (
                    <TableRow key={row.studentId}>
                      <TableCell style={{ fontWeight: 700, color: '#334155', textAlign: 'center' }}>
                        {row.srNo}
                      </TableCell>
                      <TableCell style={{ fontFamily: 'monospace', fontWeight: 800, color: '#0f2744', whiteSpace: 'nowrap' }}>
                        {row.kmuRegistrationNo}
                      </TableCell>
                      <TableCell style={{ fontWeight: 700, color: '#0f172a' }}>
                        {row.studentName}
                      </TableCell>
                      <TableCell style={{ fontWeight: 600, color: '#334155' }}>
                        {row.fatherName}
                      </TableCell>
                      {report.papers.map((paper) => {
                        const cell = row.paperScores[paper.examId];
                        if (cell?.status === 'absent') {
                          return (
                            <TableCell
                              key={paper.examId}
                              style={{ textAlign: 'center', fontSize: '0.76rem', color: '#b91c1c', fontWeight: 700 }}
                            >
                              Absent
                            </TableCell>
                          );
                        }
                        if (!cell || cell.status === 'not_attempted' || cell.marks === null) {
                          return (
                            <TableCell
                              key={paper.examId}
                              style={{ textAlign: 'center', fontSize: '0.75rem', color: '#475569', fontWeight: 600, fontStyle: 'italic' }}
                            >
                              Not Attempted
                            </TableCell>
                          );
                        }
                        return (
                          <TableCell
                            key={paper.examId}
                            style={{ textAlign: 'center', fontWeight: 800, color: '#0f2744' }}
                          >
                            {cell.marks}
                          </TableCell>
                        );
                      })}
                      <TableCell style={{ textAlign: 'center', fontWeight: 800, color: '#0f2744' }}>
                        {row.totalObtainedMarks}
                      </TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 700, color: '#1e293b' }}>
                        {row.totalMaximumMarks}
                      </TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 800, color: '#047857' }}>
                        {row.overallPercentage.toFixed(2)}%
                      </TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 800 }}>
                        <Badge
                          variant={
                            row.grade === 'N/A'
                              ? 'outline'
                              : row.overallPercentage >= 50
                              ? 'success'
                              : 'danger'
                          }
                        >
                          {row.grade}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}

                  {/* Totals Row */}
                  <TableRow>
                    <TableCell style={{ fontWeight: 800, backgroundColor: '#eef5fc', color: '#0f172a', textAlign: 'center' }}>—</TableCell>
                    <TableCell style={{ fontWeight: 800, backgroundColor: '#eef5fc', color: '#0f2744' }}>
                      TOTALS
                    </TableCell>
                    <TableCell style={{ fontWeight: 800, backgroundColor: '#eef5fc', color: '#0f172a' }}>
                      Candidates: {report.rows.length}
                    </TableCell>
                    <TableCell style={{ backgroundColor: '#eef5fc' }} />
                    {report.papers.map((paper) => (
                      <TableCell
                        key={`total-${paper.examId}`}
                        style={{ textAlign: 'center', fontWeight: 800, backgroundColor: '#eef5fc', color: '#0f2744' }}
                      >
                        {report.totals.paperSums[paper.examId] ?? 0}
                      </TableCell>
                    ))}
                    <TableCell style={{ textAlign: 'center', fontWeight: 800, backgroundColor: '#eef5fc', color: '#0f2744' }}>
                      {report.totals.grandTotalObtained}
                    </TableCell>
                    <TableCell style={{ textAlign: 'center', fontWeight: 800, backgroundColor: '#eef5fc', color: '#0f172a' }}>
                      {report.totals.grandTotalMaximum}
                    </TableCell>
                    <TableCell style={{ textAlign: 'center', fontWeight: 800, backgroundColor: '#eef5fc', color: '#047857' }}>
                      {report.totals.cohortOverallPercentage.toFixed(2)}%
                    </TableCell>
                    <TableCell style={{ textAlign: 'center', fontWeight: 800, backgroundColor: '#eef5fc', color: '#0f172a' }}>
                      {report.totals.cohortGrade}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </TableContainer>
          </Card>

          {/* Official Signatures Bar matching gggg Print Sheet */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: '2rem',
              marginTop: '1.5rem',
              paddingTop: '2rem',
              borderTop: '1.5px solid var(--color-slate-400)',
              textAlign: 'center',
            }}
          >
            <div>
              <div style={{ height: '40px', borderBottom: '1.5px dashed var(--color-slate-500)', width: '80%', margin: '0 auto' }} />
              <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#0f172a', marginTop: '0.45rem' }}>
                Course Instructor / Examiner
              </div>
              <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#334155' }}>Royal College of Nursing Swat</div>
            </div>

            <div>
              <div style={{ height: '40px', borderBottom: '1.5px dashed var(--color-slate-500)', width: '80%', margin: '0 auto' }} />
              <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#0f172a', marginTop: '0.45rem' }}>
                IT Incharge
              </div>
              <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#334155' }}>Royal College of Nursing Swat</div>
            </div>

            <div>
              <div style={{ height: '40px', borderBottom: '1.5px dashed var(--color-slate-500)', width: '80%', margin: '0 auto' }} />
              <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#0f172a', marginTop: '0.45rem' }}>
                Principal
              </div>
              <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#334155' }}>Royal College of Nursing Swat</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminConsolidatedResultsView;
