'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';


import {useEffect, useRef, useState} from 'react';
import {useRouter} from '@/components/workspace-navigation';
import Link from '@/components/workspace-navigation';
import {ArrowUpRight, CircleAlert, Info, PackageCheck} from 'lucide-react';
import {money, uid} from '@/lib/domain';
import {businessDate} from '@/lib/business-date';
import {Btn, Field, Modal} from './ui';
import {useStore} from './store';

type Adjustment = { _id: string; adjustmentNumber?: string; invoiceNumber?: string; date?: string; reason: string; totalPaise: number;
  kind?: string; releasedBalancePaise?: number; taxPolicy?: string; taxableBasePaise?: number; taxPaise?: number; cgstPaise?: number; sgstPaise?: number; igstPaise?: number};
type RelatedInvoice = {_id: string; status: string; invoiceNumber?: string; issuedAt?: string; correctionPurpose?: string};
type Invoice = {_id: string; version: number; totalPaise: number; duePaise: number; adjustmentTotalPaise?: number;
  invoiceNumber?: string; customerId?: string;
  isCancelled?: boolean; replacementInvoiceId?: string; lines?: {lineId: string; quantity?: number; returnedQuantity?: number; taxTreatment?: string; taxBasisPoints?: number; lineType?: string; stockAllocations?: {lotId: string; quantity: number; serials?: string[]}[]; name?: string; description?: string; productSnapshot?: {name?: string}}[]};

export default function InvoiceCorrections({invoice, onSaved}: {invoice: Invoice; onSaved: () => void}) {
  const {notify, refreshMasterData, companySession} = useStore();
  const router = useRouter();
  const [open, setOpen] = useState<'correct' | 'history' | 'cancel' | 'replacement' | null>(null);
  const [history, setHistory] = useState<Adjustment[]>([]);
  const [historyTruncated, setHistoryTruncated] = useState(false);
  const [related, setRelated] = useState<RelatedInvoice[]>([]);
  const [canCorrect, setCanCorrect] = useState(false);
  const [canCancel, setCanCancel] = useState(false);
  const [releasableBalance, setReleasableBalance] = useState(0);
  const [cancelBlockedReason, setCancelBlockedReason] = useState('');
  const [originalInvoice, setOriginalInvoice] = useState<{_id: string; invoiceNumber?: string; archivedInvoiceNumber?: string} | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [direction, setDirection] = useState('reduce');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const taxableItems = invoice.lines?.filter(line => line.taxTreatment === 'Taxable' && (line.taxBasisPoints || 0) > 0) || [];
  const [taxPolicy, setTaxPolicy] = useState(taxableItems.length ? 'Taxable' : 'Commercial');
  const [lineId, setLineId] = useState(taxableItems.length === 1 ? taxableItems[0].lineId : '');
  const [goodsNotDelivered, setGoodsNotDelivered] = useState(false);
  const [reuseNumber, setReuseNumber] = useState(false);
  const [canReuseNumber, setCanReuseNumber] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const attempt = useRef<{fingerprint: string; key: string} | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setPreview(null);
    attempt.current = null;
    fetch(`/api/sales/invoices/${encodeURIComponent(invoice._id)}/corrections`, {cache: 'no-store'})
      .then(async response => {const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Could not load invoice history.'); return data;})
      .then(data => {if (active) {setHistory(data.adjustments || []); setHistoryTruncated(Boolean(data.historyTruncated)); setRelated(data.relatedInvoices || []); setCanCorrect(Boolean(data.canCorrect)); setCanCancel(Boolean(data.canCancel)); setCanReuseNumber(Boolean(data.canReuseNumber)); setReleasableBalance(data.releasableBalancePaise || 0); setCancelBlockedReason(data.cancelBlockedReason || ''); setOriginalInvoice(data.originalInvoice || null);}})
      .catch(error => {if (active) setError(error.message);})
      .finally(() => {if (active) setLoading(false);});
    return () => {active = false;};
  }, [invoice._id, invoice.version, companySession?.permissions?.invoiceCorrectionsAllowed]);

  function change() {setPreview(null); setError('');}
  function show(next: typeof open) {setReason(''); if (next !== 'history') setError(''); setPreview(null); setGoodsNotDelivered(false); setReuseNumber(false); attempt.current = null; setOpen(next);}
  async function request(path: string, body: object) {
    const response = await fetch(`/api/sales/invoices/${encodeURIComponent(invoice._id)}/${path}`, {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not save this change.');
    return data;
  }
  function operationKey(payload: object) {
    const fingerprint = JSON.stringify(payload);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = {fingerprint, key: uid('COR')};
    return attempt.current.key;
  }
  async function saved(message: string) {
    setOpen(null); notify(message); onSaved();
    window.dispatchEvent(new Event('itech:attention-refresh'));
    await refreshMasterData();
  }
  async function correction(apply: boolean) {
    setBusy(true); setError('');
    try {
      const value = Math.round(Number(amount) * 100);
      if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Enter an amount greater than zero.');
      const payload = {amountAdjustmentPaise: direction === 'reduce' ? -value : value, taxPolicy,
        ...(lineId ? {lineId} : {}), reason: reason.trim(), expectedVersion: invoice.version};
      if (!payload.reason) throw new Error('Enter a reason for this change.');
      const data = await request('corrections', {...payload, action: apply ? 'apply' : 'preview',
        ...(apply ? {idempotencyKey: operationKey(payload)} : {})});
      if (apply) await saved('Invoice adjustment saved.');
      else setPreview(data.preview || data);
    } catch (error) {setError(error instanceof Error ? error.message : 'Could not update invoice.');}
    finally {setBusy(false);}
  }
  async function cancel() {
    setBusy(true); setError('');
    try {
      const payload = {expectedVersion: invoice.version, reason: reason.trim(), goodsNotDelivered};
      const result = await request('cancel', {...payload, idempotencyKey: operationKey(payload)});
      await saved(result.releasedBalancePaise > 0
        ? `Invoice cancelled. ${money(result.releasedBalancePaise / 100)} available on the customer account.`
        : 'Invoice cancelled and removed from outstanding dues.');
    } catch (error) {setError(error instanceof Error ? error.message : 'Could not cancel invoice.');}
    finally {setBusy(false);}
  }
  async function replacement() {
    if (invoice.replacementInvoiceId && !isDiscarded(replacementInvoice)) {
      const linked = replacementInvoice;
      router.push(linked?.status === 'Draft' ? `/sales/new?edit=${encodeURIComponent(invoice.replacementInvoiceId)}` : `/sales/${encodeURIComponent(invoice.replacementInvoiceId)}`);
      return;
    }
    setBusy(true); setError('');
    try {
      const payload = {expectedVersion: invoice.version, ...(reuseNumber ? {reuseNumberConfirmed: true} : {})};
      const data = await request('replacement', {...payload, idempotencyKey: operationKey(payload)});
      const draftId = data.draft?._id || data.invoiceId || data.draftId;
      if (!draftId) throw new Error('Replacement was saved. Refresh invoice history before trying again.');
      const existing = related.find(item => item._id === draftId);
      const status = data.status || existing?.status || 'Draft';
      router.push(status === 'Draft' ? `/sales/new?edit=${encodeURIComponent(draftId)}` : `/sales/${encodeURIComponent(draftId)}`);
    } catch (error) {setError(error instanceof Error ? error.message : 'Could not create replacement.');}
    finally {setBusy(false);}
  }
  async function downloadAdjustment(item: Adjustment) {
    try {
      const {jsPDF} = await import('jspdf');
      const pdf = new jsPDF();
      const amount = (value: number | undefined) => `INR ${((value || 0) / 100).toFixed(2)}`;
      let y = 24;
      pdf.setFontSize(18); pdf.text('Invoice adjustment record', 18, y); y += 14;
      pdf.setFontSize(11);
      for (const text of [`Reference: ${item.adjustmentNumber || item._id}`, `Original invoice: ${item.invoiceNumber || invoice._id}`,
        `Posting date: ${item.date || ''}`, `Treatment: ${item.taxPolicy === 'Commercial' ? 'Financial adjustment; GST unchanged' : item.taxPolicy || 'Cancellation'}`,
        `Adjustment: ${amount(item.totalPaise)}`, `Value before GST change: ${amount(item.taxableBasePaise)}`,
        `GST change: ${amount(item.taxPaise)}`, `CGST: ${amount(item.cgstPaise)}; SGST: ${amount(item.sgstPaise)}; IGST: ${amount(item.igstPaise)}`,
        `Reason: ${item.reason}`, 'Keep this record with the original invoice. The original invoice has not been overwritten.']) {
        const lines: string[] = pdf.splitTextToSize(text, 170);
        for (const line of lines) {if (y > 275) {pdf.addPage(); y = 20;} pdf.text(line, 18, y); y += 6;}
        y += 3;
      }
      pdf.save(`${(item.adjustmentNumber || item._id).replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`);
    } catch {setError('Could not download the adjustment record. Please retry.');}
  }
  const effective = invoice.totalPaise + (invoice.adjustmentTotalPaise || 0);
  const canRecordMoreReturns = !invoice.lines?.length || invoice.lines.some(line => (line.quantity || 0) > (line.returnedQuantity || 0));
  const replacementInvoice = related.find(item => item._id === invoice.replacementInvoiceId);
  const isDiscarded = (item?: RelatedInvoice) => item?.status === 'Cancelled' && !item.invoiceNumber && !item.issuedAt;
  const hasReplacement = !!invoice.replacementInvoiceId && !isDiscarded(replacementInvoice);
  const cancellation = history.find(item => item.kind === 'Cancellation');
  return <>
    {!invoice.isCancelled && canRecordMoreReturns && <Btn secondary disabled={loading || !canCorrect} onClick={() => show('correct')}>Correct invoice</Btn>}
    {!loading && !canCorrect && <small className="invoice-action-hint">Invoice correction permission is required.</small>}
    {!invoice.isCancelled && !loading && canCancel && <Btn secondary className="invoice-cancel-action" disabled={busy} onClick={() => show('cancel')}>Cancel mistaken invoice</Btn>}
    {invoice.isCancelled && canCorrect && <Btn secondary disabled={busy || loading} onClick={() => hasReplacement ? void replacement() : show('replacement')}>{hasReplacement ? 'View replacement' : 'Use invoice details'}</Btn>}
    <Btn secondary onClick={() => show('history')}>Adjustment history</Btn>
    {invoice.isCancelled && cancellation && <div className="invoice-status-panel invoice-status-warning">
      <CircleAlert size={20} aria-hidden="true" />
      <div className="invoice-status-copy"><strong>Invoice cancelled</strong><p>{invoice.invoiceNumber || invoice._id} has no amount due.</p>
      {!!cancellation.releasedBalancePaise && <p>Payment moved to the customer account {money(cancellation.releasedBalancePaise / 100)}.</p>}</div>
      {!!cancellation.releasedBalancePaise && invoice.customerId && <Link className="invoice-status-link" href={`/customers/${encodeURIComponent(invoice.customerId)}`}>View customer balance <ArrowUpRight size={15} aria-hidden="true" /></Link>}
    </div>}
    {originalInvoice && <div className="invoice-status-panel">
      <Info size={20} aria-hidden="true" />
      <div className="invoice-status-copy"><strong>Linked invoice</strong><p>This invoice was created from an earlier bill.</p></div>
      <Link className="invoice-status-link" href={`/sales/${encodeURIComponent(originalInvoice._id)}`}>{originalInvoice.invoiceNumber || originalInvoice.archivedInvoiceNumber || originalInvoice._id} <ArrowUpRight size={15} aria-hidden="true" /></Link>
    </div>}
    {invoice.lines?.some(line => (line.returnedQuantity || 0) > 0) && <div className={`invoice-status-panel${canRecordMoreReturns ? '' : ' invoice-status-complete'}`}>
      {canRecordMoreReturns ? <Info size={20} aria-hidden="true" /> : <PackageCheck size={20} aria-hidden="true" />}
      <div className="invoice-status-copy">
        <strong>{canRecordMoreReturns ? 'Partly returned' : 'Fully returned'}</strong>
        <p>{canRecordMoreReturns ? 'You can still return the remaining items.' : 'The original invoice stays in your records.'}</p>
      </div>
      {related.filter(item => item.correctionPurpose === 'Exchange' && !isDiscarded(item)).map(item => (
        <Link key={item._id} className="invoice-status-link" href={item.status === 'Draft' ? `/sales/new?edit=${encodeURIComponent(item._id)}` : `/sales/${encodeURIComponent(item._id)}`}>
          {item.status === 'Draft' ? 'Open replacement draft' : 'View replacement invoice'} {item.invoiceNumber || ''}
          <ArrowUpRight size={15} aria-hidden="true" />
        </Link>
      ))}
    </div>}
    {error && !open && <div className="invoice-status-panel invoice-status-error" role="alert"><CircleAlert size={20} aria-hidden="true" /><div className="invoice-status-copy">{error}</div></div>}
    {open && <Modal title={open === 'correct' ? 'Correct invoice' : open === 'cancel' ? 'Cancel mistaken invoice' : open === 'replacement' ? 'Create replacement bill' : 'Invoice adjustment history'} onClose={() => {if (!busy) setOpen(null);}}>
      <div className="form-body stack">
        {open !== 'replacement' && <p>Current bill {money(effective / 100)} · Still to collect {money(invoice.duePaise / 100)}</p>}
        {open === 'replacement' ? <>
          <p>Replacing <strong>{invoice.invoiceNumber || invoice._id}</strong>, marked Cancelled.</p>
          <p>Review the items, prices and stock before issuing. The next number is used by default.</p>
          {canReuseNumber && <label className="check"><input type="checkbox" checked={reuseNumber} onChange={event => setReuseNumber(event.target.checked)} />
            Reuse {invoice.invoiceNumber || 'the cancelled number'}. I checked that reuse is permitted and no GST filing, IRN or e-way bill exists for this invoice.
          </label>}
        </> : open === 'history' ? <>
          {historyTruncated && <p>Showing the latest 200 adjustments. Use the customer statement or reports to review older entries.</p>}
          {loading ? <p>Loading history…</p> : history.length ? history.map(item => <div className="summary-row" key={item._id}>
            <span>{item.adjustmentNumber || item._id}<small style={{display: 'block'}}>{item.date} · {item.reason}</small>
              {!!item.releasedBalancePaise && <small style={{display: 'block'}}>Moved to customer balance {money(item.releasedBalancePaise / 100)}</small>}</span><strong>{money(item.totalPaise / 100)}</strong>
            <Btn secondary onClick={() => void downloadAdjustment(item)}>Download record</Btn>
          </div>) : <p>No adjustments recorded.</p>}
          {invoice.isCancelled && invoice.customerId && history.some(item => !!item.releasedBalancePaise) && <Link className="record-link" href={`/customers/${encodeURIComponent(invoice.customerId)}`}>Open customer account to use or refund the balance</Link>}
          {!!related.length && <><h3>Linked sales and drafts</h3>{related.map(item => <Link key={item._id} className="record-link" href={item.status === 'Draft' ? `/sales/new?edit=${encodeURIComponent(item._id)}` : `/sales/${encodeURIComponent(item._id)}`}>
            {item.invoiceNumber || item._id} · {item.status} · {item.correctionPurpose === 'Exchange' ? 'Exchange' : item.correctionPurpose === 'AdditionalItems' ? 'Additional items' : 'Replacement'}
          </Link>)}</>}
        </> : <>
          <small>Posts on {businessDate()}</small>
          {open === 'correct' ? <>
            <Field label="Change"><select value={direction} onChange={e => {setDirection(e.target.value); change();}}><option value="reduce">Reduce amount</option><option value="increase">Increase amount</option></select></Field>
            <Field label="Amount to change (₹)"><input type="text" inputMode="decimal" value={amount} onChange={e => {setAmount(e.target.value); change();}} /></Field>
            <Field label="GST"><select value={taxPolicy} onChange={e => {setTaxPolicy(e.target.value); if (e.target.value === 'Taxable') setLineId(taxableItems.length === 1 ? taxableItems[0].lineId : ''); change();}}><option value="Commercial">Keep GST as billed</option>{(taxableItems.length > 0 || taxPolicy === 'Taxable') && <option value="Taxable">Recalculate GST for the item</option>}</select></Field>
            {(taxPolicy === 'Taxable' ? taxableItems.length > 1 : (invoice.lines?.length || 0) > 1) && <Field label="Affected item"><select value={lineId} onChange={e => {setLineId(e.target.value); change();}}><option value="">{taxPolicy === 'Taxable' ? 'Choose taxable item' : 'Whole invoice'}</option>{(taxPolicy === 'Taxable' ? taxableItems : invoice.lines)?.map(line => <option key={line.lineId} value={line.lineId}>{line.name || line.productSnapshot?.name || line.description || line.lineId}</option>)}</select></Field>}
            {taxPolicy === 'Commercial' && !lineId && (invoice.lines?.length || 0) > 1 && <p>Select the affected item if it may be returned later. A whole-invoice adjustment on several items needs reconciliation before a later return.</p>}
            <p className="muted">Use the tax treatment approved for this adjustment. A price adjustment keeps the recorded stock and serials.</p>
          </> : !canCancel ? <p className="notice">{cancelBlockedReason || 'This invoice cannot be cancelled.'}</p> : <>
            {invoice.lines?.some(line => line.lineType === 'Product') && <div className="stack">
              <strong>Stock to restore</strong>
              <div className="table-wrap"><table>
                <thead><tr><th scope="col">Item</th><th scope="col">Quantity</th><th scope="col">Serial numbers</th></tr></thead>
                <tbody>{invoice.lines.filter(line => line.lineType === 'Product').map(line => (
                  <tr key={line.lineId}>
                    <td>{line.name || line.productSnapshot?.name || line.description || line.lineId}</td>
                    <td>{line.quantity}</td>
                    <td>{line.stockAllocations?.flatMap(lot => lot.serials || []).join(', ') || '—'}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            </div>}
            <div className="notice">
              <p>Sales and profit are reversed on the posting date. Any amount due on this bill is cleared.</p>
              {releasableBalance > 0 && <p><strong>{money(releasableBalance / 100)}</strong> becomes available in the customer profile. Use it on another bill or record a refund when you give the money back.</p>}
            </div>
            <label className="check"><input type="checkbox" checked={goodsNotDelivered} onChange={e => setGoodsNotDelivered(e.target.checked)} /> I confirm these goods were not delivered to the customer.</label>
          </>}
          {(open !== 'cancel' || canCancel) && <Field label="Reason"><textarea value={reason} maxLength={1000} onChange={e => {setReason(e.target.value); change();}} /></Field>}
          {preview && <div className="notice"><strong>Review change</strong>
            <p>Adjustment {money(preview.totalPaise / 100)} · GST change {money(preview.taxPaise / 100)}</p>
            <p>New bill value {money(preview.effectiveAfterPaise / 100)} · Still to collect {money(preview.dueAfterPaise / 100)}</p>
            {preview.customerCreditPaise > 0 && <p>Available on the customer account {money(preview.customerCreditPaise / 100)}</p>}
            {typeof preview.profitAdjustmentPaise === 'number' && <p>Profit change {money(preview.profitAdjustmentPaise / 100)}</p>}
            <p>The adjustment links to the original invoice. No stock or cash movement is recorded by this price change.</p>
          </div>}
        </>}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <div className="form-actions"><Btn secondary disabled={busy} onClick={() => setOpen(null)}>Close</Btn>
        {open === 'correct' && <Btn disabled={busy || !canCorrect} onClick={() => void correction(Boolean(preview))}>{busy ? 'Saving…' : preview ? 'Confirm adjustment' : 'Review adjustment'}</Btn>}
        {open === 'cancel' && canCancel && <Btn danger disabled={busy || !goodsNotDelivered || reason.trim().length < 3} onClick={() => void cancel()}>{busy ? 'Cancelling…' : 'Confirm cancellation'}</Btn>}
        {open === 'replacement' && <Btn disabled={busy} onClick={() => void replacement()}>{busy ? 'Opening…' : 'Create replacement draft'}</Btn>}
      </div>
    </Modal>}
  </>;
}
