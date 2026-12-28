'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import {businessDate} from '@/lib/business-date';
import {LoadingSkeleton} from './loading-skeleton';

import {useState, useEffect, useRef} from 'react';
import {Modal, Field, Btn, Badge} from './ui';
import {money, uid, Line} from '@/lib/domain';
import {useStore} from './store';
import {Plus, Trash2, Check, AlertTriangle} from 'lucide-react';

export function IssueInvoiceModal({
  isOpen,
  onClose,
  draft,
  onIssued,
  initialPayments = [],
}: {
  isOpen: boolean;
  onClose: () => void;
  draft: {id: string; version: number; totalPaise: number; customerId: string};
  onIssued?: (invoice: any) => void;
  initialPayments?: Array<{account: string; method: string; amount: string}>;
}) {
  const {issueInvoiceApi, notify} = useStore();
  const [busy, setBusy] = useState(false);
  const [applyAdvance, setApplyAdvance] = useState(0);
  const [availableBalance, setAvailableBalance] = useState<number | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  useEffect(() => {
    if (!isOpen || !draft.customerId) return;
    let active = true;
    setAvailableBalance(null);
    setApplyAdvance(0);
    setBalanceLoading(true);
    fetch(`/api/sales/customers/${encodeURIComponent(draft.customerId)}/receivables`, {cache: 'no-store'})
      .then(async response => {
        if (!response.ok) throw new Error('Could not load customer balance');
        const data = await response.json();
        if (active && Number.isSafeInteger(data.availableAdvancePaise) && data.availableAdvancePaise >= 0) {
          setAvailableBalance(data.availableAdvancePaise / 100);
        }
      })
      .catch(() => {if (active) setAvailableBalance(null);})
      .finally(() => {if (active) setBalanceLoading(false);});
    return () => {active = false;};
  }, [isOpen, draft.customerId]);
  const [recordExcess, setRecordExcess] = useState(false);
  const [creditLimitOverride, setCreditLimitOverride] = useState(false);
  const [creditLimitReason, setCreditLimitReason] = useState('');
  const [paymentRows, setPaymentRows] = useState<
    Array<{account: 'Cash' | 'Bank'; method: 'Cash' | 'UPI' | 'BankTransfer' | 'Card'; amount: string; reference: string}>
  >(() => initialPayments.map(p => ({
    account: p.method === 'Cash' ? 'Cash' : 'Bank',
    method: (p.method === 'Cash' ? 'Cash' : p.method === 'Card' ? 'Card' : p.method === 'UPI' || p.method === 'GPay' ? 'UPI' : 'BankTransfer'),
    amount: p.amount, reference: '',
  })));
  const issuing = useRef(false);
  const issueAttempt = useRef<{fingerprint: string; key: string} | null>(null);

  if (!isOpen) return null;

  const totalPaise = draft.totalPaise || 0;
  const totalRupees = totalPaise / 100;
  const paymentTotal = paymentRows.reduce((sum, r) => sum + (parseFloat(r.amount) || 0), 0);
  const advanceTotal = applyAdvance || 0;
  const effectivePaid = paymentTotal + advanceTotal;
  const remainingDue = Math.max(0, totalRupees - effectivePaid);
  const excessAmount = Math.max(0, effectivePaid - totalRupees);
  const balanceLimit = Math.min(availableBalance ?? totalRupees, Math.max(0, totalRupees - paymentTotal));

  const addRow = () => {
    setPaymentRows((rows) => [...rows, {account: 'Bank', method: 'UPI', amount: '', reference: ''}]);
  };

  const removeRow = (index: number) => {
    setPaymentRows((rows) => rows.filter((_, i) => i !== index));
  };

  const updateRow = (index: number, field: string, value: any) => {
    setPaymentRows((rows) =>
      rows.map((row, i) => {
        if (i !== index) return row;
        const updated = {...row, [field]: value};
        if (field === 'account') {
          if (value === 'Cash') updated.method = 'Cash';
          else if (row.method === 'Cash') updated.method = 'UPI';
        } else if (field === 'method') {
          if (value === 'Cash') updated.account = 'Cash';
          else updated.account = 'Bank';
        }
        return updated;
      })
    );
  };

  const handleIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (issuing.current) return;
    for (const r of paymentRows) {
      const amt = parseFloat(r.amount) || 0;
      if (!/^\d+(?:\.\d{1,2})?$/.test(r.amount.trim()) || !Number.isFinite(amt) || Math.round(amt * 100) < 1) {
        notify('Enter a positive payment amount with up to two decimals, or remove the unused row for a credit invoice.');
        return;
      }
      if (amt > 0) {
        if (r.account === 'Cash' && r.method !== 'Cash') {
          notify('Cash account requires Cash payment method.');
          return;
        }
        if (r.account === 'Bank' && r.method === 'Cash') {
          notify('Bank account cannot use Cash payment method.');
          return;
        }
      }
    }

    if (!Number.isFinite(applyAdvance) || applyAdvance < 0 || advanceTotal > totalRupees) {
      notify('Customer advance applied cannot exceed the invoice total.');
      return;
    }

    if (availableBalance !== null && advanceTotal > availableBalance) {
      notify('Amount exceeds the customer balance available. Refresh and review the payment.');
      return;
    }

    const components = paymentRows
      .filter((r) => (parseFloat(r.amount) || 0) > 0)
      .map((r) => ({
        account: r.account,
        method: r.method,
        amountPaise: Math.round((parseFloat(r.amount) || 0) * 100),
        reference: r.reference.trim(),
      }));

    const fingerprint = JSON.stringify({draft, components, advanceTotal, recordExcess, creditLimitOverride, creditLimitReason});
    if (!issueAttempt.current || issueAttempt.current.fingerprint !== fingerprint) {
      issueAttempt.current = {fingerprint, key: `inv-issue-${crypto.randomUUID()}`};
    }
    issuing.current = true;
    setBusy(true);
    try {
      const res = await issueInvoiceApi(draft.id, {
        draftId: draft.id,
        expectedVersion: draft.version,
        paymentComponents: components,
        applyCustomerAdvancePaise: Math.round(advanceTotal * 100),
        recordExcessAsCustomerAdvance: recordExcess,
        creditLimitOverride,
        creditLimitOverrideReason: creditLimitReason.trim(),
        idempotencyKey: issueAttempt.current.key,
      });

      if (res.success) {
        notify('Invoice issued successfully.');
        onClose();
        onIssued?.(res.invoice);
      } else {
        if (res.error?.includes('credit limit') || res.error?.includes('Credit limit')) {
          setCreditLimitOverride(true);
          notify('Customer credit limit exceeded. Check the override box and specify a reason.');
        } else {
          notify(res.error || 'Failed to issue invoice.');
        }
      }
    } finally {
      issuing.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal title={`Issue Sales Invoice · ${draft.id}`} onClose={() => {if (!issuing.current) onClose();}} wide>
      <form onSubmit={handleIssue}>
        <div className="form-body stack">
          <div
            className="notice"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              backgroundColor: 'var(--card-bg, #f8f9fa)',
              padding: '1rem',
              borderRadius: '6px',
            }}
          >
            <div>
              <span style={{fontSize: '0.85rem', color: 'var(--muted, #666)'}}>Invoice Gross Total</span>
              <h2 style={{margin: '0.25rem 0 0 0', color: 'var(--primary, #1a73e8)'}}>{money(totalRupees)}</h2>
            </div>
            <div style={{textAlign: 'right'}}>
              <span style={{fontSize: '0.85rem', color: 'var(--muted, #666)'}}>Balance After Payment</span>
              <h3 style={{margin: '0.25rem 0 0 0', color: remainingDue > 0 ? 'var(--error, #e53935)' : 'var(--success, #2e7d32)'}}>
                {money(remainingDue)}
              </h3>
            </div>
          </div>

          <div className="stack">
            <Field label="Use customer balance (₹)" hint={balanceLoading ? 'Checking available balance…' : availableBalance === null ? 'Balance could not be loaded. The server will verify any amount you enter.' : `${money(availableBalance)} available to use or refund.`}>
              <input type="number" min="0" step="0.01" max={availableBalance === null ? totalRupees : Math.min(totalRupees, availableBalance)}
                disabled={balanceLoading || availableBalance === 0} value={applyAdvance || ''}
                onChange={e => setApplyAdvance(Math.max(0, Math.min(totalRupees, availableBalance ?? totalRupees, parseFloat(e.target.value) || 0)))} placeholder="0.00" />
            </Field>
            {availableBalance !== null && availableBalance > 0 && <div className="actions">
              <Btn secondary disabled={busy || balanceLimit <= 0} onClick={() => setApplyAdvance(Math.round(balanceLimit * 100) / 100)}>Use available balance</Btn>
              {availableBalance > advanceTotal && <small>{money(availableBalance - advanceTotal)} stays available on the customer account.</small>}
            </div>}
          </div>

          <div>
            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem'}}>
              <strong>Payment received at issue</strong>
              <Btn secondary onClick={addRow} style={{padding: '0.25rem 0.5rem', fontSize: '0.85rem'}}>
                <Plus size={14} /> Add payment line
              </Btn>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Method</th>
                    <th>Amount (₹)</th>
                    <th>Reference / Note</th>
                    <th style={{width: '40px'}} />
                  </tr>
                </thead>
                <tbody>
                  {paymentRows.map((row, idx) => (
                    <tr key={idx}>
                      <td>
                        <select
                          value={row.account}
                          onChange={(e) => updateRow(idx, 'account', e.target.value as 'Cash' | 'Bank')}
                        >
                          <option value="Cash">Cash (Cash drawer)</option>
                          <option value="Bank">Bank (Main account)</option>
                        </select>
                      </td>
                      <td>
                        <select
                          value={row.method}
                          onChange={(e) => updateRow(idx, 'method', e.target.value as any)}
                        >
                          {row.account === 'Cash' ? (
                            <option value="Cash">Cash</option>
                          ) : (
                            <>
                              <option value="UPI">UPI</option>
                              <option value="BankTransfer">Bank Transfer / IMPS / NEFT</option>
                              <option value="Card">Card</option>
                            </>
                          )}
                        </select>
                      </td>
                      <td>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="0.00"
                          value={row.amount}
                          onChange={(e) => updateRow(idx, 'amount', e.target.value)}
                        />
                      </td>
                      <td>
                        <input
                          placeholder="Transaction ref / UPI ID"
                          value={row.reference}
                          onChange={(e) => updateRow(idx, 'reference', e.target.value)}
                        />
                      </td>
                      <td>
                        {paymentRows.length > 1 && (
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => removeRow(idx)}
                            aria-label="Remove payment line"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {excessAmount > 0 && (
            <div className="notice" style={{backgroundColor: '#e8f5e9', borderLeft: '4px solid #4caf50'}}>
              <p style={{margin: '0 0 0.5rem 0'}}>
                <strong>Excess payment: {money(excessAmount)}</strong>
              </p>
              <label style={{display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer'}}>
                <input
                  type="checkbox"
                  checked={recordExcess}
                  onChange={(e) => setRecordExcess(e.target.checked)}
                />
                Record excess amount as reusable customer advance
              </label>
            </div>
          )}

          {creditLimitOverride && (
            <div className="notice full" style={{backgroundColor: '#fff3e0', borderLeft: '4px solid #ff9800'}}>
              <p style={{margin: '0 0 0.5rem 0', display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                <AlertTriangle size={18} color="#e65100" />
                <strong>Customer Credit Limit Override</strong>
              </p>
              <p style={{fontSize: '0.85rem', margin: '0 0 0.5rem 0'}}>
                This customer’s outstanding dues will exceed their configured credit limit. Provide an explicit justification for the audit trail.
              </p>
              <Field label="Override Reason *">
                <input
                  required
                  placeholder="e.g. Approved by Store Manager for high-value regular customer"
                  value={creditLimitReason}
                  onChange={(e) => setCreditLimitReason(e.target.value)}
                />
              </Field>
            </div>
          )}
        </div>

        <div className="form-actions">
          <Btn secondary disabled={busy} onClick={onClose}>
            Cancel
          </Btn>
          <Btn type="submit" disabled={busy}>
            {busy ? 'Issuing…' : 'Confirm & Issue Invoice'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

export function StockAllocationModal({
  isOpen,
  onClose,
  line,
  customerId,
  onSave,
}: {
  isOpen: boolean;
  onClose: () => void;
  line: Line;
  customerId: string;
  onSave: (allocations: any[], serials: string[]) => void;
}) {
  const {notify} = useStore();
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [lots, setLots] = useState<any[]>([]);
  const [serialsInStock, setSerialsInStock] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [allocRows, setAllocRows] = useState<
    Array<{lotId: string; reservationId?: string; quantity: number; serials: string[]}>
  >(() => {
    if ((line as any).stockAllocations && (line as any).stockAllocations.length > 0) {
      return (line as any).stockAllocations.map((a: any) => ({
        lotId: a.lotId,
        reservationId: undefined,
        quantity: a.quantity || 1,
        serials: a.serials || [],
      }));
    }
    return [];
  });

  const qtyRequired = line.qty || 1;

  useEffect(() => {
    if (!isOpen || !line.productId) return;
    let active = true;
    setLoading(true); setLoadError('');
    const params = new URLSearchParams({productId: line.productId});
    if (customerId) params.set('customerId', customerId);
    fetch(`/api/sales/stock-options?${params.toString()}`, {cache: 'no-store'})
      .then(async response => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || 'Unable to load available stock.');
        return payload;
      })
      .then((payload: any) => {
      const lotRows: any[] = payload.lots || [];
      const serialRows: any[] = payload.serials || [];
      if (!active) return;
      const availableLots = lotRows.filter(l => l.quantitySellable > 0).sort((a, b) =>
        String(a.receivedDate ?? '').localeCompare(String(b.receivedDate ?? '')) || String(a._id ?? a.id).localeCompare(String(b._id ?? b.id)));
      setLots(availableLots);
      setSerialsInStock(serialRows);

      // Open the picker with the oldest sellable lots. For serial-tracked
      // stock the cashier still chooses the exact physical units.
      if (!((line as any).stockAllocations || []).length) {
        let remaining = qtyRequired;
        const suggested: Array<{lotId: string; reservationId?: string; quantity: number; serials: string[]}> = [];
        for (const lot of availableLots) {
          if (remaining <= 0) break;
          const take = Math.min(remaining, lot.quantitySellable || 0);
          if (take <= 0) continue;
          suggested.push({lotId: lot._id || lot.id, quantity: take, serials: []});
          remaining -= take;
        }
        setAllocRows(suggested);
      }
    }).catch(error => { if (active) setLoadError(error instanceof Error ? error.message : 'Unable to load stock.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [isOpen, line.productId, customerId, reload]);

  if (!isOpen) return null;

  const totalAllocated = allocRows.reduce((sum, r) => sum + (r.quantity || 0), 0);
  const isSerialTracked = !!((line as any).isSerialTracked || lots.some(l => l.product?.isSerialTracked) || serialsInStock.length);

  const addAllocationRow = () => {
    if (!lots.length) {
      notify('No available stock lots found for this product.');
      return;
    }
    const usedKeys = new Set(allocRows.map(r => `lot:${r.lotId}`));
    const nextLot = lots.find(l => !usedKeys.has(`lot:${l._id || l.id}`));
    const defaultLot = nextLot?._id || nextLot?.id || '';
    if (!defaultLot) {
      notify('Every available stock source is already listed. Increase a listed quantity or choose another source.');
      return;
    }
    setAllocRows((rows) => [...rows, {lotId: defaultLot, quantity: 1, serials: []}]);
  };

  const autoAllocate = () => {
    if (!lots.length) {
      notify('No available lots to allocate from.');
      return;
    }
    let remaining = qtyRequired;
    const newRows: Array<{lotId: string; reservationId?: string; quantity: number; serials: string[]}> = [];
    for (const lot of lots) {
      if (remaining <= 0) break;
      const availableSerials = serialsInStock.filter(s => s.lotId === (lot._id || lot.id));
      const take = Math.min(remaining, lot.quantitySellable ?? 0, isSerialTracked ? availableSerials.length : remaining);
      if (take <= 0) continue;
      const lotSerials = isSerialTracked
        ? serialsInStock.filter((s) => (s.lotId === lot._id || s.lotId === lot.id)).slice(0, take).map((s) => s.serial || s.serialOriginal)
        : [];
      newRows.push({
        lotId: lot._id || lot.id,
        quantity: take,
        serials: lotSerials,
      });
      remaining -= take;
    }
    setAllocRows(newRows);
    notify(`Auto-allocated ${qtyRequired - remaining} of ${qtyRequired} unit(s).`);
  };

  const handleSave = () => {
    if (loading || loadError) { notify(loadError || 'Wait for stock to load.'); return; }
    if (totalAllocated !== qtyRequired) {
      notify(`Allocated quantity (${totalAllocated}) must equal line quantity (${qtyRequired}).`);
      return;
    }
    // Merge duplicate UI rows before submitting. The server intentionally
    // rejects repeated allocations for the same lot because otherwise a
    // retry could consume the same physical stock twice.
    const mergedBySource = new Map<string, typeof allocRows[number]>();
    for (const row of allocRows) {
      const key = `lot:${row.lotId}`;
      const previous = mergedBySource.get(key);
      if (previous) {
        mergedBySource.set(key, {
          ...previous,
          quantity: previous.quantity + row.quantity,
          serials: [...previous.serials, ...row.serials],
        });
      } else {
        mergedBySource.set(key, {...row, serials: [...row.serials]});
      }
    }
    const normalizedRows = [...mergedBySource.values()];
    const used = new Map<string, number>();
    for (const r of normalizedRows) {
      if (!Number.isInteger(r.quantity) || r.quantity <= 0) { notify('Enter a positive whole quantity.'); return; }
      const source = lots.find(l => (l._id || l.id) === r.lotId);
      const capacity = source?.quantitySellable ?? 0;
      const sourceKey = `lot:${r.lotId}`;
      used.set(sourceKey, (used.get(sourceKey) ?? 0) + r.quantity);
      if (!source || used.get(sourceKey)! > capacity) { notify('Selected quantity exceeds available stock. Reload the picker.'); return; }

      if (!r.lotId) {
        notify('Each allocation line must specify a stock lot.');
        return;
      }
      if (isSerialTracked && r.serials.length !== r.quantity) {
        notify(`Selected serials count (${r.serials.length}) must match allocated quantity (${r.quantity}) on lot ${r.lotId}.`);
        return;
      }
    }
    const allSerials = normalizedRows.flatMap((r) => r.serials);
    const normalized = allSerials.map(s => s.replace(/[^a-zA-Z0-9]/g, '').toLowerCase());
    if (new Set(normalized).size !== normalized.length || normalized.some(s => !s)) {
      notify('Select each serial only once.'); return;
    }
    onSave(normalizedRows, allSerials);
    onClose();
  };

  return (
    <Modal title={`Select stock · ${line.name}`} onClose={onClose} wide>
      <div className="form-body stack">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            backgroundColor: 'var(--card-bg, #f8f9fa)',
            padding: '0.75rem 1rem',
            borderRadius: '6px',
          }}
        >
          <div>
            <span>Line item quantity: <strong>{qtyRequired} unit(s)</strong></span>
            {isSerialTracked && <Badge>Serial Tracked</Badge>}
          </div>
          <div>
            <span>Allocated: </span>
            <strong style={{color: totalAllocated === qtyRequired ? 'var(--success, #2e7d32)' : 'var(--error, #e53935)'}}>
              {totalAllocated} / {qtyRequired}
            </strong>
          </div>
        </div>

        {loadError && <div role="alert" className="notice">{loadError} <Btn secondary onClick={() => setReload(n => n + 1)}>Retry stock loading</Btn></div>}
        {loading ? (
          <LoadingSkeleton compact label="Loading available stock lots…" />
        ) : (
          <>
            <div style={{display: 'flex', flexWrap: 'wrap', gap: '0.5rem', justifyContent: 'flex-end'}}>
              <Btn secondary onClick={autoAllocate}>
                Choose oldest stock (FIFO)
              </Btn>
              <Btn secondary onClick={addAllocationRow}>
                <Plus size={14} /> Add allocation row
              </Btn>
            </div>
            <p className="muted" style={{margin: 0}}>
              FIFO suggests the oldest received stock. You may select a different lot or serial before confirming.
            </p>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Stock lot</th>
                    <th>Available</th>
                    <th>Allocate Qty</th>
                    {isSerialTracked && <th>Serials</th>}
                    <th style={{width: '40px'}} />
                  </tr>
                </thead>
                <tbody>
                  {allocRows.map((row, idx) => {
                    const lot = lots.find((l) => (l._id || l.id) === row.lotId);
                    return (
                      <tr key={idx}>
                        <td>
                          <select
                            value={row.lotId}
                            onChange={(e) => {
                              const val = e.target.value;
                              setAllocRows((rs) =>
                                rs.map((r, i) => i === idx ? {...r, lotId: val, reservationId: undefined, serials: []} : r)
                              );
                            }}
                          >
                            <optgroup label="Available Stock Lots">
                              {lots.map((l) => (
                                <option key={l._id || l.id} value={l._id || l.id}>
                                  Lot {l.batchNumber || (l._id || l.id).slice(-6)} · {l.receivedDate || 'Opening'} · Cost {money((l.costPaise || 0) / 100)} · {l.quantitySellable} sellable
                                </option>
                              ))}
                            </optgroup>
                          </select>
                          {!row.reservationId && lot && (
                            <small className="muted">
                              Source {lot.sourceReference || 'Opening stock'} · received {lot.receivedDate || 'at opening'} · unit cost {money((lot.costPaise || 0) / 100)}
                            </small>
                          )}
                        </td>
                        <td>{lot ? lot.quantitySellable : '—'}</td>
                        <td>
                          <input
                            type="number"
                            min="1"
                            max={qtyRequired}
                            value={row.quantity}
                            onChange={(e) => {
                              const q = parseInt(e.target.value, 10) || 1;
                              setAllocRows((rs) =>
                                rs.map((r, i) => (i === idx ? {...r, quantity: q, serials: []} : r))
                              );
                            }}
                          />
                        </td>
                        {isSerialTracked && (
                          <td>
                            <div className="stack">
                              {serialsInStock.filter(s => s.lotId === row.lotId).map(s => s.serialOriginal ?? s.serial ?? s.serialNormalized).map((serial: string) => <label key={serial}>
                                <input type="checkbox" checked={row.serials.includes(serial)} onChange={event => {
                                  const checked = event.target.checked;
                                  setAllocRows(rows => rows.map((r, i) => i === idx ? {...r, serials: checked
                                    ? [...r.serials, serial] : r.serials.filter(s => s !== serial)} : r));
                                }} /> {serial}
                              </label>)}
                              <small>{row.serials.length} / {row.quantity} selected</small>
                            </div>
                          </td>
                        )}
                        <td>
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => setAllocRows((rs) => rs.filter((_, i) => i !== idx))}
                          >
                            <Trash2 size={15} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {!allocRows.length && (
                    <tr>
                      <td colSpan={isSerialTracked ? 5 : 4} style={{textAlign: 'center', padding: '1rem', color: 'var(--muted, #666)'}}>
                        No stock lots allocated. Click &quot;Auto-allocate FIFO&quot; or &quot;Add allocation row&quot;.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="form-actions">
        <Btn secondary onClick={onClose}>
          Cancel
        </Btn>
        <Btn disabled={loading || !!loadError || totalAllocated !== qtyRequired} onClick={handleSave}>
          Use selected stock
        </Btn>
      </div>
    </Modal>
  );
}

export function CustomerReceiptModal({
  isOpen,
  onClose,
  invoice,
  onSuccess,
}: {
  isOpen: boolean;
  onClose: () => void;
  invoice: {id: string; customerId: string; dueAmount: number};
  onSuccess?: () => void;
}) {
  const {recordCustomerReceiptApi, notify} = useStore();
  const [busy, setBusy] = useState(false);
  const [account, setAccount] = useState<'Cash' | 'Bank'>('Cash');
  const [method, setMethod] = useState<'Cash' | 'UPI' | 'BankTransfer' | 'Card'>('Cash');
  const [amount, setAmount] = useState<string>(() => invoice.dueAmount > 0 ? invoice.dueAmount.toFixed(2) : '');
  const [reference, setReference] = useState('');
  const [date, setDate] = useState(businessDate());

  if (!isOpen) return null;

  const handleRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    const numAmt = parseFloat(amount) || 0;
    if (numAmt <= 0) {
      notify('Enter a positive receipt amount.');
      return;
    }
    if (numAmt - invoice.dueAmount > 0.005) {
      notify(`Enter ${money(invoice.dueAmount)} or less. Record any extra amount separately as a customer advance.`);
      return;
    }

    setBusy(true);
    try {
      const amountPaise = Math.round(numAmt * 100);
      const res = await recordCustomerReceiptApi({
        customerId: invoice.customerId,
        date,
        components: [{
          account,
          method,
          amountPaise,
          reference: reference.trim(),
        }],
        allocations: [{
          targetType: 'Invoice',
          targetId: invoice.id,
          amountPaise,
        }],
        recordExcessAsCustomerAdvance: false,
        notes: `Receipt applied to invoice ${invoice.id}`,
        idempotencyKey: `rcpt-${Date.now()}-${uid('IDEM')}`,
      });

      if (res.success) {
        notify('Customer payment receipt recorded.');
        onClose();
        onSuccess?.();
      } else {
        notify(res.error || 'Failed to record customer receipt.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Record Customer Receipt · ${invoice.id}`} onClose={onClose}>
      <form onSubmit={handleRecord}>
        <div className="form-body form-grid">
          <div className="notice full">
            Remaining invoice balance: <strong>{money(invoice.dueAmount)}</strong>. You can record the full amount or a partial payment.
          </div>
          <Field label="Receipt Date *">
            <input required type="date" max={businessDate()} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Amount (₹) *">
            <input
              required
              type="number"
              min="0.01"
              max={invoice.dueAmount}
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>
          <Field label="Receiving Account">
            <select
              value={account}
              onChange={(e) => {
                const acc = e.target.value as 'Cash' | 'Bank';
                setAccount(acc);
                if (acc === 'Cash') setMethod('Cash');
                else if (method === 'Cash') setMethod('UPI');
              }}
            >
              <option value="Cash">Cash (Cash drawer)</option>
              <option value="Bank">Bank (Main account)</option>
            </select>
          </Field>
          <Field label="Payment Method">
            <select value={method} onChange={(e) => setMethod(e.target.value as any)}>
              {account === 'Cash' ? (
                <option value="Cash">Cash</option>
              ) : (
                <>
                  <option value="UPI">UPI</option>
                  <option value="BankTransfer">Bank Transfer / NEFT</option>
                  <option value="Card">Card</option>
                </>
              )}
            </select>
          </Field>
          <Field label="Payment Reference / Note">
            <input
              placeholder="e.g. UPI Ref / Cheque No"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </Field>
        </div>
        <div className="form-actions">
          <Btn secondary disabled={busy} onClick={onClose}>
            Cancel
          </Btn>
          <Btn type="submit" disabled={busy}>
            {busy ? 'Recording…' : 'Record Receipt'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

export function QuotationCancelModal({
  isOpen,
  onClose,
  quotationId,
  version,
  onSuccess,
}: {
  isOpen: boolean;
  onClose: () => void;
  quotationId: string;
  version: number;
  onSuccess?: () => void;
}) {
  const {cancelQuotationApi, notify} = useStore();
  const [reason, setReason] = useState('Customer declined or expired');
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  return (
    <Modal title={`Cancel Quotation · ${quotationId}`} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!reason.trim()) return notify('Reason is required.');
          setBusy(true);
          try {
            const res = await cancelQuotationApi(quotationId, version, reason.trim());
            if (res.success) {
              notify('Quotation cancelled.');
              onClose();
              onSuccess?.();
            } else {
              notify(res.error || 'Failed to cancel quotation.');
            }
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="form-body">
          <p>This quotation will be marked as cancelled. No stock or payments are affected.</p>
          <Field label="Reason for cancellation *">
            <input required autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
        <div className="form-actions">
          <Btn secondary disabled={busy} onClick={onClose}>
            Keep quotation
          </Btn>
          <Btn danger type="submit" disabled={busy}>
            {busy ? 'Cancelling…' : 'Confirm Cancel'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

export function QuotationReopenModal({
  isOpen,
  onClose,
  quotationId,
  version,
  onSuccess,
}: {
  isOpen: boolean;
  onClose: () => void;
  quotationId: string;
  version: number;
  onSuccess?: () => void;
}) {
  const {reopenQuotationApi, notify} = useStore();
  const [validUntil, setValidUntil] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Kolkata'}).format(d);
  });
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  return (
    <Modal title={`Reopen Quotation · ${quotationId}`} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!validUntil || validUntil < businessDate()) return notify('Validity date must be today or later.');
          setBusy(true);
          try {
            const res = await reopenQuotationApi(quotationId, version, validUntil);
            if (res.success) {
              notify('Quotation reopened successfully.');
              onClose();
              onSuccess?.();
            } else {
              notify(res.error || 'Failed to reopen quotation.');
            }
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="form-body">
          <p>Reopening will restore the quotation to Draft status so it can be edited, shared, or converted.</p>
          <Field label="New Validity Date *">
            <input required type="date" min={businessDate()} value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
          </Field>
        </div>
        <div className="form-actions">
          <Btn secondary disabled={busy} onClick={onClose}>
            Cancel
          </Btn>
          <Btn type="submit" disabled={busy}>
            {busy ? 'Reopening…' : 'Reopen Quotation'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

export function InvoiceCancelModal({
  isOpen,
  onClose,
  invoiceId,
  version,
  onSuccess,
}: {
  isOpen: boolean;
  onClose: () => void;
  invoiceId: string;
  version: number;
  onSuccess?: () => void;
}) {
  const {cancelInvoiceDraftApi, notify} = useStore();
  const [reason, setReason] = useState('Draft discarded by user');
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  return (
    <Modal title={`Cancel Invoice Draft · ${invoiceId}`} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!reason.trim()) return notify('Reason is required.');
          setBusy(true);
          try {
            const res = await cancelInvoiceDraftApi(invoiceId, version, reason.trim());
            if (res.success) {
              notify('Invoice draft cancelled.');
              onClose();
              onSuccess?.();
            } else {
              notify(res.error || 'Failed to cancel draft.');
            }
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="form-body">
          <p>Cancel this unissued invoice draft? It has no financial posting or stock deductions.</p>
          <Field label="Reason for cancellation *">
            <input required autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
        </div>
        <div className="form-actions">
          <Btn secondary disabled={busy} onClick={onClose}>
            Keep draft
          </Btn>
          <Btn danger type="submit" disabled={busy}>
            {busy ? 'Cancelling…' : 'Cancel Draft'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}
