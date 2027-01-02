'use client';
import {useEffect, useRef, useState} from 'react';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';
import Link from './workspace-navigation';
import {useStore} from './store';
import {Btn, Modal, SearchBox} from './ui';
import {money, uid, type Enquiry} from '@/lib/domain';

export default function EnquiryQuotations({enquiry, onClose}: {enquiry: Enquiry; onClose: () => void}) {
  const {isLive, state, notify} = useStore();
  const [available, setAvailable] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<{items: any[]; hasMore: boolean}>({items: [], hasMore: false});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const attempt = useRef<{id: string; version: number; key: string} | null>(null);
  const canChange = !['Won', 'Closed'].includes(enquiry.status);
  useEffect(() => {
    if (!isLive) return;
    let active = true;
    setLoading(true);
    const timer = setTimeout(async () => {
      setLoading(true); setError('');
      try {
        const params = new URLSearchParams({available: available ? '1' : '0', search, page: String(page)});
        const response = await fetch(`/api/enquiries/${enquiry.id}/quotations?${params}`);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not load quotations.');
        if (active) setData(result);
      } catch (error) {if (active) setError(error instanceof Error ? error.message : 'Could not load quotations.');}
      finally {if (active) setLoading(false);}
    }, 250);
    return () => {active = false; clearTimeout(timer);};
  }, [enquiry.id, isLive, available, search, page, revision]);
  async function attach(quote: any) {
    if (saving) return;
    if (attempt.current?.id !== quote._id || attempt.current?.version !== quote.version) attempt.current = {id: quote._id, version: quote.version, key: uid('EQL')};
    setSaving(true);
    try {
      const response = await fetch(`/api/enquiries/${enquiry.id}/quotations`, {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({quotationId: quote._id, expectedVersion: quote.version, idempotencyKey: attempt.current!.key})});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not link quotation.');
      notify('Quotation linked to this enquiry.'); setAvailable(false); setPage(1); setSearch(''); setRevision(value => value + 1);
    } catch (error) {notify(error instanceof Error ? error.message : 'Could not link quotation.');}
    finally {setSaving(false);}
  }
  const rows = isLive ? data.items : state.bills.filter(bill => bill.kind === 'Quotation' && bill.enquiryId === enquiry.id).map(bill => ({_id: bill.id, quotationNumber: bill.id, status: bill.status}));
  return <Modal title="Enquiry quotations" onClose={() => {if (!saving) onClose();}}><div className="form-body stack" data-unsaved-ignore>
    <p>Quotations are optional. Creating or linking one does not change stock, money or invoices.</p>
    {canChange && <div className="actions"><Link className="btn primary" href={`/quotations/new?enquiry=${enquiry.id}&customer=${enquiry.customerId}`}>Create quotation</Link>
      {isLive && <Btn secondary disabled={saving} onClick={() => {setAvailable(!available); setPage(1); setSearch('');}}>{available ? 'View linked quotations' : 'Attach existing quotation'}</Btn>}</div>}
    {isLive && <SearchBox value={search} onChange={value => {setSearch(value); setPage(1);}} placeholder="Search quotation number or notes" />}
    {error && <p role="alert">{error} <button type="button" className="text-link" onClick={() => setRevision(value => value + 1)}>Retry</button></p>}
    {loading ? <p role="status">Loading quotations…</p> : !error && <div className="stack">{rows.map(quote => <div className="actions" key={quote._id}>
      <Link className="text-link" href={'/quotations/' + quote._id}>{quote.quotationNumber || quote._id}</Link><span>{quote.status}{typeof quote.totalPaise === 'number' ? ' · ' + money(quote.totalPaise / 100) : ''}</span>
      {available && <Btn secondary disabled={saving} onClick={() => attach(quote)}>Link quotation</Btn>}
    </div>)}{!rows.length && <p>{available ? 'No unlinked quotations found for this customer.' : 'No quotations linked yet.'}</p>}</div>}
    {isLive && <div className="actions"><Btn secondary disabled={page === 1 || loading || saving} onClick={() => setPage(value => value - 1)}>Previous</Btn><span>Page {page}</span><Btn secondary disabled={!data.hasMore || loading || saving} onClick={() => setPage(value => value + 1)}>Next</Btn></div>}
  </div></Modal>;
}
