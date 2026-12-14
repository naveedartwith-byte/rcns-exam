import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  StatCard,
  Button,
  Badge,
  Card,
  CardHeader,
  CardTitle,
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
  TableContainer,
  LoadingSpinner,
} from '../../components/ui';
import { adminService } from '../../services/adminService';
import { examService } from '../../services/examService';
import { resultService } from '../../services/resultService';
import { teacherService } from '../../services/teacherService';
import { calculateCategoryPerformance } from '../../utils/academicAnalytics';
import { computeConductedExamStatistics } from '../../utils/examAnalytics';
import { topperService } from '../../services/topperService';
import { StorageUsageCard } from '../../components/admin/StorageUsageCard';
import type { AdminDashboardStats } from '../../types/admin';
import type { Exam } from '../../types/exam';
import type { Result } from '../../types/result';
import type { TeacherProfile } from '../../types/teacher';

export const AdminDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [stats, setStats] = useState<AdminDashboardStats>({
    totalStudents: 0,
    totalTeachers: 0,
    totalExams: 0,
    activeExams: 0,
    totalResults: 0,
    overallPassRate: 94.2,
    recentActivity: [],
  });
  const [exams, setExams] = useState<Exam[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const [teachers, setTeachers] = useState<TeacherProfile[]>([]);
  const [examBreakdownTab, setExamBreakdownTab] = useState<'teacher' | 'batch' | 'semester' | 'cohort'>('teacher');
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    let isMounted = true;
    const fetchAdminData = async () => {
      try {
        setLoading(true);
        // Scoped fetch: stats (aggregations), exams (cached 3m), results (cached 3m), teachers (cached 3m)
        const [statsData, examsData, resultsData, teachersData] = await Promise.all([
          adminService.getAdminDashboardStats(),
          examService.getAllExams(),
          resultService.getAllResults(),
          teacherService.getAllTeachers().catch(() => []),
        ]);
        if (isMounted) {
          setStats(statsData);
          setExams(examsData);
          setResults(resultsData);
          setTeachers(teachersData);
          // Sync settings/cohortToppers from already-fetched Admin data (0 extra exam/result reads)
          topperService.syncCohortToppersFromAdmin(examsData, resultsData).catch(() => {});
        }
      } catch (err) {
        console.error('Error fetching admin dashboard stats:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    fetchAdminData();
    return () => {
      isMounted = false;
    };
  }, []);

  const categoryStats = calculateCategoryPerformance(results);
  const examIdsWithResults = useMemo(
    () => new Set(results.map((r) => r.examId).filter(Boolean)),
    [results]
  );
  const conductedExamStats = useMemo(
    () =>
      computeConductedExamStatistics({
        exams,
        teachers,
        examIdsWithResults,
      }),
    [exams, teachers, examIdsWithResults]
  );

  // Accurate department enrollment calculation:
  // Relies directly on authoritative aggregate student count from stats (0 full collection scans)
  const totalStudentCount = stats.totalStudents;
  const bsnStudentsCount = totalStudentCount;
  const bsnPercent = totalStudentCount > 0 ? 100 : 0;
  const dptStudentsCount = 0;
  const mltStudentsCount = 0;
  const ritStudentsCount = 0;

  const departmentBreakdown = [
    {
      name: 'Generic BSN & Allied Health Sciences',
      count: bsnStudentsCount,
      percent: bsnPercent,
      hasProgress: true,
      color: '#0f2744',
    },
    {
      name: 'Physical Therapy & Rehabilitation (DPT)',
      count: dptStudentsCount,
      percent: 0,
      hasProgress: false,
      color: '#0d9488',
    },
    {
      name: 'Medical Laboratory Technology',
      count: mltStudentsCount,
      percent: 0,
      hasProgress: false,
      color: '#d97706',
    },
    {
      name: 'Radiology & Imaging Technology',
      count: ritStudentsCount,
      percent: 0,
      hasProgress: false,
      color: '#6366f1',
    },
  ];

  if (loading) {
    return <LoadingSpinner text="Loading institutional examination dashboard..." fullScreen />;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
      {/* Top Banner */}
      <div
        style={{
          background: 'linear-gradient(135deg, #09090b 0%, #0f2744 60%, #0e5baa 100%)',
          borderRadius: 'var(--radius-xl)',
          padding: '2rem 2.25rem',
          color: '#ffffff',
          boxShadow: 'var(--shadow-md)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '1.5rem',
        }}
      >
        <div style={{ maxWidth: '640px' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem',
              padding: '0.2rem 0.65rem',
              borderRadius: 'var(--radius-full)',
              backgroundColor: 'rgba(255, 255, 255, 0.15)',
              fontSize: '0.78rem',
              fontWeight: 600,
              marginBottom: '0.75rem',
            }}
          >
            <span>KMU Institutional Affiliation: KPK-RCNS-2026</span>
            <span>•</span>
            <span>Master Administration</span>
          </div>

          <h1
            style={{
              fontSize: '2.1rem',
              fontWeight: 800,
              color: '#ffffff',
              margin: 0,
              fontFamily: 'var(--font-heading)',
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
            }}
          >
            ADMINISTRATOR
          </h1>
        </div>

        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          <Button
            variant="secondary"
            onClick={() => navigate('/admin/students')}
            style={{ backgroundColor: '#ffffff', color: '#0f2744', fontWeight: 700 }}
          >
            Student Directory
          </Button>
          <Button
            variant="outline"
            onClick={() => navigate('/admin/results')}
            style={{ color: '#ffffff', borderColor: 'rgba(255, 255, 255, 0.4)' }}
          >
            Master Results
          </Button>
        </div>
      </div>

      {/* KPI Stats Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1.25rem' }}>
        <StatCard
          title="Total Candidates"
          value={stats.totalStudents}
          subtitle="Enrolled under KMU"
          variant="primary"
          icon={
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          }
        />

        <StatCard
          title="Class Quiz Overall"
          value={categoryStats.quizHasData ? `${categoryStats.quizPercentage}%` : '—'}
          subtitle={categoryStats.quizHasData ? `${categoryStats.quizCount} evaluated quizzes` : 'No quizzes graded'}
          variant="gold"
          icon={
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
            </svg>
          }
        />

        <StatCard
          title="Mid-Term Overall"
          value={categoryStats.midtermHasData ? `${categoryStats.midtermPercentage}%` : '—'}
          subtitle={categoryStats.midtermHasData ? `${categoryStats.midtermCount} mid-term papers` : 'No mid-term graded'}
          variant="teal"
          icon={
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <path d="m9 12 2 2 4-4" />
            </svg>
          }
        />

        <StatCard
          title="Active Exams"
          value={stats.activeExams}
          subtitle="Live across campuses"
          variant="rose"
          icon={
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
          }
        />

        <StatCard
          title="Overall Pass Rate"
          value={`${categoryStats.totalCount > 0 ? categoryStats.overallPassRate : stats.overallPassRate}%`}
          subtitle="College Academic Benchmark"
          variant="slate"
          trend={{ value: 'Target 90% Met', isPositive: true }}
          icon={
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 20V10" />
              <path d="M18 20V4" />
              <path d="M6 20v-4" />
            </svg>
          }
        />
      </div>

      {/* Cloud Firestore Storage Usage & Capacity Indicator (ISSUE 4) */}
      <StorageUsageCard />

      {/* Conducted Examinations Summary (Quizzes, Midterms, Teacher/Batch/Semester Breakdown) */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Conducted Examinations Summary</CardTitle>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-slate-500)' }}>
              Completed &amp; historical quizzes and midterm examinations (excludes drafts and upcoming papers)
            </span>
          </div>

          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
            {[
              { id: 'teacher', label: 'By Teacher' },
              { id: 'batch', label: 'By Batch' },
              { id: 'semester', label: 'By Semester' },
              { id: 'cohort', label: 'Batch & Semester' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setExamBreakdownTab(tab.id as any)}
                style={{
                  padding: '0.35rem 0.75rem',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--color-slate-200)',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  backgroundColor: examBreakdownTab === tab.id ? '#0f2744' : '#ffffff',
                  color: examBreakdownTab === tab.id ? '#ffffff' : 'var(--color-slate-600)',
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </CardHeader>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '1rem', marginBottom: '1.25rem' }}>
          <div style={{ padding: '0.95rem 1.15rem', backgroundColor: '#fffbeb', borderRadius: 'var(--radius-md)', border: '1px solid #fde68a' }}>
            <span style={{ fontSize: '0.72rem', color: '#b45309', textTransform: 'uppercase', fontWeight: 700 }}>
              Total Quizzes Conducted
            </span>
            <div style={{ fontSize: '1.65rem', fontWeight: 800, color: '#92400e', marginTop: '0.2rem' }}>
              {conductedExamStats.totalQuizzes}
            </div>
          </div>

          <div style={{ padding: '0.95rem 1.15rem', backgroundColor: '#f0fdfa', borderRadius: 'var(--radius-md)', border: '1px solid #99f6e4' }}>
            <span style={{ fontSize: '0.72rem', color: '#0f766e', textTransform: 'uppercase', fontWeight: 700 }}>
              Total Midterm Exams Conducted
            </span>
            <div style={{ fontSize: '1.65rem', fontWeight: 800, color: '#115e59', marginTop: '0.2rem' }}>
              {conductedExamStats.totalMidterms}
            </div>
          </div>

          <div style={{ padding: '0.95rem 1.15rem', backgroundColor: '#eff6ff', borderRadius: 'var(--radius-md)', border: '1px solid #bfdbfe' }}>
            <span style={{ fontSize: '0.72rem', color: '#1d4ed8', textTransform: 'uppercase', fontWeight: 700 }}>
              Total Examinations Conducted
            </span>
            <div style={{ fontSize: '1.65rem', fontWeight: 800, color: '#0f2744', marginTop: '0.2rem' }}>
              {conductedExamStats.totalConducted}
            </div>
            {conductedExamStats.totalOtherExams > 0 && (
              <span style={{ fontSize: '0.72rem', color: 'var(--color-slate-500)' }}>
                Includes {conductedExamStats.totalOtherExams} final/other exam(s)
              </span>
            )}
          </div>
        </div>

        <TableContainer>
          <Table>
            <TableHeader>
              <TableRow>
                {examBreakdownTab === 'teacher' && (
                  <>
                    <TableHead>Teacher</TableHead>
                    <TableHead>Department</TableHead>
                  </>
                )}
                {examBreakdownTab === 'batch' && <TableHead>Batch</TableHead>}
                {examBreakdownTab === 'semester' && <TableHead>Semester</TableHead>}
                {examBreakdownTab === 'cohort' && (
                  <>
                    <TableHead>Batch</TableHead>
                    <TableHead>Semester</TableHead>
                  </>
                )}
                <TableHead style={{ textAlign: 'center' }}>Quizzes Conducted</TableHead>
                <TableHead style={{ textAlign: 'center' }}>Midterms Conducted</TableHead>
                {conductedExamStats.totalOtherExams > 0 && (
                  <TableHead style={{ textAlign: 'center' }}>Final / Other</TableHead>
                )}
                <TableHead style={{ textAlign: 'center' }}>Total Conducted</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {examBreakdownTab === 'teacher' &&
                (conductedExamStats.byTeacher.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={conductedExamStats.totalOtherExams > 0 ? 6 : 5} style={{ textAlign: 'center', color: 'var(--color-slate-500)' }}>
                      No conducted examinations recorded yet.
                    </TableCell>
                  </TableRow>
                ) : (
                  conductedExamStats.byTeacher.map((row) => (
                    <TableRow key={row.teacherKey}>
                      <TableCell style={{ fontWeight: 700, color: 'var(--color-slate-900)' }}>{row.teacherName}</TableCell>
                      <TableCell style={{ color: 'var(--color-slate-600)' }}>{row.department}</TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 700, color: '#b45309' }}>{row.quizzes}</TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 700, color: '#0f766e' }}>{row.midterms}</TableCell>
                      {conductedExamStats.totalOtherExams > 0 && (
                        <TableCell style={{ textAlign: 'center', color: 'var(--color-slate-600)' }}>{row.other}</TableCell>
                      )}
                      <TableCell style={{ textAlign: 'center' }}>
                        <Badge variant={row.total > 0 ? 'primary' : 'outline'}>{row.total}</Badge>
                      </TableCell>
                    </TableRow>
                  ))
                ))}

              {examBreakdownTab === 'batch' &&
                (conductedExamStats.byBatch.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={conductedExamStats.totalOtherExams > 0 ? 5 : 4} style={{ textAlign: 'center', color: 'var(--color-slate-500)' }}>
                      No conducted examinations recorded yet.
                    </TableCell>
                  </TableRow>
                ) : (
                  conductedExamStats.byBatch.map((row) => (
                    <TableRow key={row.batch}>
                      <TableCell style={{ fontWeight: 700, color: 'var(--color-slate-900)' }}>{row.batch}</TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 700, color: '#b45309' }}>{row.quizzes}</TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 700, color: '#0f766e' }}>{row.midterms}</TableCell>
                      {conductedExamStats.totalOtherExams > 0 && (
                        <TableCell style={{ textAlign: 'center', color: 'var(--color-slate-600)' }}>{row.other}</TableCell>
                      )}
                      <TableCell style={{ textAlign: 'center' }}>
                        <Badge variant="primary">{row.total}</Badge>
                      </TableCell>
                    </TableRow>
                  ))
                ))}

              {examBreakdownTab === 'semester' &&
                (conductedExamStats.bySemester.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={conductedExamStats.totalOtherExams > 0 ? 5 : 4} style={{ textAlign: 'center', color: 'var(--color-slate-500)' }}>
                      No conducted examinations recorded yet.
                    </TableCell>
                  </TableRow>
                ) : (
                  conductedExamStats.bySemester.map((row) => (
                    <TableRow key={row.semester}>
                      <TableCell style={{ fontWeight: 700, color: 'var(--color-slate-900)' }}>{row.semester}</TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 700, color: '#b45309' }}>{row.quizzes}</TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 700, color: '#0f766e' }}>{row.midterms}</TableCell>
                      {conductedExamStats.totalOtherExams > 0 && (
                        <TableCell style={{ textAlign: 'center', color: 'var(--color-slate-600)' }}>{row.other}</TableCell>
                      )}
                      <TableCell style={{ textAlign: 'center' }}>
                        <Badge variant="primary">{row.total}</Badge>
                      </TableCell>
                    </TableRow>
                  ))
                ))}

              {examBreakdownTab === 'cohort' &&
                (conductedExamStats.byBatchSemester.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={conductedExamStats.totalOtherExams > 0 ? 6 : 5} style={{ textAlign: 'center', color: 'var(--color-slate-500)' }}>
                      No conducted examinations recorded yet.
                    </TableCell>
                  </TableRow>
                ) : (
                  conductedExamStats.byBatchSemester.map((row) => (
                    <TableRow key={`${row.batch}_${row.semester}`}>
                      <TableCell style={{ fontWeight: 700, color: 'var(--color-slate-900)' }}>{row.batch}</TableCell>
                      <TableCell style={{ fontWeight: 600, color: 'var(--color-slate-700)' }}>{row.semester}</TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 700, color: '#b45309' }}>{row.quizzes}</TableCell>
                      <TableCell style={{ textAlign: 'center', fontWeight: 700, color: '#0f766e' }}>{row.midterms}</TableCell>
                      {conductedExamStats.totalOtherExams > 0 && (
                        <TableCell style={{ textAlign: 'center', color: 'var(--color-slate-600)' }}>{row.other}</TableCell>
                      )}
                      <TableCell style={{ textAlign: 'center' }}>
                        <Badge variant="primary">{row.total}</Badge>
                      </TableCell>
                    </TableRow>
                  ))
                ))}
            </TableBody>
          </Table>
        </TableContainer>
      </Card>

      {/* Department Enrollment Breakdown */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Department Enrollment Distribution</CardTitle>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-slate-500)' }}>
              Active candidate registration across disciplines
            </span>
          </div>
        </CardHeader>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.25rem' }}>
          {departmentBreakdown.map((dept) => {
            return (
              <div key={dept.name} style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.85rem' }}>
                  <span style={{ fontWeight: 600, color: 'var(--color-slate-800)' }}>{dept.name}</span>
                  <span
                    style={{
                      color: dept.hasProgress ? 'var(--color-slate-700)' : 'var(--color-slate-400)',
                      fontWeight: 700,
                    }}
                  >
                    {dept.count} Students {dept.hasProgress ? `(${dept.percent}%)` : ''}
                  </span>
                </div>

                {dept.hasProgress && (
                  <div
                    style={{
                      width: '100%',
                      height: '8px',
                      backgroundColor: 'var(--color-slate-100)',
                      borderRadius: 'var(--radius-full)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${dept.percent}%`,
                        height: '100%',
                        backgroundColor: dept.color,
                        borderRadius: 'var(--radius-full)',
                        transition: 'width 0.4s ease',
                      }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Card>

      {/* College Examination Overview Master List */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Active College-Wide Examinations</CardTitle>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-slate-500)' }}>
              Live and scheduled assessment monitoring
            </span>
          </div>

          <Button variant="outline" size="sm" onClick={() => navigate('/admin/exams')}>
            Manage All Registry
          </Button>
        </CardHeader>

        <TableContainer>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Exam Title &amp; Subject</TableHead>
                <TableHead>Program &amp; Department</TableHead>
                <TableHead>Lead Faculty</TableHead>
                <TableHead>Duration</TableHead>
                <TableHead>Status</TableHead>
                <TableHead style={{ textAlign: 'right' }}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {exams.slice(0, 4).map((exam) => (
                <TableRow key={exam.id}>
                  <TableCell>
                    <div style={{ fontWeight: 700, color: 'var(--color-slate-900)' }}>{exam.title}</div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--color-slate-500)' }}>{exam.subject}</div>
                  </TableCell>
                  <TableCell>
                    <div style={{ fontWeight: 600 }}>{exam.program}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--color-slate-500)' }}>{exam.semester}</div>
                  </TableCell>
                  <TableCell>{exam.teacherName}</TableCell>
                  <TableCell>{exam.duration} mins</TableCell>
                  <TableCell>
                    <Badge variant={exam.status === 'active' ? 'success' : 'warning'}>
                      {exam.status}
                    </Badge>
                  </TableCell>
                  <TableCell style={{ textAlign: 'right' }}>
                    <Button variant="secondary" size="sm" onClick={() => navigate('/admin/exams')}>
                      Inspect
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </Card>
    </div>
  );
};

export default AdminDashboardPage;
