import type {jsPDF} from 'jspdf';

/** Stamp invoice pages before appending separate adjustment records. */
export function stampCancelledInvoice(doc: jsPDF) {
  const activePage = doc.getCurrentPageInfo().pageNumber;
  for (let page = 1; page <= doc.getNumberOfPages(); page++) {
    doc.setPage(page);
    const {pageSize} = doc.internal;
    doc.saveGraphicsState();
    doc.setGState(doc.GState({opacity: 0.22}));
    doc.setTextColor(172, 51, 67);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(Math.min(64, pageSize.getWidth() * doc.internal.scaleFactor / 7.5));
    doc.text('CANCELLED', pageSize.getWidth() / 2, pageSize.getHeight() / 2, {align: 'center', angle: 24});
    doc.restoreGraphicsState();
  }
  doc.setPage(activePage);
}

