import React, { useEffect, useState } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { subscribeToppersUpdate, topperService } from '../../services/topperService';
import type { CategoryTopperSummary, CohortTopperRecord } from '../../utils/topperCalculation';

function formatPercentage(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return `${Number(num.toFixed(2))}%`;
}

interface TopperStripProps {
  variant: 'quiz' | 'midterm';
  categoryLabel: 'QUIZ TOPPER' | 'MIDTERM TOPPER';
  summary: CategoryTopperSummary;
}

const TopperStripItem: React.FC<TopperStripProps> = ({
  variant,
  categoryLabel,
  summary,
}) => {
  const isJoint = summary.winners.length > 1;
  const positionLabel = isJoint ? 'JOINT 1ST POSITION' : '1ST POSITION';

  return (
    <article
      className={`rcns-topper-strip rcns-topper-strip--${variant}`}
      aria-label={`${categoryLabel} ${positionLabel}`}
    >
      <div className="rcns-topper-strip-inner">
        <div className="rcns-topper-strip-badges">
          <span className="rcns-topper-strip-trophy" aria-hidden="true">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
              <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
              <path d="M4 22h16" />
              <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
              <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
              <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
            </svg>
          </span>
          <span className="rcns-topper-strip-category">{categoryLabel}</span>
          <span className="rcns-topper-strip-position">{positionLabel}</span>
        </div>

        <div className="rcns-topper-strip-winners">
          {summary.winners.map((winner, idx) => {
            const fatherName = (winner.fatherName || '').trim();
            const pctText = formatPercentage(winner.overallPercentage);

            return (
              <div key={`${variant}-winner-${idx}`} className="rcns-topper-strip-winner-row">
                <div className="rcns-topper-strip-identity">
                  <span className="rcns-topper-strip-name">{winner.studentName}</span>
                  {fatherName && (
                    <>
                      <span className="rcns-topper-strip-sep" aria-hidden="true">
                        |
                      </span>
                      <span className="rcns-topper-strip-father">
                        <span className="rcns-topper-strip-father-label">Father Name:</span>{' '}
                        {fatherName}
                      </span>
                    </>
                  )}
                </div>

                {pctText && (
                  <span className="rcns-topper-strip-pct">
                    <span className="rcns-topper-strip-pct-label">Overall</span>
                    <span className="rcns-topper-strip-pct-value">{pctText}</span>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </article>
  );
};

/**
 * Slim, celebratory gradient position-holder strips displayed across Student, Teacher, and Admin portals:
 * - Students see strictly their own Batch & Semester cohort.
 * - Teachers & Admins see a compact cohort selector pill bar above the same slim Quiz & Midterm strips.
 */
export const TopperAnnouncementStrip: React.FC = () => {
  const { studentProfile, role } = useAuth();
  const [quizTopper, setQuizTopper] = useState<CategoryTopperSummary | null>(null);
  const [midtermTopper, setMidtermTopper] = useState<CategoryTopperSummary | null>(null);
  const [allCohorts, setAllCohorts] = useState<CohortTopperRecord[]>([]);
  const [selectedCohortKey, setSelectedCohortKey] = useState<string>('');

  const studentBatch = studentProfile?.batch;
  const studentSemester = studentProfile?.semester;
  const isStaff = role === 'teacher' || role === 'admin';

  useEffect(() => {
    let isMounted = true;

    const loadToppers = () => {
      if (role === 'student') {
        if (!studentBatch || !studentSemester) {
          if (isMounted) {
            setQuizTopper(null);
            setMidtermTopper(null);
          }
          return;
        }
        topperService
          .getTopperForStudentCohort(studentBatch, studentSemester)
          .then((res) => {
            if (isMounted) {
              setQuizTopper(res.quizTopper);
              setMidtermTopper(res.midtermTopper);
            }
          })
          .catch(() => {
            if (isMounted) {
              setQuizTopper(null);
              setMidtermTopper(null);
            }
          });
      } else if (isStaff) {
        topperService
          .getAllCohortToppers()
          .then((cohorts) => {
            if (!isMounted) return;
            setAllCohorts(cohorts);
            if (cohorts.length > 0) {
              setSelectedCohortKey((prev) =>
                prev && cohorts.some((c) => c.cohortKey === prev)
                  ? prev
                  : cohorts[0].cohortKey
              );
            }
          })
          .catch(() => {
            if (isMounted) {
              setAllCohorts([]);
            }
          });
      } else {
        setQuizTopper(null);
        setMidtermTopper(null);
        setAllCohorts([]);
      }
    };

    loadToppers();
    const unsubscribe = subscribeToppersUpdate(loadToppers);

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [role, isStaff, studentBatch, studentSemester]);

  if (role !== 'student' && !isStaff) {
    return null;
  }

  let activeQuizTopper: CategoryTopperSummary | null = quizTopper;
  let activeMidtermTopper: CategoryTopperSummary | null = midtermTopper;

  if (isStaff) {
    const activeCohort =
      allCohorts.find((c) => c.cohortKey === selectedCohortKey) || allCohorts[0] || null;
    activeQuizTopper = activeCohort?.quizTopper?.winners?.length ? activeCohort.quizTopper : null;
    activeMidtermTopper = activeCohort?.midtermTopper?.winners?.length
      ? activeCohort.midtermTopper
      : null;
  }

  const hasQuiz = Boolean(activeQuizTopper && activeQuizTopper.winners.length > 0);
  const hasMidterm = Boolean(activeMidtermTopper && activeMidtermTopper.winners.length > 0);

  if (!hasQuiz && !hasMidterm) {
    return null;
  }

  return (
    <section
      className="rcns-topper-section no-print"
      aria-label="Academic Toppers Announcement"
    >
      {isStaff && allCohorts.length > 0 && (
        <div className="rcns-topper-cohort-bar">
          <span className="rcns-topper-cohort-label">Position Holders:</span>
          <div className="rcns-topper-cohort-pills" role="tablist" aria-label="Select Cohort">
            {allCohorts.map((cohort) => {
              const isActive =
                (selectedCohortKey || allCohorts[0]?.cohortKey) === cohort.cohortKey;
              return (
                <button
                  key={cohort.cohortKey}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`rcns-topper-cohort-pill${isActive ? ' is-active' : ''}`}
                  onClick={() => setSelectedCohortKey(cohort.cohortKey)}
                >
                  {cohort.batch} • {cohort.semester}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="rcns-topper-strips">
        {hasQuiz && activeQuizTopper && (
          <TopperStripItem
            variant="quiz"
            categoryLabel="QUIZ TOPPER"
            summary={activeQuizTopper}
          />
        )}
        {hasMidterm && activeMidtermTopper && (
          <TopperStripItem
            variant="midterm"
            categoryLabel="MIDTERM TOPPER"
            summary={activeMidtermTopper}
          />
        )}
      </div>
    </section>
  );
};

export default TopperAnnouncementStrip;
