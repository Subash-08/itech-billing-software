'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import {useEffect,useRef,useState} from 'react';
import {money} from '@/lib/domain';
import {useBusinessDate} from './use-business-date';
import {useStore} from './store';
import {Modal,Field,Btn} from './ui';
export default function CustomerCreditAction({customerId,mode,onClose,onSaved}:{customerId:string;mode:'apply'|'refund';onClose:()=>void;onSaved:()=>void}) {
  const {allocateCustomerAdvanceApi,refundCustomerAdvanceApi,notify}=useStore();
  const date=useBusinessDate();
  const [data,setData]=useState<any>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[reload,setReload]=useState(0);
  const [balanceId,setBalanceId]=useState(''),[targetId,setTargetId]=useState(''),[amount,setAmount]=useState(''),[account,setAccount]=useState<'Cash'|'Bank'>('Cash'),[reason,setReason]=useState(''),[busy,setBusy]=useState(false);
  const submitting=useRef(false),attempt=useRef<{fingerprint:string;key:string}|null>(null);
  useEffect(()=>{
    let active=true;setLoading(true);setError('');
    fetch(`/api/sales/customers/${encodeURIComponent(customerId)}/receivables`,{cache:'no-store'}).then(async response=>{const body=await response.json();if(!response.ok)throw Error(body.error||'Could not load customer balance.');return body;}).then(body=>{
      if(!active)return;setData(body);setBalanceId(body.advances?.[0]?.id||'');setTargetId(body.receivables?.[0]?.id||'');attempt.current=null;
    }).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[customerId,reload]);
  const balance=data?.advances?.find((row:any)=>row.id===balanceId),target=data?.receivables?.find((row:any)=>row.id===targetId);
  const limit=mode==='apply'?Math.min(balance?.remainingAmountPaise||0,target?.remainingDuePaise||0):balance?.remainingAmountPaise||0;
  async function submit(event:React.FormEvent){
    event.preventDefault();if(submitting.current)return;
    const amountPaise=Math.round(Number(amount)*100);
    if(loading||!balance||!Number.isSafeInteger(balance.version)){setError('Refresh the available balance before continuing.');return;}
    if(!Number.isSafeInteger(amountPaise)||amountPaise<=0||amountPaise>limit){setError(`Enter an amount above zero and no more than ${money(limit/100)}.`);return;}
    if(mode==='apply'&&!target){setError('Choose an unpaid bill.');return;}
    if(mode==='refund'&&!reason.trim()){setError('Enter the reason for the refund.');return;}
    const payload=mode==='apply'?{expectedVersion:balance.version,allocations:[{targetType:target.targetType,targetId:target.targetId,amountPaise}],effectiveDate:date}:{expectedVersion:balance.version,account,amountPaise,refundDate:date,reason:reason.trim()};
    const fingerprint=JSON.stringify({customerId,mode,balanceId,payload});
    if(attempt.current?.fingerprint!==fingerprint)attempt.current={fingerprint,key:`customer-${mode}-${crypto.randomUUID()}`};
    submitting.current=true;setBusy(true);setError('');
    try{
      const body={...payload,idempotencyKey:attempt.current.key};
      const result=mode==='apply'?await allocateCustomerAdvanceApi(balanceId,body):await refundCustomerAdvanceApi(balanceId,body);
      if(!result.success){setError(result.error||'Could not confirm the transaction. Check the statement before recording it again.');return;}
      notify(mode==='apply'?'Customer credit applied. No cash or bank money moved.':'Customer refund recorded.');
      window.dispatchEvent(new Event('itech:attention-refresh'));onSaved();onClose();
    }finally{submitting.current=false;setBusy(false);}
  }
  return <Modal title={mode==='apply'?'Use customer balance on a bill':'Refund customer'} onClose={onClose}>
    <form onSubmit={submit}><div className="form-body stack">
      <p>{mode==='apply'?'Use the customer’s available balance to reduce what they owe.':'Record money you are actually returning to the customer. Cash or Bank/GPay will decrease.'}</p>
      {loading?<p role="status">Loading current balances…</p>:<>
        <Field label="Available balance"><select value={balanceId} onChange={e=>setBalanceId(e.target.value)}><option value="">Choose balance</option>{(data?.advances||[]).map((row:any)=><option key={row.id} value={row.id}>{row.advanceNumber||row.id} · {money(row.remainingAmountPaise/100)}</option>)}</select></Field>
        {!data?.advances?.length&&<p>No unused credit or advance is available.</p>}
        {mode==='apply'&&<Field label="Unpaid bill"><select value={targetId} onChange={e=>setTargetId(e.target.value)}><option value="">Choose bill</option>{(data?.receivables||[]).map((row:any)=><option key={row.id} value={row.id}>{row.reference} · due {money(row.remainingDuePaise/100)}</option>)}</select></Field>}
        <Field label="Amount (₹)" hint={`Maximum ${money(limit/100)}`}><input required type="number" min="0.01" step="0.01" max={limit/100} value={amount} onChange={e=>setAmount(e.target.value)}/></Field>
        {mode==='refund'&&<><Field label="Refund from"><select value={account} onChange={e=>setAccount(e.target.value as 'Cash'|'Bank')}><option value="Cash">Cash</option><option value="Bank">Bank / GPay</option></select></Field><Field label="Reason"><textarea required value={reason} onChange={e=>setReason(e.target.value)}/></Field></>}
        <small>Posting date {date}. Closed days stay unchanged.</small>
      </>}
      {error&&<div role="alert" className="error">{error}<div><Btn secondary disabled={busy} onClick={()=>setReload(n=>n+1)}>Refresh balances</Btn></div></div>}
    </div><div className="form-actions"><Btn secondary disabled={busy} onClick={onClose}>Cancel</Btn><Btn type="submit" disabled={busy||loading||limit<=0}>{busy?'Saving…':mode==='apply'?'Use on bill':'Record refund'}</Btn></div></form>
  </Modal>;
}
