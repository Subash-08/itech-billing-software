'use client';
import {useRef, useState} from 'react';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';
import {uid, money} from '@/lib/domain';
import {useStore} from './store';
import {Btn, Field, Modal} from './ui';
import {markChangesSaved} from './unsaved-changes';

export default function ReceiptAccountEditor({receipt, onSaved}: {receipt: any; onSaved: () => void}) {
  const {notify, refreshMasterData} = useStore();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [method, setMethod] = useState('Cash');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{fingerprint: string; key: string} | null>(null);
  if (receipt.isReversed || receipt.accountEditable === false || !receipt.components?.length) return null;
  async function save(event: React.FormEvent) {
    event.preventDefault();
    const dialog = (event.currentTarget as HTMLElement).closest('[role="dialog"]') as HTMLElement | null;
    if (busy) return;
    const body = {expectedVersion: receipt.accountVersion || 0, componentIndex: index, method,
      account: method === 'Cash' ? 'Cash' : 'Bank', reason};
    const fingerprint = JSON.stringify(body);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = {fingerprint, key: uid('RAC')};
    setBusy(true);
    try {
      const response = await fetch(`/api/sales/receipts/${receipt._id}/account`, {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...body, idempotencyKey: attempt.current!.key})});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not change this receipt.');
      markChangesSaved(dialog); setOpen(false); onSaved(); void refreshMasterData();
      window.dispatchEvent(new Event('itech:attention-refresh'));
      notify('Payment account updated. Amount and bill balance are unchanged.');
    } catch (error) {notify(error instanceof Error ? error.message : 'Could not change this receipt.');}
    finally {setBusy(false);}
  }
  return <><Btn secondary onClick={() => {setIndex(0); setMethod(receipt.components[0].method); setReason(''); attempt.current = null; setOpen(true);}}>Change account</Btn>
    {open && <Modal title="Change payment account" onClose={() => {if (!busy) setOpen(false);}}><form onSubmit={save}>
      <div className="form-body stack"><p>Correct where this payment was received. The amount and customer balance stay the same. Closed days cannot be changed.</p>
        <Field label="Payment component"><select value={index} onChange={event => {const i = +event.target.value; setIndex(i); setMethod(receipt.components[i].method);}}>
          {receipt.components.map((component: any, i: number) => <option key={i} value={i}>{component.account} · {component.method} · {money(component.amountPaise / 100)}</option>)}
        </select></Field>
        <Field label="Correct payment method"><select value={method} onChange={event => setMethod(event.target.value)}><option value="Cash">Cash</option><option value="UPI">Bank / GPay · UPI</option><option value="BankTransfer">Bank transfer</option><option value="Card">Card</option></select></Field>
        <Field label="Reason"><textarea required maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></Field>
      </div><div className="form-actions"><Btn secondary disabled={busy} onClick={() => setOpen(false)}>Cancel</Btn><Btn type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save payment account'}</Btn></div>
    </form></Modal>}</>;
}
