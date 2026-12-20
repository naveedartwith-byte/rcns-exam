import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { sanitizeExcelValue } from './excelExport';
import { formatPakistanDateTime } from './dateTime';
import type { ConsolidatedResultReport } from './consolidatedResults';

function buildExportBaseFilename(report: ConsolidatedResultReport): string {
  const safeBatch = report.batch.replace(/[^a-zA-Z0-9]+/g, '_');
  const safeSem = report.semester.replace(/[^a-zA-Z0-9]+/g, '_');
  const typeLabel = report.examType === 'midterm' ? 'Midterm' : 'Quiz';
  return `RCNS_Consolidated_${safeBatch}_${safeSem}_${typeLabel}`;
}

/**
 * Exports consolidated batch/semester examination results into a multi-column formatted Excel (.xlsx) workbook.
 * Preserves KMU Registration Number explicitly as text and keeps genuine zero marks numeric.
 */
export function exportConsolidatedResultsToExcel(report: ConsolidatedResultReport): void {
  const examTypeLabel = report.examType === 'midterm' ? 'Midterm Examination' : 'Quiz Examination';
  const generatedLabel = formatPakistanDateTime(report.generatedAtIso);

  const headers: string[] = [
    'Sr. No.',
    'KMU Registration Number',
    'Student Name',
    'Father Name',
    ...report.papers.map((p) => `${p.title} (Max ${p.maxMarks})`),
    'Total Obtained Marks',
    'Total Maximum Marks',
    'Overall Percentage (%)',
    'Grade',
  ];

  const sheetData: Array<Array<string | number>> = [
    ['ROYAL COLLEGE OF NURSING SWAT'],
    ['CONSOLIDATED EXAMINATION RESULT'],
    [
      `Batch: ${report.batch}   |   Semester: ${report.semester}   |   Examination Type: ${examTypeLabel}   |   Session: ${report.academicSession}   |   Generated: ${generatedLabel}`,
    ],
    [],
    headers,
  ];

  for (const row of report.rows) {
    const paperCells: Array<string | number> = report.papers.map((p) => {
      const cell = row.paperScores[p.examId];
      if (cell?.status === 'absent') {
        return 'Absent';
      }
      if (!cell || cell.status === 'not_attempted' || cell.marks === null) {
        return 'Not Attempted';
      }
      return Number(cell.marks);
    });

    sheetData.push([
      row.srNo,
      String(sanitizeExcelValue(row.kmuRegistrationNo)),
      String(sanitizeExcelValue(row.studentName)),
      String(sanitizeExcelValue(row.fatherName)),
      ...paperCells,
      row.totalObtainedMarks,
      row.totalMaximumMarks,
      row.overallPercentage,
      row.grade,
    ]);
  }

  // Include mathematically verified totals row when rows exist
  if (report.rows.length > 0 && report.papers.length > 0) {
    sheetData.push([
      '',
      'TOTALS',
      `Cohort Candidates: ${report.rows.length}`,
      '',
      ...report.papers.map((p) => report.totals.paperSums[p.examId] ?? 0),
      report.totals.grandTotalObtained,
      report.totals.grandTotalMaximum,
      report.totals.cohortOverallPercentage,
      report.totals.cohortGrade,
    ]);
  }

  const worksheet = XLSX.utils.aoa_to_sheet(sheetData);

  // Merge banner rows cleanly across full column width
  const lastColIdx = headers.length - 1;
  worksheet['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: lastColIdx } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: lastColIdx } },
    { s: { r: 2, c: 0 }, e: { r: 2, c: lastColIdx } },
  ];

  // Preserve KMU Registration Number (Column index 1) explicitly as text and format numbers cleanly
  const firstDataRow = 5;
  const lastDataRow = sheetData.length - 1;
  for (let r = firstDataRow; r <= lastDataRow; r++) {
    const kmuRef = XLSX.utils.encode_cell({ r, c: 1 });
    if (worksheet[kmuRef]) {
      worksheet[kmuRef].t = 's';
      worksheet[kmuRef].z = '@';
    }
    const pctCol = 4 + report.papers.length + 2;
    const pctRef = XLSX.utils.encode_cell({ r, c: pctCol });
    if (worksheet[pctRef] && typeof worksheet[pctRef].v === 'number') {
      worksheet[pctRef].z = '0.00';
    }
  }

  worksheet['!cols'] = [
    { wch: 8 },
    { wch: 24 },
    { wch: 26 },
    { wch: 24 },
    ...report.papers.map((p) => ({ wch: Math.max(18, Math.min(30, p.title.length + 12)) })),
    { wch: 20 },
    { wch: 20 },
    { wch: 22 },
    { wch: 10 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Consolidated Result');

  // Overview sheet for full audit traceability
  const paperSummaryRows = report.papers.map((p, i) => ({
    'Paper #': i + 1,
    'Examination Title': sanitizeExcelValue(p.title),
    Subject: sanitizeExcelValue(p.subject),
    'Maximum Marks': p.maxMarks,
    'Verified Results Count': report.totals.paperAttemptCounts[p.examId] ?? 0,
  }));
  const infoSheet = XLSX.utils.json_to_sheet(
    paperSummaryRows.length > 0 ? paperSummaryRows : [{ Notice: 'No papers included.' }]
  );
  infoSheet['!cols'] = [{ wch: 10 }, { wch: 32 }, { wch: 26 }, { wch: 16 }, { wch: 22 }];
  XLSX.utils.book_append_sheet(workbook, infoSheet, 'Included Papers');

  XLSX.writeFile(workbook, `${buildExportBaseFilename(report)}.xlsx`);
}

async function loadLogoDataUrl(): Promise<string | null> {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return null;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const loaded = await new Promise<boolean>((resolve) => {
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = '/rcns-logo.png';
    });
    if (!loaded || img.naturalWidth === 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

/**
 * Exports consolidated batch/semester examination results into a professional A4 Landscape PDF
 * with official RCNS branding, repeated table headers, non-splitting student rows, and totals row.
 */
export async function exportConsolidatedResultsToPdf(
  report: ConsolidatedResultReport
): Promise<void> {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const examTypeLabel = report.examType === 'midterm' ? 'Midterm Examination' : 'Quiz Examination';
  const generatedLabel = formatPakistanDateTime(report.generatedAtIso);
  const logoDataUrl = await loadLogoDataUrl();
  const papersSummary = report.papers.map((p) => p.title).join(', ');
  const trimmedPapers =
    papersSummary.length > 52 ? `${papersSummary.slice(0, 49)}...` : papersSummary;

  const drawHeader = () => {
    // Official gggg-style bordered college header box
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(15, 39, 68);
    doc.setLineWidth(0.55);
    doc.roundedRect(10, 6.5, pageWidth - 20, 22.5, 2, 2, 'FD');

    if (logoDataUrl) {
      doc.addImage(logoDataUrl, 'PNG', 13, 9.5, 16, 16);
    }
    const textX = logoDataUrl ? 32 : 14;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14.5);
    doc.setTextColor(15, 39, 68);
    doc.text('ROYAL COLLEGE OF NURSING SWAT', textX, 13.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(4, 120, 87);
    doc.text('Affiliated with Khyber Medical University (KMU) Peshawar', textX, 18.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.4);
    doc.setTextColor(15, 23, 42);
    doc.text('CONSOLIDATED EXAMINATION RESULT MASTER SHEET', textX, 23.4);

    const rightX = pageWidth - 13.5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.2);
    doc.setTextColor(15, 39, 68);
    doc.text(`${examTypeLabel}`, rightX, 12.2, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    doc.text(`Papers (${report.papers.length}): ${trimmedPapers}`, rightX, 16.8, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(15, 39, 68);
    doc.text(`Cohort: ${report.batch} • ${report.semester}   |   Session: ${report.academicSession}`, rightX, 21.3, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.setTextColor(51, 65, 85);
    doc.text(`Generated: ${generatedLabel}`, rightX, 25.6, { align: 'right' });
  };

  drawHeader();

  const headRow = [
    '#',
    'KMU Reg. No.',
    'Student Name',
    'Father Name',
    ...report.papers.map((p) => `${p.title}\n(/${p.maxMarks})`),
    'Obtained',
    'Max',
    'Overall %',
    'Grade',
  ];

  const bodyRows: Array<Array<string | number>> = report.rows.map((row) => [
    row.srNo,
    row.kmuRegistrationNo,
    row.studentName,
    row.fatherName,
    ...report.papers.map((p) => {
      const cell = row.paperScores[p.examId];
      if (cell?.status === 'absent') {
        return 'Absent';
      }
      if (!cell || cell.status === 'not_attempted' || cell.marks === null) {
        return 'Not Attempted';
      }
      return Number(cell.marks);
    }),
    row.totalObtainedMarks,
    row.totalMaximumMarks,
    `${row.overallPercentage.toFixed(2)}%`,
    row.grade,
  ]);

  const footRows: Array<Array<string | number>> =
    report.rows.length > 0 && report.papers.length > 0
      ? [
          [
            '',
            'TOTALS',
            `Total Students: ${report.rows.length}`,
            '',
            ...report.papers.map((p) => report.totals.paperSums[p.examId] ?? 0),
            report.totals.grandTotalObtained,
            report.totals.grandTotalMaximum,
            `${report.totals.cohortOverallPercentage.toFixed(2)}%`,
            report.totals.cohortGrade,
          ],
        ]
      : [];

  const totalColumns = headRow.length;
  const printableWidth = pageWidth - 20; // 277mm on A4 landscape
  const fixedColSum = 8 + 30 + 14 + 11 + 15 + 11; // #, KMU, Obtained, Max, Overall %, Grade = 89mm
  const remainingWidth = Math.max(100, printableWidth - fixedColSum);
  const paperCount = Math.max(1, report.papers.length);
  const nameFatherShare = Math.min(28, Math.max(18, remainingWidth * (paperCount > 5 ? 0.16 : 0.2)));
  const paperWidth = Math.max(
    14,
    (remainingWidth - nameFatherShare * 2) / paperCount
  );

  const columnStyles: Record<number, any> = {
    0: { halign: 'center', fontStyle: 'bold', cellWidth: 8 },
    1: { halign: 'left', fontStyle: 'bold', cellWidth: 30, textColor: [15, 39, 68] },
    2: { halign: 'left', fontStyle: 'bold', cellWidth: nameFatherShare, textColor: [15, 23, 42] },
    3: { halign: 'left', fontStyle: 'normal', cellWidth: nameFatherShare, textColor: [30, 41, 59] },
    [totalColumns - 4]: { halign: 'center', fontStyle: 'bold', cellWidth: 14, textColor: [15, 39, 68] },
    [totalColumns - 3]: { halign: 'center', fontStyle: 'bold', cellWidth: 11, textColor: [30, 41, 59] },
    [totalColumns - 2]: { halign: 'center', fontStyle: 'bold', cellWidth: 15, textColor: [4, 120, 87] },
    [totalColumns - 1]: { halign: 'center', fontStyle: 'bold', cellWidth: 11, textColor: [15, 23, 42] },
  };
  for (let i = 4; i < totalColumns - 4; i++) {
    columnStyles[i] = { halign: 'center', fontStyle: 'bold', cellWidth: paperWidth, textColor: [15, 39, 68] };
  }

  autoTable(doc, {
    head: [headRow],
    body: bodyRows,
    foot: footRows,
    startY: 31.5,
    tableWidth: printableWidth,
    margin: { top: 31.5, left: 10, right: 10, bottom: 26 },
    theme: 'grid',
    showHead: 'everyPage',
    showFoot: 'lastPage',
    rowPageBreak: 'avoid',
    styles: {
      fontSize: report.papers.length > 6 ? 6.8 : 7.8,
      cellPadding: 1.6,
      lineColor: [148, 163, 184],
      lineWidth: 0.25,
      textColor: [15, 23, 42],
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [15, 39, 68],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: report.papers.length > 6 ? 7 : 8,
      halign: 'center',
    },
    footStyles: {
      fillColor: [238, 245, 252],
      textColor: [15, 39, 68],
      fontStyle: 'bold',
      fontSize: report.papers.length > 6 ? 7 : 8,
      halign: 'center',
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles,
    didParseCell: (data) => {
      if (data.section === 'body') {
        if (data.cell.raw === 'Absent') {
          data.cell.styles.textColor = [185, 28, 28];
          data.cell.styles.fontStyle = 'bold';
        } else if (data.cell.raw === 'Not Attempted') {
          data.cell.styles.textColor = [71, 85, 105];
          data.cell.styles.fontStyle = 'bolditalic';
        }
      }
    },
    didDrawPage: (data) => {
      if (data.pageNumber > 1) {
        drawHeader();
      }
    },
  });

  // Draw official institutional signatures & clean page footer below without overlap
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    if (p === totalPages) {
      const sigLineY = pageHeight - 15;
      doc.setDrawColor(71, 85, 105);
      doc.setLineWidth(0.35);
      doc.line(18, sigLineY, 72, sigLineY);
      doc.line(pageWidth / 2 - 27, sigLineY, pageWidth / 2 + 27, sigLineY);
      doc.line(pageWidth - 72, sigLineY, pageWidth - 18, sigLineY);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);
      doc.text('Course Instructor / Examiner', 45, sigLineY + 4, { align: 'center' });
      doc.text('IT Incharge', pageWidth / 2, sigLineY + 4, { align: 'center' });
      doc.text('Principal', pageWidth - 45, sigLineY + 4, { align: 'center' });
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);
    doc.text(
      `Royal College of Nursing Swat • Consolidated Academic Result • Page ${p} of ${totalPages}`,
      pageWidth / 2,
      pageHeight - 4.5,
      { align: 'center' }
    );
  }

  doc.save(`${buildExportBaseFilename(report)}.pdf`);
}
