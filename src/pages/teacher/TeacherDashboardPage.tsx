import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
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
} from '../../components/ui';
import { examService } from '../../services/examService';
import { studentService } from '../../services/studentService';
import { resultService } from '../../services/resultService';
import { calculateCategoryPerformance } from '../../utils/academicAnalytics';
import { classifyExamCategory, computeConductedExamStatistics, isExamConducted } from '../../utils/examAnalytics';
import { topperService } from '../../services/topperService';
import { buildCohortTopperKey } from '../../utils/topperCalculation';
import type { Exam } from '../../types/exam';
import type { Result } from '../../types/result';

export const TeacherDashboardPage: React.FC = () => {
  const { currentUser, userProfile, teacherProfile } = useAuth();
  const navigate = useNavigate();

  const teacherName = userProfile?.name || 'Faculty Examiner';
  const designation = teacherProfile?.designation || 'Associate Professor';

  const [teacherExams, setTeacherExams] = useState<Exam[]>([]);
  const [totalStudents, setTotalStudents] = useState<number>(0);
  const [results, setResults] = useState<Result[]>([]);

  useEffect(() => {
    let isMounted = true;
    const fetchTeacherData = async () => {
      try {
        if (currentUser) {
          const [exams, studentCount] = await Promise.all([
            examService.getExamsByTeacher(currentUser.uid, currentUser.email || undefined),
            studentService.getTotalStudentsCount(),
          ]);

          const examIds = exams.map((e) => e.id);
          const teacherResults = examIds.length > 0
            ? await resultService.getResultsByExamIds(examIds)
            : [];

          if (isMounted) {
            setTeacherExams(exams);
            setTotalStudents(studentCount);
            setResults(teacherResults);

            // Sync any cohort whose conducted quizzes/midterms with finalized results are missing or behind in cohortToppers
            const resExamIds = new Set(teacherResults.map((r) => r.examId).filter(Boolean));
            const verifiedExamIds = new Set(
              teacherResults
                .filter((r) => ['graded', 'published', 'reviewed'].includes(String(r.status || '').toLowerCase()))
                .map((r) => r.examId)
            );
            topperService
              .getAllCohortToppers()
              .then((existingRecords) => {
                const byKey = new Map(existingRecords.map((rec) => [rec.cohortKey, rec]));
                const cohortsToSync = new Map<string, { batch: string; semester: string }>();

                for (const ex of exams) {
                  if (!ex.batch || !ex.semester) continue;
                  if (!isExamConducted(ex, Date.now(), resExamIds) || !verifiedExamIds.has(ex.id)) continue;
                  const cat = classifyExamCategory(ex);
                  if (cat !== 'quiz' && cat !== 'midterm') continue;

                  const key = buildCohortTopperKey(ex.batch, ex.semester);
                  if (!key) continue;
                  const existingRec = byKey.get(key);
                  const existingCat = cat === 'quiz' ? existingRec?.quizTopper : existingRec?.midtermTopper;
                  if (!existingRec || !existingCat) {
                    cohortsToSync.set(key, { batch: ex.batch, semester: ex.semester });
                  }
                }

                cohortsToSync.forEach(({ batch, semester }) => {
                  topperService.syncSingleCohortTopper({ batch, semester }).catch(() => {});
                });
              })
              .catch(() => {});
          }
        }
      } catch (err) {
        console.error('Error loading teacher dashboard data:', err);
      }
    };
    fetchTeacherData();
    return () => {
      isMounted = false;
    };
  }, [currentUser]);

  const categoryStats = calculateCategoryPerformance(results);
  const examIdsWithResults = useMemo(
    () => new Set(results.map((r) => r.examId).filter(Boolean)),
    [results]
  );
  const conductedExamStats = useMemo(
    () =>
      computeConductedExamStatistics({
        exams: teacherExams,
        examIdsWithResults,
      }),
    [teacherExams, examIdsWithResults]
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
      {/* Welcome Banner */}
      <div
        style={{
          background: 'linear-gradient(135deg, #0f2744 0%, #16365c 60%, #0d9488 100%)',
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
          {/* Teacher Name in Upper Case without 'Welcome' (Requirements #1 & #2) */}
          <h1 style={{ fontSize: '2rem', fontWeight: 800, color: '#ffffff', margin: '0 0 0.65rem 0', fontFamily: 'var(--font-heading)', textTransform: 'uppercase', letterSpacing: '0.02em' }}>
            {teacherName.toUpperCase()}
          </h1>

          {/* Teacher Designation positioned directly under the name (Requirements #1 & #2) */}
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.5rem',
              padding: '0.3rem 0.85rem',
              borderRadius: 'var(--radius-full)',
              backgroundColor: 'rgba(255, 255, 255, 0.15)',
              fontSize: '0.825rem',
              fontWeight: 600,
            }}
          >
            <span style={{ color: '#fef08a' }}>{designation}</span>
            <span>•</span>
            <span>Faculty &amp; Examiner Portal</span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          <Button
            variant="secondary"
            onClick={() => navigate('/teacher/exams')}
            style={{ backgroundColor: '#ffffff', color: '#0f2744', fontWeight: 700 }}
          >
            + Create New Exam
          </Button>
          <Button
            variant="outline"
            onClick={() => navigate('/teacher/students')}
            style={{ color: '#ffffff', borderColor: 'rgba(255, 255, 255, 0.4)' }}
          >
            Enrolled Students
          </Button>
        </div>
      </div>

      {/* KPI Metrics */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1.25rem' }}>
        <StatCard
          title="Total Exams"
          value={teacherExams.length}
          subtitle="All academic papers"
          variant="primary"
          icon={
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
            </svg>
          }
        />

        <StatCard
          title="Class Quiz Average"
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
          title="Mid-Term Average"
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
          title="Enrolled Candidates"
          value={totalStudents}
          subtitle="Department students"
          variant="slate"
          icon={
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          }
        />
      </div>

      {/* Conducted Examinations Summary (Teacher's Own Statistics) */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>My Conducted Examinations</CardTitle>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-slate-500)' }}>
              Completed &amp; historical quizzes and midterm examinations authored by you (excludes drafts and upcoming papers)
            </span>
          </div>
        </CardHeader>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '1rem', marginBottom: conductedExamStats.byBatchSemester.length > 0 ? '1.25rem' : 0 }}>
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

        {conductedExamStats.byBatchSemester.length > 0 && (
          <TableContainer>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Batch</TableHead>
                  <TableHead>Semester</TableHead>
                  <TableHead style={{ textAlign: 'center' }}>Quizzes Conducted</TableHead>
                  <TableHead style={{ textAlign: 'center' }}>Midterms Conducted</TableHead>
                  {conductedExamStats.totalOtherExams > 0 && (
                    <TableHead style={{ textAlign: 'center' }}>Final / Other</TableHead>
                  )}
                  <TableHead style={{ textAlign: 'center' }}>Total Conducted</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {conductedExamStats.byBatchSemester.map((row) => (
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
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </Card>

      {/* Quick Action Tiles */}
      <div>
        <h3 style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--color-slate-900)', marginBottom: '0.85rem' }}>
          Faculty Quick Actions
        </h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1rem' }}>
          <Card
            hoverable
            onClick={() => navigate('/teacher/exams')}
            style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '1rem', padding: '1rem 1.25rem' }}
          >
            <div style={{ width: '42px', height: '42px', borderRadius: 'var(--radius-md)', backgroundColor: 'var(--color-primary-50)', color: 'var(--color-primary-800)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </div>
            <div>
              <div style={{ fontWeight: 700, color: 'var(--color-slate-900)' }}>Create New Exam</div>
              <div style={{ fontSize: '0.78rem', color: 'var(--color-slate-500)' }}>Setup title, duration, passing score</div>
            </div>
          </Card>

          <Card
            hoverable
            onClick={() => navigate('/teacher/exams')}
            style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '1rem', padding: '1rem 1.25rem' }}
          >
            <div style={{ width: '42px', height: '42px', borderRadius: 'var(--radius-md)', backgroundColor: '#ccfbf1', color: '#0f766e', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
              </svg>
            </div>
            <div>
              <div style={{ fontWeight: 700, color: 'var(--color-slate-900)' }}>Manage Question Bank</div>
              <div style={{ fontSize: '0.78rem', color: 'var(--color-slate-500)' }}>Add MCQs &amp; True/False items</div>
            </div>
          </Card>

          <Card
            hoverable
            onClick={() => navigate('/teacher/students')}
            style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '1rem', padding: '1rem 1.25rem' }}
          >
            <div style={{ width: '42px', height: '42px', borderRadius: 'var(--radius-md)', backgroundColor: '#fef3c7', color: '#b45309', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </div>
            <div>
              <div style={{ fontWeight: 700, color: 'var(--color-slate-900)' }}>Candidate Directory</div>
              <div style={{ fontSize: '0.78rem', color: 'var(--color-slate-500)' }}>View KMU reg records &amp; profiles</div>
            </div>
          </Card>
        </div>
      </div>

      {/* Recent Examinations Master Table */}
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Recent Department Examinations</CardTitle>
            <span style={{ fontSize: '0.8rem', color: 'var(--color-slate-500)' }}>
              Manage paper status, questions, and timing
            </span>
          </div>

          <Button variant="outline" size="sm" onClick={() => navigate('/teacher/exams')}>
            View All Examinations
          </Button>
        </CardHeader>

        <TableContainer>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Exam Title &amp; Subject</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Semester / Program</TableHead>
                <TableHead>Duration</TableHead>
                <TableHead>Marks</TableHead>
                <TableHead>Status</TableHead>
                <TableHead style={{ textAlign: 'right' }}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {teacherExams.map((exam) => (
                <TableRow key={exam.id}>
                  <TableCell>
                    <div style={{ fontWeight: 700, color: 'var(--color-slate-900)' }}>{exam.title}</div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--color-slate-500)' }}>{exam.subject || 'Clinical Assessment'}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{exam.type.toUpperCase()}</Badge>
                  </TableCell>
                  <TableCell>
                    <div style={{ fontWeight: 600 }}>{exam.semester}</div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--color-slate-500)' }}>{exam.program}</div>
                  </TableCell>
                  <TableCell>{exam.duration} mins</TableCell>
                  <TableCell>
                    <strong>{exam.totalMarks}</strong> (Pass: {exam.passingMarks || Math.round(exam.totalMarks * 0.5)})
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        exam.status === 'active'
                          ? 'success'
                          : exam.status === 'scheduled'
                          ? 'warning'
                          : exam.status === 'completed'
                          ? 'default'
                          : 'outline'
                      }
                    >
                      {exam.status}
                    </Badge>
                  </TableCell>
                  <TableCell style={{ textAlign: 'right' }}>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => navigate('/teacher/exams')}
                    >
                      Manage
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

export default TeacherDashboardPage;
