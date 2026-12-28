'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';


import Link from '@/components/workspace-navigation';
import {useEffect, useState} from 'react';
import {Btn, Card, Empty, Field, PageHead} from './ui';
import {LoadingSkeleton} from './loading-skeleton';
import {useStore} from './store';

type RecordRow = {id: string; action: string; timestamp: string; entityType: string; entityId: string; reference: string};
type ActivityPage = {records: RecordRow[]; nextCursor: string | null};
const labels: Record<string, string> = {
  'invoice.issue': 'Invoice issued',
  'invoice.createDraft': 'Invoice draft created',
  'invoice.updateDraft': 'Invoice draft updated',
  'invoice.cancelDraft': 'Invoice draft discarded',
  InvoiceCancellation: 'Invoice cancelled',
  InvoiceCorrection: 'Invoice corrected',
  InvoiceFollowUpDraft: 'Follow-up invoice draft created',
  InvoiceReplacementDraft: 'Replacement draft created',
  'customerReturn.Create': 'Customer return recorded',
};
const entityRoutes: Record<string, string> = {
  invoice: '/sales', quotation: '/quotations', purchase: '/purchases',
  customer: '/customers', supplier: '/suppliers', product: '/inventory', dailyClosing: '/profit',
};
const words = (value: string) => value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ');
const dateTime = new Intl.DateTimeFormat('en-IN', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata'});

export default function Activity() {
  const {isLive, companySession} = useStore();
  const tenantId = companySession?.tenantId;
  return <CompanyActivity key={isLive ? tenantId : 'demo'} isLive={isLive} tenantId={tenantId} />;
}

function CompanyActivity({isLive, tenantId}: {isLive: boolean; tenantId?: string}) {
  const [limit, setLimit] = useState(20);
  const [date, setDate] = useState('');
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<ActivityPage | null>(null);
  const [error, setError] = useState('');
  const cursor = cursors[cursors.length - 1];

  useEffect(() => {
    if (!isLive || !tenantId) return;
    let current = true;
    const params = new URLSearchParams({limit: String(limit)});
    if (date) params.set('date', date);
    if (cursor) params.set('cursor', cursor);
    fetch('/api/company/activity?' + params, {cache: 'no-store'}).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load activity.');
      if (current) setPage(data);
    }).catch((err: Error) => {if (current) setError(err.message);});
    return () => {current = false;};
  }, [cursor, date, isLive, limit, revision, tenantId]);

  function refresh() {
    setPage(null);
    setError('');
    setCursors([null]);
    setRevision(value => value + 1);
  }

  return <>
    <PageHead title="Activity" description="Recent actions recorded for your company. Times are shown in India time."
      actions={isLive && <Btn secondary onClick={refresh}>Refresh</Btn>} />
    {!isLive ? <Card><Empty title="Activity is available in live companies" text="Connect your company to see recorded actions." /></Card> : <Card>
      <div className="toolbar body-pad">
        <Field label="Activity date">
          <input type="date" value={date} onChange={event => {setDate(event.target.value); refresh();}} />
        </Field>
        {date && <Btn secondary onClick={() => {setDate(''); refresh();}}>All dates</Btn>}
        <Field label="Items per page">
          <select value={limit} onChange={event => {setLimit(Number(event.target.value)); refresh();}}>
            <option value={10}>10</option><option value={20}>20</option><option value={50}>50</option>
          </select>
        </Field>
      </div>
      {error ? <div className="body-pad"><p role="alert">{error}</p><Btn secondary onClick={refresh}>Try again</Btn></div>
        : !page ? <LoadingSkeleton label="Loading activity…" variant="list" />
        : !page.records.length ? <Empty title="No activity recorded" text={date ? "Choose another date or select All dates." : "New company actions will appear here."} />
        : <>
          <div className="table-wrap"><table>
            <thead><tr><th>When</th><th>Activity</th><th>Record</th></tr></thead>
            <tbody>{page.records.map(row => {
              const route = Object.hasOwn(entityRoutes, row.entityType) ? entityRoutes[row.entityType] : undefined;
              const reference = route === '/profit' ? route + '?date=' + encodeURIComponent(row.entityId)
                : route && route + '/' + encodeURIComponent(row.entityId);
              return <tr key={row.id} data-record-href={reference || undefined}>
                <td>{dateTime.format(new Date(row.timestamp))}</td>
                <td>{(Object.hasOwn(labels, row.action) ? labels[row.action] : labels[row.entityType + '.' + row.action]) ||
                  (row.action.includes('.') ? words(row.action) : words(row.entityType) + ' · ' + words(row.action))}</td>
                <td>{reference ? <Link className="record-link" href={reference}>{row.reference}</Link> : row.reference}</td>
              </tr>;
            })}</tbody>
          </table></div>
          <div className="actions body-pad">
            <Btn secondary disabled={cursors.length === 1} onClick={() => {setPage(null); setCursors(items => items.slice(0, -1));}}>Previous</Btn>
            <span>Page {cursors.length}</span>
            <Btn secondary disabled={!page.nextCursor} onClick={() => {
              const next = page.nextCursor;
              if (next) {setPage(null); setCursors(items => [...items, next]);}
            }}>Next</Btn>
          </div>
        </>}
    </Card>}
  </>;
}
