import React, { useState, useEffect, useMemo } from 'react';
import { Navigate } from 'react-router-dom';
import {
  Badge,
  Button,
  Card,
  Select,
  EmptyState,
  LoadingSpinner,
  Alert,
} from '../../components/ui';
import { useAuth } from '../../hooks/useAuth';
import { examService } from '../../services/examService';
import { assignmentService } from '../../services/assignmentService';
import { studentService } from '../../services/studentService';
import { MOCK_BATCHES, MOCK_SEMESTERS } from '../../mock/mockData';
import { formatPakistanDateTime, getEffectiveExamStatus } from '../../utils/dateTime';
import { getDefaultDashboardRoute } from '../../utils/permissions';
import {
  canAccessAdminAttendanceSheet,
  filterExamsForAttendanceCohort,
  buildAttendanceSheetRoster,
  type AttendanceSheetRow,
} from '../../utils/attendanceSheet';
import type { Exam } from '../../types/exam';

interface GeneratedAttendanceData {
  batch: string;
  semester: string;
  exam: Exam;
  rows: AttendanceSheetRow[];
}

export const AdminAttendanceSheetPage: React.FC = () => {
  const { currentUser, role, loading: authLoading } = useAuth();
  const isAuthorizedAdmin = canAccessAdminAttendanceSheet(role);

  // Authorized exams (cached in examService, Admin-only)
  const [exams, setExams] = useState<Exam[]>([]);
  const [examsLoading, setExamsLoading] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 4-step Admin workflow state
  const [selectedBatch, setSelectedBatch] = useState<string>('');
  const [selectedSemester, setSelectedSemester] = useState<string>('');
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [cohortAssignedExamIds, setCohortAssignedExamIds] = useState<Set<string> | undefined>(undefined);

  // Generated printable attendance sheet state
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [generatedSheet, setGeneratedSheet] = useState<GeneratedAttendanceData | null>(null);
  const [printOrientation, setPrintOrientation] = useState<'portrait' | 'landscape'>('portrait');

  useEffect(() => {
    if (authLoading || !currentUser || !isAuthorizedAdmin) {
      return;
    }

    let isMounted = true;
    const loadExams = async () => {
      try {
        setExamsLoading(true);
        setErrorMessage(null);
        // Fetch fresh exams so recently created/assigned quizzes are never hidden by stale cache
        const allExams = await examService.getAllExams(true);
        if (isMounted) {
          setExams(allExams);
        }
      } catch (err: any) {
        console.error('Error loading exams for attendance sheet:', err);
        if (isMounted) {
          setErrorMessage(err?.message || 'Failed to load examinations registry.');
        }
      } finally {
        if (isMounted) setExamsLoading(false);
      }
    };

    loadExams();
    return () => {
      isMounted = false;
    };
  }, [authLoading, currentUser, isAuthorizedAdmin]);

  // Batch & Semester dropdown options (standard batches/semesters + any cohort labels on exams)
  const availableBatches = useMemo(() => {
    const list = [...MOCK_BATCHES];
    exams.forEach((ex) => {
      const b = (ex.batch || '').trim();
      if (b && !list.some((item) => item.toLowerCase() === b.toLowerCase())) {
        list.push(b);
      }
    });
    return list;
  }, [exams]);

  const availableSemesters = useMemo(() => {
    const list = [...MOCK_SEMESTERS];
    exams.forEach((ex) => {
      const s = (ex.semester || '').trim();
      if (s && !list.some((item) => item.toLowerCase() === s.toLowerCase())) {
        list.push(s);
      }
    });
    return list;
  }, [exams]);

  // Resolve assigned exam IDs for selected cohort (catches exams assigned via assignments collection)
  useEffect(() => {
    if (!isAuthorizedAdmin || !selectedBatch || !selectedSemester) {
      setCohortAssignedExamIds(undefined);
      return;
    }

    let isMounted = true;
    assignmentService
      .getAssignedExamIdsForCohort(selectedBatch, selectedSemester)
      .then((ids) => {
        if (isMounted) {
          setCohortAssignedExamIds(ids);
        }
      })
      .catch(() => {
        if (isMounted) setCohortAssignedExamIds(undefined);
      });

    return () => {
      isMounted = false;
    };
  }, [isAuthorizedAdmin, selectedBatch, selectedSemester]);

  // Step 3: All non-archived exams matching selected Batch & Semester (completed, active, scheduled, draft)
  const matchingExams = useMemo(
    () =>
      filterExamsForAttendanceCohort(
        exams,
        selectedBatch,
        selectedSemester,
        cohortAssignedExamIds
      ),
    [exams, selectedBatch, selectedSemester, cohortAssignedExamIds]
  );

  // Reset downstream selections when Batch changes
  const handleBatchChange = (batch: string) => {
    setSelectedBatch(batch);
    setSelectedExamId('');
    setGeneratedSheet(null);
    setErrorMessage(null);
  };

  // Reset exam & sheet when Semester changes
  const handleSemesterChange = (semester: string) => {
    setSelectedSemester(semester);
    setSelectedExamId('');
    setGeneratedSheet(null);
    setErrorMessage(null);
  };

  // Reset generated sheet when Exam changes
  const handleExamChange = (examId: string) => {
    setSelectedExamId(examId);
    setGeneratedSheet(null);
    setErrorMessage(null);
  };

  // Step 4: Generate Attendance Sheet (fetches only students of selected Batch & Semester)
  const handleGenerateAttendanceSheet = async () => {
    if (!isAuthorizedAdmin) return;

    if (!selectedBatch || !selectedSemester || !selectedExamId) {
      setErrorMessage('Please select Batch, Semester, and Examination / Quiz first.');
      return;
    }

    const targetExam = matchingExams.find((e) => e.id === selectedExamId);
    if (!targetExam) {
      setErrorMessage('Selected examination is not assigned to this Batch and Semester.');
      return;
    }

    try {
      setIsGenerating(true);
      setErrorMessage(null);

      const cohortStudents = await studentService.getStudentsByBatchAndSemester(
        selectedBatch,
        selectedSemester
      );
      const rows = buildAttendanceSheetRoster(
        cohortStudents,
        selectedBatch,
        selectedSemester
      );

      setGeneratedSheet({
        batch: selectedBatch,
        semester: selectedSemester,
        exam: targetExam,
        rows,
      });
    } catch (err: any) {
      console.error('Error generating attendance sheet:', err);
      setErrorMessage(err?.message || 'Failed to load students for the selected Batch and Semester.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handlePrint = () => {
    if (!isAuthorizedAdmin || !generatedSheet || generatedSheet.rows.length === 0) return;
    window.print();
  };

  // Strict Defense-in-Depth Authorization Check
  if (authLoading || (currentUser && role === null)) {
    return (
      <div style={{ padding: '3rem 0', display: 'flex', justifyContent: 'center' }}>
        <LoadingSpinner size="lg" text="Verifying Administrator Access..." />
      </div>
    );
  }

  if (!currentUser || !isAuthorizedAdmin) {
    return <Navigate to={getDefaultDashboardRoute(role)} replace />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {/* Screen Header Banner */}
      <div
        className="no-print"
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
            <Badge variant="primary">Admin-Only • Examination Secretariat</Badge>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-slate-500)', fontWeight: 600 }}>
              KMU Peshawar Affiliation Standard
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
            Print Attendance Sheet
          </h1>
          <p style={{ fontSize: '0.9rem', color: 'var(--color-slate-500)', marginTop: '0.25rem' }}>
            Generate an official A4 physical attendance sheet for manual student signatures during quizzes and examinations.
          </p>
        </div>

        {/* Orientation Toggle & Print Button */}
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.3rem',
              backgroundColor: '#f1f5f9',
              padding: '0.25rem 0.5rem',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid #cbd5e1',
            }}
          >
            <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#334155' }}>Paper:</span>
            <button
              type="button"
              onClick={() => setPrintOrientation('portrait')}
              style={{
                padding: '0.2rem 0.55rem',
                borderRadius: 'var(--radius-xs)',
                border: 'none',
                fontSize: '0.75rem',
                fontWeight: 700,
                cursor: 'pointer',
                backgroundColor: printOrientation === 'portrait' ? '#0f2744' : 'transparent',
                color: printOrientation === 'portrait' ? '#ffffff' : '#64748b',
              }}
              title="Standard A4 Portrait orientation"
            >
              📄 Portrait (A4)
            </button>
            <button
              type="button"
              onClick={() => setPrintOrientation('landscape')}
              style={{
                padding: '0.2rem 0.55rem',
                borderRadius: 'var(--radius-xs)',
                border: 'none',
                fontSize: '0.75rem',
                fontWeight: 700,
                cursor: 'pointer',
                backgroundColor: printOrientation === 'landscape' ? '#0f2744' : 'transparent',
                color: printOrientation === 'landscape' ? '#ffffff' : '#64748b',
              }}
              title="Wide A4 Landscape orientation"
            >
              📑 Landscape (A4)
            </button>
          </div>

          <Button
            variant="primary"
            size="md"
            onClick={handlePrint}
            disabled={!generatedSheet || generatedSheet.rows.length === 0}
            style={{
              display: 'inline-flex',
              gap: '0.45rem',
              alignItems: 'center',
              backgroundColor: '#0f2744',
              fontWeight: 700,
            }}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="6 9 6 2 18 2 18 9" />
              <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
              <rect width="12" height="8" x="6" y="14" />
            </svg>
            Print A4 Attendance Sheet
          </Button>
        </div>
      </div>

      {errorMessage && (
        <div className="no-print">
          <Alert type="danger" onDismiss={() => setErrorMessage(null)}>
            {errorMessage}
          </Alert>
        </div>
      )}

      {/* Selection Steps Card - Screen Only */}
      <Card className="no-print">
        {examsLoading ? (
          <div style={{ padding: '1.5rem', display: 'flex', justifyContent: 'center' }}>
            <LoadingSpinner text="Loading batches and examinations..." />
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                gap: '1rem',
                alignItems: 'flex-end',
              }}
            >
              {/* Step 1: Select Batch */}
              <div>
                <label
                  htmlFor="attendance-batch-select"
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
                  id="attendance-batch-select"
                  options={[
                    { value: '', label: '-- Select Batch --' },
                    ...availableBatches.map((b) => ({ value: b, label: b })),
                  ]}
                  value={selectedBatch}
                  onChange={(e) => handleBatchChange(e.target.value)}
                />
              </div>

              {/* Step 2: Select Semester */}
              <div>
                <label
                  htmlFor="attendance-semester-select"
                  style={{
                    display: 'block',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    color: 'var(--color-slate-700)',
                    textTransform: 'uppercase',
                    marginBottom: '0.35rem',
                  }}
                >
                  Step 2 • Select Semester
                </label>
                <Select
                  id="attendance-semester-select"
                  options={[
                    { value: '', label: selectedBatch ? '-- Select Semester --' : '-- Select Batch First --' },
                    ...availableSemesters.map((s) => ({ value: s, label: s })),
                  ]}
                  value={selectedSemester}
                  onChange={(e) => handleSemesterChange(e.target.value)}
                  disabled={!selectedBatch}
                />
              </div>

              {/* Step 3: Select Examination / Quiz */}
              <div>
                <label
                  htmlFor="attendance-exam-select"
                  style={{
                    display: 'block',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    color: 'var(--color-slate-700)',
                    textTransform: 'uppercase',
                    marginBottom: '0.35rem',
                  }}
                >
                  Step 3 • Select Examination / Quiz
                </label>
                <Select
                  id="attendance-exam-select"
                  options={
                    !selectedBatch || !selectedSemester
                      ? [{ value: '', label: '-- Select Batch & Semester First --' }]
                      : matchingExams.length === 0
                      ? [{ value: '', label: 'No examinations assigned to cohort' }]
                      : [
                          { value: '', label: '-- Select Examination / Quiz --' },
                          ...matchingExams.map((ex) => ({
                            value: ex.id,
                            label: `${ex.title} (${(ex.type || 'exam').toUpperCase()} • ${getEffectiveExamStatus(ex)})`,
                          })),
                        ]
                  }
                  value={selectedExamId}
                  onChange={(e) => handleExamChange(e.target.value)}
                  disabled={!selectedBatch || !selectedSemester || matchingExams.length === 0}
                />
              </div>

              {/* Step 4: Generate Attendance Sheet */}
              <div>
                <Button
                  variant="primary"
                  size="md"
                  fullWidth
                  onClick={handleGenerateAttendanceSheet}
                  isLoading={isGenerating}
                  disabled={!selectedBatch || !selectedSemester || !selectedExamId || isGenerating}
                  style={{ backgroundColor: '#059669', borderColor: '#059669', fontWeight: 700 }}
                >
                  Step 4 • Generate Attendance Sheet
                </Button>
              </div>
            </div>

            {selectedBatch && selectedSemester && matchingExams.length === 0 && (
              <div
                style={{
                  fontSize: '0.84rem',
                  color: '#92400e',
                  backgroundColor: '#fffbeb',
                  border: '1px solid #fde68a',
                  padding: '0.65rem 0.9rem',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                No quizzes or examinations are currently assigned to <strong>{selectedBatch}</strong> •{' '}
                <strong>{selectedSemester}</strong>.
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Printable Preview Area */}
      {isGenerating ? (
        <div className="no-print" style={{ padding: '3rem 0', display: 'flex', justifyContent: 'center' }}>
          <LoadingSpinner text="Fetching registered cohort students for attendance sheet..." />
        </div>
      ) : !generatedSheet ? (
        <div className="no-print">
          <EmptyState
            title="Select Cohort & Examination to Generate Attendance Sheet"
            description="Choose Batch, Semester, and an assigned Examination / Quiz above, then click Step 4 • Generate Attendance Sheet."
          />
        </div>
      ) : generatedSheet.rows.length === 0 ? (
        <div className="no-print">
          <EmptyState
            title="No Registered Students Found"
            description={`No registered students were found for ${generatedSheet.batch} (${generatedSheet.semester}).`}
          />
        </div>
      ) : (
        <div
          className={`a4-print-sheet attendance-print-preview ${
            printOrientation === 'landscape' ? 'a4-landscape-page' : 'a4-portrait-preview'
          }`}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '1rem',
            width: '100%',
            maxWidth: printOrientation === 'portrait' ? '920px' : '100%',
            margin: '0 auto',
          }}
        >
          {/* Institutional Header Matching A4 Result Print Design */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '1rem',
              flexWrap: 'wrap',
              padding: '1.1rem 1.25rem',
              backgroundColor: '#ffffff',
              borderRadius: 'var(--radius-md)',
              border: '1.5px solid #0f2744',
              boxShadow: 'var(--shadow-sm)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '1.1rem' }}>
              <img
                src="/rcns-logo.png"
                alt="Royal College of Nursing Swat"
                style={{ width: '58px', height: '58px', objectFit: 'contain' }}
                onError={(e) => {
                  (e.target as HTMLImageElement).style.display = 'none';
                }}
              />
              <div>
                <h2
                  style={{
                    fontSize: '1.25rem',
                    fontWeight: 800,
                    color: '#0f2744',
                    margin: 0,
                    textTransform: 'uppercase',
                    letterSpacing: '0.02em',
                  }}
                >
                  ROYAL COLLEGE OF NURSING SWAT
                </h2>
                <div style={{ fontSize: '0.82rem', fontWeight: 600, color: '#059669', marginTop: '2px' }}>
                  Affiliated with Khyber Medical University (KMU) Peshawar
                </div>
                <div style={{ fontSize: '0.8rem', fontWeight: 700, color: '#1e293b', marginTop: '2px' }}>
                  Official Examination Physical Attendance Sheet
                </div>
              </div>
            </div>

            <div style={{ textAlign: 'right', fontSize: '0.82rem', color: '#0f2744', lineHeight: 1.45 }}>
              <div>
                <strong>Examination:</strong> {generatedSheet.exam.title}
                {generatedSheet.exam.subject ? ` (${generatedSheet.exam.subject})` : ''}
              </div>
              <div>
                <strong>Cohort:</strong> {generatedSheet.batch} • {generatedSheet.semester}
              </div>
              <div>
                <strong>Total Registered Students:</strong> {generatedSheet.rows.length}
              </div>
              {generatedSheet.exam.startAt && (
                <div style={{ fontSize: '0.75rem', color: 'var(--color-slate-500)' }}>
                  Schedule: {formatPakistanDateTime(generatedSheet.exam.startAt)}
                </div>
              )}
            </div>
          </div>

          {/* Attendance Table (Repeats thead across A4 pages) */}
          <Card padding="none">
            <div style={{ width: '100%', overflowX: 'auto' }}>
              <table
                className="attendance-sheet-table"
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  backgroundColor: '#ffffff',
                }}
              >
                <thead>
                  <tr style={{ backgroundColor: '#0f2744', color: '#ffffff' }}>
                    <th
                      style={{
                        width: '7%',
                        padding: '0.75rem 0.5rem',
                        textAlign: 'center',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.03em',
                        border: '1px solid #0f2744',
                      }}
                    >
                      S.No.
                    </th>
                    <th
                      style={{
                        width: '23%',
                        padding: '0.75rem 0.75rem',
                        textAlign: 'left',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.03em',
                        border: '1px solid #0f2744',
                      }}
                    >
                      KMU Registration Number
                    </th>
                    <th
                      style={{
                        width: '23%',
                        padding: '0.75rem 0.75rem',
                        textAlign: 'left',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.03em',
                        border: '1px solid #0f2744',
                      }}
                    >
                      Student Name
                    </th>
                    <th
                      style={{
                        width: '22%',
                        padding: '0.75rem 0.75rem',
                        textAlign: 'left',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.03em',
                        border: '1px solid #0f2744',
                      }}
                    >
                      Father Name
                    </th>
                    <th
                      style={{
                        width: '25%',
                        padding: '0.75rem 0.75rem',
                        textAlign: 'center',
                        fontSize: '0.82rem',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.03em',
                        border: '1px solid #0f2744',
                      }}
                    >
                      Student Signature
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {generatedSheet.rows.map((student, index) => (
                    <tr
                      key={student.uid}
                      style={{
                        borderBottom: '1px solid #cbd5e1',
                      }}
                    >
                      <td
                        style={{
                          padding: '0.7rem 0.5rem',
                          border: '1px solid #cbd5e1',
                          textAlign: 'center',
                          fontWeight: 700,
                          color: '#334155',
                          fontSize: '0.88rem',
                          verticalAlign: 'middle',
                        }}
                      >
                        {index + 1}
                      </td>
                      <td
                        style={{
                          padding: '0.7rem 0.75rem',
                          border: '1px solid #cbd5e1',
                          fontFamily: 'monospace',
                          fontWeight: 700,
                          color: '#0f2744',
                          fontSize: '0.88rem',
                          verticalAlign: 'middle',
                        }}
                      >
                        {student.kmuRegistrationNo}
                      </td>
                      <td
                        style={{
                          padding: '0.7rem 0.75rem',
                          border: '1px solid #cbd5e1',
                          fontWeight: 600,
                          color: '#0f172a',
                          fontSize: '0.9rem',
                          verticalAlign: 'middle',
                        }}
                      >
                        {student.studentName}
                      </td>
                      <td
                        style={{
                          padding: '0.7rem 0.75rem',
                          border: '1px solid #cbd5e1',
                          color: '#334155',
                          fontSize: '0.88rem',
                          verticalAlign: 'middle',
                        }}
                      >
                        {student.fatherName}
                      </td>
                      <td
                        style={{
                          padding: '0.7rem 0.75rem',
                          border: '1px solid #cbd5e1',
                          height: '38px',
                          minHeight: '38px',
                          verticalAlign: 'middle',
                        }}
                        aria-label="Blank space for student handwritten signature"
                      />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Institutional Verification Signature Footer */}
          <div
            className="print-card"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, 1fr)',
              gap: '2.5rem',
              marginTop: '1.25rem',
              paddingTop: '1.5rem',
              textAlign: 'center',
            }}
          >
            <div>
              <div
                style={{
                  height: '34px',
                  borderBottom: '1px dashed #94a3b8',
                  width: '75%',
                  margin: '0 auto',
                }}
              />
              <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1e293b', marginTop: '0.35rem' }}>
                Examination Invigilator Signature
              </div>
              <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Royal College of Nursing Swat</div>
            </div>

            <div>
              <div
                style={{
                  height: '34px',
                  borderBottom: '1px dashed #94a3b8',
                  width: '75%',
                  margin: '0 auto',
                }}
              />
              <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1e293b', marginTop: '0.35rem' }}>
                Controller / Head of Examinations
              </div>
              <div style={{ fontSize: '0.72rem', color: '#64748b' }}>KMU Affiliation Secretariat</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminAttendanceSheetPage;
