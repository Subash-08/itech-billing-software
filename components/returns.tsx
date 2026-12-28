'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import {businessDate} from '@/lib/business-date';
import {effectiveInvoiceTotalPaise} from '@/lib/invoice-liability';

import {useState, useEffect, useRef} from 'react';
import Link from '@/components/workspace-navigation';
import {useSearchParams} from '@/components/workspace-navigation';
import {RotateCcw} from 'lucide-react';
import {ReturnRecord, uid, money, roundedTotal, balance, paid, credits} from '@/lib/domain';
import {processReturn, addPayment} from '@/lib/operations';
import {useStore} from './store';
import {PageHead, Card, Btn, Modal, Field, Badge, Empty, SearchBox, csvDownload} from './ui';

type ReturnsProps = {invoiceId?: string; embedded?: boolean; onClose?: () => void; onReturnSaved?: (record: any) => void | Promise<void>};

export default function Returns({invoiceId = '', embedded = false, onClose, onReturnSaved}: ReturnsProps = {}) {
  const {
    state,
    run,
    notify,
    isLive,
    recordSupplierReturnApi,
    reverseSupplierReturnApi,
    recordCustomerReturnApi,
    fetchInvoiceDetailApi,
    fetchInvoicesPage,
  } = useStore();
  const params = useSearchParams();
  const ref = invoiceId || params.get('reference') || '';

  const [form, setForm] = useState<any>(ref && !ref.startsWith('PUR') ? fresh('Customer', ref) : null);
  const lockedInvoiceReference = invoiceId || (form?.reference === ref ? ref : '');
  const [refund, setRefund] = useState(0);
  const [account, setAccount] = useState('Cash');
  const [q, setQ] = useState('');
  const [settle, setSettle] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const openedReference = useRef(ref);

  // Query navigation can reuse this mounted page. Open the newly requested bill.
  useEffect(() => {
    if (busy || openedReference.current === ref) return;
    openedReference.current = ref;
    setForm(ref && !ref.startsWith('PUR') ? fresh('Customer', ref) : null);
    setRefund(0);
  }, [ref, busy]);

  // Live invoice details for Customer returns
  const [liveInvoiceDetail, setLiveInvoiceDetail] = useState<any>(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveInvoices, setLiveInvoices] = useState<any[]>([]);
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [liveInvoicesLoading, setLiveInvoicesLoading] = useState(false);
  const [liveInvoicesError, setLiveInvoicesError] = useState('');
  const [returnQuote, setReturnQuote] = useState<any>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  const [quoteRevision, setQuoteRevision] = useState(0);
  const [detailError, setDetailError] = useState('');

  useEffect(() => {
    if (!isLive || form?.type !== 'Customer' || lockedInvoiceReference) return;
    let active = true;
    setLiveInvoicesLoading(true);
    setLiveInvoicesError('');
    const timer = setTimeout(() => {
      fetchInvoicesPage({view: 'list', limit: 20, status: 'Issued', search: invoiceSearch.trim() || undefined})
        .then(result => {if (active) setLiveInvoices(previous => [
          ...result.records.filter(record => record.status !== 'Cancelled'),
          ...previous.filter(record => record.id === form?.reference && !result.records.some(item => item.id === record.id)),
        ]);})
        .catch(error => {if (active) setLiveInvoicesError(error instanceof Error ? error.message : 'Could not load issued invoices.');})
        .finally(() => {if (active) setLiveInvoicesLoading(false);});
    }, invoiceSearch ? 250 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [isLive, form?.type, form?.reference, fetchInvoicesPage, lockedInvoiceReference, invoiceSearch]);

  // Reversal Modal State
  const [reversalModal, setReversalModal] = useState<{open: boolean; id: string; ref: string}>({
    open: false,
    id: '',
    ref: '',
  });
  const [reversalReason, setReversalReason] = useState('');
  const [reversalBusy, setReversalBusy] = useState(false);

  function fresh(returnType: 'Customer' | 'Supplier', reference = '') {
    return {
      id: uid(returnType === 'Customer' ? 'CN' : 'SRET'),
      type: returnType,
      reference,
      date: businessDate(),invoiceLineId: '',
      productId: '',
      qty: 1,
      serials: [] as string[],
      amount: 0,
      reason: '',
      disposition: returnType === 'Supplier' ? 'Return to supplier' : 'RestockSellable',
      settlement: 'CustomerCredit' as 'CustomerCredit' | 'RefundNow',
      refundAccount: 'Cash' as 'Cash' | 'Bank',
      refundMethod: 'Cash' as 'Cash' | 'UPI' | 'BankTransfer',
      refundReference: '',
      status: 'Completed',
      idempotencyKey: uid('IDEM'),
    };
  }

  // Ignore superseded responses; do not leave old invoice lines visible while loading.
  useEffect(() => {
    if (!form || form.type !== 'Customer' || !form.reference || !isLive) {setLiveInvoiceDetail(null); return;}
    let active = true;
    setLiveLoading(true); setLiveInvoiceDetail(null); setDetailError('');
    fetchInvoiceDetailApi(form.reference, 'invoice').then(data => {if (active) setLiveInvoiceDetail(data.invoice);})
      .catch(error => {if (active) setDetailError(error instanceof Error ? error.message : 'Could not load invoice.');})
      .finally(() => {if (active) setLiveLoading(false);});
    return () => {active = false;};
  }, [form?.reference, form?.type, isLive, fetchInvoiceDetailApi]);

  useEffect(() => {
    if (!isLive || form?.type !== 'Customer' || !form.reference || !form.invoiceLineId) {setReturnQuote(null); setQuoteLoading(false); return;}
    let active = true;
    const reference = form.reference, lineId = form.invoiceLineId, quantity = form.qty;
    setReturnQuote(null); setQuoteLoading(true); setQuoteError('');
    fetch('/api/sales/returns/preview', {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({invoiceId: reference, invoiceLineId: lineId, quantity})})
      .then(async response => {const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Could not calculate return credit.'); return data;})
      .then(data => {if (active) {
        setReturnQuote(data);
        setForm((current: any) => current?.reference === reference && current.invoiceLineId === lineId && current.qty === quantity
          ? {...current, amount: data.refundPaise / 100, serials: current.serials.filter((serial: string) => data.serials.includes(serial))} : current);
      }})
      .catch(error => {if (active) setQuoteError(error instanceof Error ? error.message : 'Could not calculate return credit.');})
      .finally(() => {if (active) setQuoteLoading(false);});
    return () => {active = false;};
  }, [isLive, form?.type, form?.reference, form?.invoiceLineId, form?.qty, quoteRevision]);

  const quoteReady = Boolean(returnQuote && returnQuote.invoiceId === form?.reference && returnQuote.invoiceLineId === form?.invoiceLineId && returnQuote.quantity === form?.qty && !quoteLoading && !quoteError);
  function closeReturn() {if (busy) return; setForm(null); if (embedded) onClose?.();}

  const original = form
    ? form.type === 'Customer'
      ? state.bills.find((b) => b.id === form.reference)
      : state.purchases.find((b) => b.id === form.reference)
    : undefined;

  const line = original?.lines.find((l) => l.productId === form?.productId);
  const list = state.returns.filter(
    (r) =>
      r.type === 'Customer' &&
      (r.id + r.reference + r.reason).toLowerCase().includes(q.toLowerCase())
  );

  // Computed customer return lines from authoritative source
  const customerLines = (
    liveInvoiceDetail?.lines ||
    (original as any)?.lines ||
    []
  ).map((l: any) => {
    const lineId = l.lineId || l.clientLineKey || l._id || l.id || l.productId;
    const name = l.productSnapshot?.name || l.serviceSnapshot?.name || l.name || l.description || 'Item';
    const lineType = l.lineType || (l.productId ? 'Product' : 'Service');
    const totalQty = l.quantity ?? l.qty ?? 1;
    const returnedQty = l.returnedQuantity ?? 0;
    const returnable = Math.max(0, totalQty - returnedQty);
    const isTracked = !!(l.productSnapshot?.isSerialTracked || (l.serials && l.serials.length > 0));
    const rawSerials = l.stockAllocations
      ? l.stockAllocations.flatMap((a: any) => a.serials)
      : l.serials || [];
    const lineTotalPaise = l.totalPaise ?? (roundedTotal({lines: [{...l, qty: 1}], inclusive: !!original?.inclusive}) * 100);
    const unitRate = totalQty > 0 ? lineTotalPaise / 100 / totalQty : lineTotalPaise / 100;

    return {
      lineId,
      productId: l.productId,
      name,
      lineType,
      totalQty,
      returnedQty,
      returnable,
      isTracked,
      serials: rawSerials,
      unitRate,
    };
  });

  useEffect(() => {
    if (!isLive || !liveInvoiceDetail || form?.type !== 'Customer' || form.invoiceLineId) return;
    const remaining = customerLines.filter((item: any) => item.returnable > 0);
    if (remaining.length === 1) selectCustomerLine(remaining[0].lineId);
  }, [isLive, liveInvoiceDetail, form?.invoiceLineId]);

  const selectedCustomerLine = customerLines.find((l: any) => l.lineId === form?.invoiceLineId);
  const unpaidDue = quoteReady ? returnQuote.invoiceDuePaise / 100 : liveInvoiceDetail
    ? (liveInvoiceDetail.duePaise ?? 0) / 100
    : original
    ? balance(state, original)
    : 0;
  const returnTotalAmount = quoteReady ? returnQuote.refundPaise / 100 : form?.amount || 0;
  const creditToDue = quoteReady ? returnQuote.creditToDuePaise / 100 : Math.min(returnTotalAmount, unpaidDue);
  const eligibleSurplusPaise = quoteReady ? returnQuote.eligibleSurplusPaise : Math.max(0, Math.round((returnTotalAmount - creditToDue) * 100));
  const eligibleSurplus = eligibleSurplusPaise / 100;
  const maxRefundAllowed = eligibleSurplus;

  function selectCustomerLine(lineId: string) {
    const found = customerLines.find((l: any) => l.lineId === lineId);
    if (!found || !form) return;
    const qty = 1;
    const amount = isLive ? 0 : Math.round(found.unitRate * qty * 100) / 100;
    setForm({
      ...form,
      invoiceLineId: lineId,
      productId: found.productId,
      qty,
      amount,
      disposition: !['Product', 'ConsumedPart'].includes(found.lineType) ? 'NoStock' : 'RestockSellable',
      serials: [],
    });
    setRefund(0);
  }

  function updateCustomerQty(qty: number) {
    if (!selectedCustomerLine || !form) return;
    const validQty = Math.min(selectedCustomerLine.returnable, Math.max(1, qty));
    const amount = isLive ? 0 : Math.round(selectedCustomerLine.unitRate * validQty * 100) / 100;
    setForm({
      ...form,
      qty: validQty,
      amount,
      serials: form.serials.slice(0, validQty),
    });
    setRefund(0);
  }

  function updateSupplierLine(productId: string, qty: number) {
    if (!form || !original) return;
    const l = original.lines.find((l) => l.productId === productId);
    setForm({
      ...form,
      productId,
      qty,
      serials: [],
      amount: l ? roundedTotal({lines: [{...l, qty}], inclusive: original.inclusive}) : 0,
    });
    setRefund(0);
  }

  async function handleExecuteReturn(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;

    if (form.type === 'Customer') {
      if (isLive) {
        if (!quoteReady || liveLoading || quoteLoading) {notify(quoteError || 'Wait for the current return preview before confirming.'); return;}
        if (!form.reference || !form.invoiceLineId || form.qty <= 0) {
          notify('Select an invoice, line, and valid return quantity.');
          return;
        }
        if (selectedCustomerLine?.isTracked && form.serials.length !== form.qty) {
          notify(`Select exactly ${form.qty} serial number(s) for this return.`);
          return;
        }
        setBusy(true);
        try {
          const isProduct = ['Product', 'ConsumedPart'].includes(selectedCustomerLine?.lineType);
          const stockDisposition = !isProduct
            ? 'NoStock'
            : (form.disposition === 'Quarantine' || form.disposition === 'Defective')
              ? 'Quarantine'
              : 'RestockSellable';

          const settlementMode = (!embedded && eligibleSurplus > 0 && form.settlement === 'RefundNow') ? 'RefundNow' : 'CustomerCredit';

          const refundComponents = settlementMode === 'RefundNow'
            ? [
                {
                  account: form.refundAccount as 'Cash' | 'Bank',
                  method: form.refundAccount === 'Cash' ? 'Cash' : (form.refundMethod as 'UPI' | 'BankTransfer'),
                  amountPaise: eligibleSurplusPaise,
                  reference: form.refundReference?.trim() || '',
                },
              ]
            : [];

          const payload = {
            invoiceId: form.reference,
            invoiceLineId: form.invoiceLineId,
            quantity: form.qty,
            serials: form.serials || [],
            date: businessDate(),
            expectedInvoiceVersion: returnQuote.invoiceVersion,
            reason: form.reason.trim(),
            stockDisposition,
            settlement: settlementMode,
            refundComponents,
            idempotencyKey: form.idempotencyKey,
          };

          const res = await recordCustomerReturnApi(payload);
          if (res.success) {
            notify('Customer return recorded successfully.');
            setForm(null);
            setRefund(0);
            await onReturnSaved?.(res.returnDoc);
            window.dispatchEvent(new Event('itech:attention-refresh'));
          } else {
            notify(res.error || 'Failed to record customer return.');
            if (res.error?.includes('Invoice changed')) setQuoteError(res.error);
          }
        } finally {
          setBusy(false);
        }
        return;
      }

      if (
        run(
          (s) => processReturn(s, form, refund, account),
          'Return recorded. Stock and balances updated. Profit is flagged for review.'
        )
      ) {
        setForm(null);
        setRefund(0);
      }
      return;
    }

    if (isLive) {
      setBusy(true);
      try {
        const res = await recordSupplierReturnApi({
          purchaseId: form.reference,
          date: form.date,
          reason: form.reason,
          stockCondition: form.disposition === 'Return to supplier' ? 'sellable' : 'defective',
          lines: [
            {
              productId: form.productId,
              quantity: form.qty,
              serials: form.serials.length ? form.serials : undefined,
            },
          ],
          idempotencyKey: form.idempotencyKey,
        });
        if (res.success) {
          notify('Supplier return recorded successfully.');
          setForm(null);
          setRefund(0);
        } else {
          notify(res.error || 'Failed to record supplier return.');
        }
      } finally {
        setBusy(false);
      }
      return;
    }

    if (
      run(
        (s) => processReturn(s, form, refund, account),
        'Return recorded. Stock and balances updated. Profit is flagged for review.'
      )
    ) {
      setForm(null);
      setRefund(0);
    }
  }

  async function handleExecuteReversal(e: React.FormEvent) {
    e.preventDefault();
    if (!reversalReason.trim()) return notify('Reason for reversal is required.');
    setReversalBusy(true);
    try {
      const res = await reverseSupplierReturnApi(reversalModal.id, reversalReason.trim());
      if (res.success) {
        notify('Supplier return reversed.');
        setReversalModal({open: false, id: '', ref: ''});
        setReversalReason('');
      } else {
        notify(res.error || 'Failed to reverse supplier return.');
      }
    } finally {
      setReversalBusy(false);
    }
  }

  return (
    <>
      {!embedded && <>
      <PageHead
        title="Customer returns & refunds"
        description="Return individual invoice items, restore eligible stock and settle the customer credit or refund."
        actions={
          <>
            <Btn onClick={() => setForm(fresh('Customer'))}>
              <RotateCcw size={16} /> Customer return
            </Btn>
          </>
        }
      />

      <Card>
        <div className="toolbar">
          <SearchBox value={q} onChange={setQ} placeholder="Search return or original document…" />
        </div>

        {list.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Adjustment</th>
                  <th>Original bill</th>
                  <th>Product / quantity</th>
                  <th>Reason</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((r: any) => (
                  <tr key={r.id || r._id} data-record-href={(r.reference || r.invoiceId || r.purchaseId) ? `${r.type === 'Customer' ? '/sales' : '/purchases'}/${r.reference || r.invoiceId || r.purchaseId}` : undefined}>
                    <td>
                      {r.id || r._id}
                      <small>
                        {r.type} · {r.date}
                      </small>
                    </td>
                    <td>
                      <Link
                        className="record-link"
                        href={`${r.type === 'Customer' ? '/sales' : '/purchases'}/${r.reference || r.invoiceId || r.purchaseId}`}
                      >
                        {r.reference || r.invoiceNumber || r.invoiceId || r.purchaseId}
                      </Link>
                    </td>
                    <td>
                      {state.products.find((p) => p.id === r.productId)?.name || r.productName || r.productId}
                      <small>
                        {r.qty || r.quantity} unit(s) · {r.disposition || (r.stockCondition === 'sellable' ? 'Restock' : 'Defective')}
                      </small>
                    </td>
                    <td className="wrap-cell">{r.reason}</td>
                    <td>{money(r.amount ?? (r.creditedAmountPaise ? r.creditedAmountPaise / 100 : 0))}</td>
                    <td>
                      <Badge>{r.isReversed ? 'Reversed' : r.status}</Badge>
                    </td>
                    <td>
                      <div className="actions">
                        {r.type === 'Supplier' && !r.isReversed && (
                          <button
                            type="button"
                            className="link-button"
                            onClick={() =>
                              setReversalModal({
                                open: true,
                                id: r.id || r._id,
                                ref: r.reference,
                              })
                            }
                          >
                            <RotateCcw size={13} style={{verticalAlign: 'middle', marginRight: '2px'}} /> Reverse return
                          </button>
                        )}
                        {r.status === 'Refund pending' && (
                          <button className="link-button" type="button" onClick={() => setSettle(r.reference)}>
                            Settle refund
                          </button>
                        )}
                        <button
                          className="link-button"
                          type="button"
                          onClick={() =>
                            csvDownload((r.id || r._id) + '.csv', [
                              ['Adjustment', 'Original bill', 'Date', 'Type', 'Product', 'Quantity', 'Amount', 'Reason'],
                              [r.id || r._id, r.reference, r.date, r.type, r.productId, r.qty, r.amount, r.reason],
                            ])
                          }
                        >
                          Export note
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title="No returns recorded"
            text="Start with an original invoice or purchase. Select the item, quantity and disposition."
            action={
              <Btn secondary onClick={() => setForm(fresh('Customer'))}>Record customer return</Btn>
            }
          />
        )}
      </Card>

      </>}

      {/* Return Creation Modal */}
      {form && (
        <Modal
          title={
            form.type === 'Customer'
              ? embedded ? 'Return old item' : 'Customer return and credit adjustment'
              : 'Return stock to supplier'
          }
          onClose={closeReturn}
          wide
        >
          <form onSubmit={handleExecuteReturn}>
            <div className="form-body stack">
              {detailError && <p role="alert" className="error">{detailError}</p>}
              {embedded && liveLoading && <p role="status">Loading original invoice items…</p>}
              {embedded && liveInvoiceDetail && !customerLines.some((item: {returnable: number}) => item.returnable > 0) && <p className="notice">This invoice has no items left to return. Close this form and select a saved return.</p>}
              {quoteError && <div role="alert" className="error">{quoteError} <Btn secondary disabled={quoteLoading || busy} onClick={() => setQuoteRevision(value => value + 1)}>Refresh preview</Btn></div>}
              {quoteLoading && <p role="status">Calculating the current return credit…</p>}
              <div className="form-grid">
                <Field label="Original document *">
                  {isLive && form.type === 'Customer' && !lockedInvoiceReference && <input type="search"
                    aria-label="Search invoices" placeholder="Search invoice number or customer…" value={invoiceSearch}
                    onChange={e => setInvoiceSearch(e.target.value)} />}
                  {form.type === 'Customer' && liveInvoicesError && <div role="alert" className="notice">{liveInvoicesError}</div>}
                  {lockedInvoiceReference ? <input readOnly value={(liveInvoiceDetail?.invoiceNumber || lockedInvoiceReference) + (liveInvoiceDetail ? ' · ' + money(effectiveInvoiceTotalPaise(liveInvoiceDetail) / 100) : '')} /> : <select
                    required
                    disabled={form.type === 'Customer' && liveInvoicesLoading}
                    value={form.reference}
                    onChange={(e) => {
                      setForm({
                        ...form,
                        reference: e.target.value,
                        invoiceLineId: '',
                        productId: '',
                        amount: 0,
                        serials: [],
                      });
                      setRefund(0);
                    }}
                  >
                    <option value="">{form.type === 'Customer' && liveInvoicesLoading ? 'Loading issued invoices…' : 'Select original bill'}</option>
                    {(form.type === 'Customer'
                      ? (isLive ? liveInvoices : state.bills.filter((b) => b.kind !== 'Quotation' && b.status === 'Issued'))
                      : state.purchases.filter(
                          (p) =>
                            p.status === 'Received' ||
                            p.receiptStatus === 'Received' ||
                            p.receiptStatus === 'PartlyReceived'
                        )
                    ).map((b) => (
                      <option key={b.id} value={b.id}>
                        {(b as any).invoiceNumber || b.id} · {money(form.type === 'Customer' ? (b as any).effectiveTotal ?? roundedTotal(b) : roundedTotal(b))}
                      </option>
                    ))}
                  </select>}
                </Field>

                {form.type === 'Customer' ? (
                  <Field label="Invoice Line *">
                    <select
                      required
                      disabled={liveLoading || !customerLines.length}
                      value={form.invoiceLineId}
                      onChange={(e) => selectCustomerLine(e.target.value)}
                    >
                      <option value="">{liveLoading ? 'Loading lines…' : 'Select invoice line'}</option>
                      {customerLines.map((l: any) => (
                        <option
                          key={l.lineId}
                          value={l.lineId}
                          disabled={l.returnable <= 0}
                        >
                          {l.name} · Line {l.lineId} ({l.returnable} of {l.totalQty} returnable)
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : (
                  <Field label="Product *">
                    <select
                      required
                      value={form.productId}
                      onChange={(e) => updateSupplierLine(e.target.value, 1)}
                    >
                      <option value="">Select item</option>
                      {original?.lines
                        .filter((l) => l.productId)
                        .map((l) => (
                          <option key={l.productId} value={l.productId}>
                            {l.name} · {l.qty} purchased
                          </option>
                        ))}
                    </select>
                  </Field>
                )}

                <Field label="Quantity to return *">
                  <input
                    type="number"
                    min="1"
                    max={form.type === 'Customer' ? (returnQuote?.returnableQuantity ?? selectedCustomerLine?.returnable ?? 1) : 999}
                    required
                    value={form.qty}
                    onChange={(e) => {
                      const val = +e.target.value;
                      if (form.type === 'Customer') {
                        updateCustomerQty(val);
                      } else {
                        updateSupplierLine(form.productId, val);
                      }
                    }}
                  />
                </Field>

                <Field label="Adjustment amount (INR) *">
                  <input
                    type="number"
                    min={form.type === 'Customer' ? 0 : 0.01}
                    step="0.01"
                    required
                    readOnly={form.type === 'Customer'}
                    value={form.type === 'Customer' && isLive && !quoteReady ? '' : form.amount}
                    onChange={(e) => setForm({...form, amount: +e.target.value})}
                  />
                </Field>

                <Field label="Stock condition / disposition">
                  {form.type === 'Customer' ? (
                    !['Product', 'ConsumedPart'].includes(selectedCustomerLine?.lineType) ? (
                      <input
                        readOnly
                        value="No stock adjustment (Service / charge line)"
                      />
                    ) : (
                      <select
                        value={form.disposition}
                        onChange={(e) => setForm({...form, disposition: e.target.value})}
                      >
                        <option value="RestockSellable">Restock (Sellable stock)</option>
                        <option value="Quarantine">Damaged / defective — do not sell</option>
                      </select>
                    )
                  ) : (
                    <select
                      value={form.disposition}
                      onChange={(e) => setForm({...form, disposition: e.target.value})}
                    >
                      <option value="Return to supplier">Return to supplier</option>
                      <option value="Defective return">Defective return</option>
                    </select>
                  )}
                </Field>

                <Field label="Reason *">
                  <input
                    required
                    value={form.reason}
                    onChange={(e) => setForm({...form, reason: e.target.value})}
                    placeholder="Defective item, wrong model, customer cancelled…"
                  />
                </Field>
              </div>

              {/* Serial selection if serialized */}
              {form.type === 'Customer' && selectedCustomerLine?.isTracked && (
                <Field label={`Select serial number(s) (${form.serials.length} of ${form.qty} selected) *`}>
                  <div className="serial-list">
                    {(quoteReady ? returnQuote.serials : selectedCustomerLine.serials).map((n: string) => (
                      <label key={n}>
                        <input
                          type="checkbox"
                          checked={form.serials.includes(n)}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              serials: e.target.checked
                                ? [...form.serials, n]
                                : form.serials.filter((x: string) => x !== n),
                            })
                          }
                        />
                        {n}
                      </label>
                    ))}
                  </div>
                </Field>
              )}

              {form.type === 'Supplier' && line && line.serials && line.serials.length > 0 && (
                <Field label="Original serial numbers">
                  <div className="serial-list">
                    {line.serials.map((n) => (
                      <label key={n}>
                        <input
                          type="checkbox"
                          checked={form.serials.includes(n)}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              serials: e.target.checked
                                ? [...form.serials, n]
                                : form.serials.filter((x: string) => x !== n),
                            })
                          }
                        />
                        {n}
                      </label>
                    ))}
                  </div>
                </Field>
              )}

              {/* Settlement Equation Notice */}
              {form.type === 'Customer' && form.reference && (!isLive || quoteReady) && (
                <div className="notice" style={{lineHeight: 1.6}}>
                  <strong>Settlement policy (Due-first):</strong>
                  <br />
                  • Total return credit: <strong>{money(returnTotalAmount)}</strong>
                  <br />
                  • Applied to offset unpaid invoice due: <strong>{money(creditToDue)}</strong> (Original unpaid due: {money(unpaidDue)})
                  <br />
                  {eligibleSurplus > 0 ? (
                    <span>
                      • Eligible surplus paid by customer: <strong style={{color: 'var(--success, #16a34a)'}}>{money(eligibleSurplus)}</strong>
                    </span>
                  ) : (
                    <span>
                      • Entire return credit offsets unpaid due. Remaining invoice due after return: <strong>{money(Math.max(0, unpaidDue - returnTotalAmount))}</strong>
                    </span>
                  )}
                </div>
              )}

              {/* Settlement Option for Surplus Paid Amount */}
              {form.type === 'Customer' && (
                eligibleSurplus > 0 && embedded ? (
                  <div className="notice"><strong>{money(eligibleSurplus)} available for the replacement</strong><p>Use this amount when issuing the replacement bill. Refund any remaining customer balance separately.</p></div>
                ) : eligibleSurplus > 0 ? (
                  <div className="stack-sm">
                    <Field label="How to settle the return">
                      <select
                        value={form.settlement}
                        onChange={(e) => setForm({...form, settlement: e.target.value as any})}
                      >
                        <option value="CustomerCredit">Keep {money(eligibleSurplus)} available on customer account</option>
                        <option value="RefundNow">Refund now (Disburse {money(eligibleSurplus)} immediately)</option>
                      </select>
                    </Field>

                    {form.settlement === 'RefundNow' && (
                      <div className="form-grid">
                        <Field label="Refund Account *">
                          <select
                            value={form.refundAccount}
                            onChange={(e) => {
                              const acc = e.target.value as 'Cash' | 'Bank';
                              setForm({
                                ...form,
                                refundAccount: acc,
                                refundMethod: acc === 'Cash' ? 'Cash' : 'BankTransfer',
                              });
                            }}
                          >
                            <option value="Cash">Cash in hand</option>
                            <option value="Bank">Bank account</option>
                          </select>
                        </Field>

                        {form.refundAccount === 'Bank' && (
                          <Field label="Payment Method *">
                            <select
                              value={form.refundMethod}
                              onChange={(e) => setForm({...form, refundMethod: e.target.value as any})}
                            >
                              <option value="BankTransfer">Bank transfer / NEFT / IMPS</option>
                              <option value="UPI">UPI</option>
                            </select>
                          </Field>
                        )}

                        <Field label="Payment Reference / UTR">
                          <input
                            placeholder="Optional transaction reference"
                            value={form.refundReference}
                            onChange={(e) => setForm({...form, refundReference: e.target.value})}
                          />
                        </Field>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-secondary" style={{fontSize: '13px'}}>
                    Return amount applied to the outstanding bill. No money paid out.
                  </div>
                )
              )}

              {form.type === 'Supplier' && original && (
                <div className="notice">
                  Adjusting against {original.id}. Unpaid balance: {money(balance(state, original))}.
                </div>
              )}
            </div>

            <div className="form-actions">
              <Btn secondary disabled={busy} onClick={closeReturn}>
                Cancel
              </Btn>
              <Btn type="submit" disabled={busy || (isLive && form.type === 'Customer' && (!quoteReady || liveLoading || Boolean(detailError)))}>
                {busy ? 'Processing…' : form.type === 'Customer' ? 'Confirm customer return' : 'Confirm supplier return'}
              </Btn>
            </div>
          </form>
        </Modal>
      )}

      {/* Reversal Confirmation Modal */}
      {reversalModal.open && (
        <Modal
          title={`Reverse Supplier Return · ${reversalModal.id}`}
          onClose={() => setReversalModal({open: false, id: '', ref: ''})}
        >
          <form onSubmit={handleExecuteReversal}>
            <div className="form-body">
              <p>
                Reversing this supplier return will restore the inventory stock back to its prior condition and
                reinstate any cancelled payables.
              </p>
              <Field label="Reason for reversal *">
                <input
                  required
                  autoFocus
                  placeholder="e.g. Return cancelled by supplier, erroneous return entry..."
                  value={reversalReason}
                  onChange={(e) => setReversalReason(e.target.value)}
                />
              </Field>
            </div>
            <div className="form-actions">
              <Btn secondary onClick={() => setReversalModal({open: false, id: '', ref: ''})}>
                Cancel
              </Btn>
              <Btn danger type="submit" disabled={reversalBusy}>
                {reversalBusy ? 'Reversing…' : 'Confirm return reversal'}
              </Btn>
            </div>
          </form>
        </Modal>
      )}

      {settle && (
        <Modal title="Settle pending refund" onClose={() => setSettle(null)}>
          <div className="form-body stack">
            <p>This settles the remaining refundable amount against {settle}.</p>
            <Field label="Account">
              <select value={account} onChange={(e) => setAccount(e.target.value)}>
                <option>Cash</option>
                <option>Bank account</option>
              </select>
            </Field>
          </div>
          <div className="form-actions">
            <Btn secondary onClick={() => setSettle(null)}>
              Cancel
            </Btn>
            <Btn
              onClick={() => {
                const r = state.returns.find((r) => r.reference === settle)!;
                const b =
                  r.type === 'Customer'
                    ? state.bills.find((b) => b.id === settle)!
                    : state.purchases.find((b) => b.id === settle)!;
                const amount = Math.max(
                  0,
                  paid(state, settle) - (roundedTotal(b) - credits(state, settle))
                );
                if (!amount) {
                  setSettle(null);
                  return;
                }
                if (
                  run((s) => {
                    const next = addPayment(s, {
                      id: uid('PAY'),
                      date: businessDate(),
                      direction: r.type === 'Customer' ? 'Out' : 'In',
                      account,
                      amount,
                      purpose: r.type === 'Customer' ? 'Customer refund' : 'Supplier refund',
                      reference: settle,
                      party: r.type === 'Customer' ? 'Customer' : 'Supplier',
                      note: 'Remaining refund settlement',
                    });
                    next.returns = next.returns.map((r) =>
                      r.reference === settle ? {...r, status: 'Completed'} : r
                    );
                    return next;
                  }, 'Refund settled.')
                ) {
                  setSettle(null);
                }
              }}
            >
              Settle refund
            </Btn>
          </div>
        </Modal>
      )}
    </>
  );
}
