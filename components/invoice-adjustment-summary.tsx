import type {Bill} from '@/lib/domain';
import {money} from '@/lib/domain';

export default function InvoiceAdjustmentSummary({bill}: {bill: Bill}) {
  const summary = bill.invoiceAdjustmentSummary;
  if (!summary?.hasAdjustments) return null;
  return <article className="invoice-paper invoice-adjustment-paper" style={{breakBefore: 'page', padding: '32px', color: '#111827', fontFamily: 'Arial, sans-serif'}}>
    <h2 style={{fontSize: 22, marginBottom: 8}}>Invoice adjustment summary</h2>
    <p>Original invoice: <strong>{summary.invoiceNumber}</strong></p>
    <table style={{width: '100%', borderCollapse: 'collapse', margin: '20px 0'}}><tbody>
      {[
        ['Original invoice amount', summary.originalTotalPaise],
        [summary.adjustmentTotalPaise < 0 ? 'Net reduction' : 'Net adjustment', summary.adjustmentTotalPaise],
        ['Adjusted invoice value', summary.effectiveTotalPaise],
      ].map(([label, value]) => <tr key={label}><th style={{textAlign: 'left', padding: 10, border: '1px solid #374151'}}>{label}</th><td style={{textAlign: 'right', padding: 10, border: '1px solid #374151'}}>{money(Number(value) / 100)}</td></tr>)}
    </tbody></table>
    {!summary.recordsLoaded ? <p>Load the adjustment records before printing or downloading.</p> : summary.adjustments.map(row => <div key={row.id} style={{borderBottom: '1px solid #9ca3af', padding: '12px 0', overflowWrap: 'anywhere'}}>
      <strong>{row.reference} · {row.date} · {money(row.totalPaise / 100)}</strong>
      <p style={{whiteSpace: 'pre-wrap'}}>{row.reason}</p>
      <p>{row.kind === 'Cancellation' ? 'Invoice cancelled' : row.taxPolicy === 'Taxable' ? 'Price and GST adjustment' : 'Financial adjustment · GST unchanged'} · GST change: {money(row.taxPaise / 100)}</p>
    </div>)}
    <p style={{marginTop: 20, fontSize: 12}}>Keep with the original invoice. This summary does not replace the original tax invoice. Payments, returns and available credit are recorded separately in the customer account.</p>
  </article>;
}
