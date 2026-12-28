'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import {markChangesSaved, requestDiscardChanges} from './unsaved-changes';
import {useEffect, useState} from 'react';
import {Btn, Card, Field} from './ui';
import {formatIssuedInvoiceNumber, type InvoiceSeries} from '@/lib/invoice-numbering';

type Series = {type: InvoiceSeries; prefix: string; label: string; next: number; preview: string | null};
type NumberSettings = {year: string; series: Series[]};

export default function InvoiceNumberSettings({isLive}: {isLive: boolean}) {
  const [data, setData] = useState<NumberSettings | null>(null);
  const [values, setValues] = useState<Partial<Record<InvoiceSeries, string>>>({});
  const [busy, setBusy] = useState<InvoiceSeries | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  function apply(result: NumberSettings) {
    setData(result);
    setValues(Object.fromEntries(result.series.map(row => [row.type, String(row.next)])));
  }
  async function load() {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/company/invoice-numbering', {cache: 'no-store'});
      const body = await res.json();
      if (!res.ok) throw Error(body.error || 'Could not load invoice numbering.');
      apply(body);
    } catch (error) {setError((error as Error).message);}
    finally {setLoading(false);}
  }
  useEffect(() => {if (isLive) void load();}, [isLive]);

  async function save(row: Series) {
    if (!data || busy) return;
    const next = Number(values[row.type]);
    if (!Number.isSafeInteger(next) || next < row.next) {
      setError('Enter a whole number at least as large as the current next number.'); return;
    }
    try {formatIssuedInvoiceNumber(row.prefix, data.year, next);}
    catch (error) {setError((error as Error).message); return;}
    setBusy(row.type); setError(''); setMessage('');
    try {
      const res = await fetch('/api/company/invoice-numbering', {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({year: data.year, type: row.type, next, expectedNext: row.next})});
      const body = await res.json();
      if (!res.ok) throw Error(body.error || 'Could not save invoice numbering.');
      setData(body);
      setValues(previous => ({...previous, [row.type]: String(body.series.find((entry: Series) => entry.type === row.type)?.next ?? next)}));
      markChangesSaved('[data-unsaved-scope="numbering-' + row.type + '"]');
      setMessage('Next number saved.');
    } catch (error) {setError((error as Error).message);}
    finally {setBusy(null);}
  }

  if (!isLive) return <Card title="Invoice numbering"><div className="body-pad">Connect a live company to configure its invoice series.</div></Card>;
  return <Card title="Invoice numbering" actions={<Btn secondary disabled={loading || !!busy} onClick={() => requestDiscardChanges(() => void load())}>Refresh</Btn>}>
    <div className="form-body stack">
      <p>Set the next number for each series in the current financial year. Existing invoices keep their numbers. Only move a sequence forward; use a higher starting number when continuing an existing series from another system.</p>
      {loading ? <p role="status">Loading invoice numbers…</p> : data && <>
        <strong>Financial year {data.year}</strong>
        <div className="form-grid">
          {data.series.map(row => {
            let preview = 'Invalid number';
            try {preview = formatIssuedInvoiceNumber(row.prefix, data.year, Number(values[row.type]));} catch {}
            return <div className="card body-pad stack" key={row.type} data-unsaved-scope={"numbering-" + row.type}>
              <h3>{row.label}</h3><small>Current next number: {row.preview || 'Series exhausted'}</small>
              <Field label="Next sequence number">
                <input type="number" min={row.next} step="1" value={values[row.type] ?? ''} disabled={!!busy} onChange={e => setValues(previous => ({...previous, [row.type]: e.target.value}))} />
              </Field>
              <div>Preview <strong>{preview}</strong></div>
              <Btn disabled={!!busy || preview === 'Invalid number' || Number(values[row.type]) < row.next} onClick={() => void save(row)}>{busy === row.type ? 'Saving…' : 'Save next number'}</Btn>
            </div>;
          })}
        </div>
        <div className="notice">All items must be marked Non-GST to use the NG series. Mixed or GST invoices use their normal sales or service series. Eligible cancelled numbers can be reused within their original financial year and tax classification.</div>
      </>}
      {error && <p role="alert" className="error">{error}</p>}
      {message && <p role="status">{message}</p>}
    </div>
  </Card>;
}
