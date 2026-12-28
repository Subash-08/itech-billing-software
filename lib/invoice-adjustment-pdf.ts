import type {jsPDF} from 'jspdf';
import type {InvoiceAdjustmentSummary} from './invoice-liability';

/** Append a separate record; never redraw or replace the original tax invoice. */
export async function appendInvoiceAdjustmentPages(doc: jsPDF, summary?: InvoiceAdjustmentSummary) {
  if (!summary?.hasAdjustments) return;
  if (!summary.recordsLoaded) throw new Error('Load the invoice adjustment records before downloading.');
  const {autoTable} = await import('jspdf-autotable');
  const unit = (72 / 25.4) / doc.internal.scaleFactor;
  const margin = 14 * unit;
  const width = doc.internal.pageSize.getWidth();
  const currency = (paise: number) => 'INR ' + (paise / 100).toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  doc.addPage();
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(20);
  doc.text('Invoice adjustment summary', margin, 20 * unit);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text(doc.splitTextToSize('Original invoice: ' + summary.invoiceNumber, width - margin * 2), margin, 29 * unit);
  autoTable(doc, {startY: 37 * unit, margin: {left: margin, right: margin, bottom: 22 * unit}, theme: 'grid',
    body: [['Original invoice amount', currency(summary.originalTotalPaise)],
      [summary.adjustmentTotalPaise < 0 ? 'Net reduction' : 'Net adjustment', currency(summary.adjustmentTotalPaise)],
      ['Adjusted invoice value', currency(summary.effectiveTotalPaise)]],
    styles: {fontSize: 10, cellPadding: 3 * unit}, columnStyles: {1: {halign: 'right', fontStyle: 'bold'}}});
  const afterSummary = (doc as jsPDF & {lastAutoTable: {finalY: number}}).lastAutoTable.finalY;
  autoTable(doc, {startY: afterSummary + 6 * unit, margin: {left: margin, right: margin, top: 16 * unit, bottom: 22 * unit},
    head: [['Reference / date', 'Reason / treatment', 'Adjustment', 'GST change']],
    body: summary.adjustments.map(row => [row.reference + '\n' + row.date,
      row.reason + '\n' + (row.kind === 'Cancellation' ? 'Invoice cancelled' : row.taxPolicy === 'Taxable' ? 'Price and GST adjustment' : 'Financial adjustment; GST unchanged'),
      currency(row.totalPaise), currency(row.taxPaise)]),
    theme: 'grid', styles: {fontSize: 9, cellPadding: 2.5 * unit, overflow: 'linebreak'},
    headStyles: {fillColor: [35, 45, 65]}, columnStyles: {2: {halign: 'right'}, 3: {halign: 'right'}},
    didDrawPage() {doc.setFontSize(8); doc.setTextColor(60); doc.text(doc.splitTextToSize(
      'Keep with the original invoice. This summary does not replace the original tax invoice. Payments, returns and available credit are recorded separately in the customer account.',
      width - margin * 2), margin, doc.internal.pageSize.getHeight() - 14 * unit);}});
}
