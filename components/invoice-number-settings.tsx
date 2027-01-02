'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import {markChangesSaved, requestDiscardChanges} from './unsaved-changes';
import {useEffect, useState} from 'react';
import {Btn, Card, Field} from './ui';
import {formatConfiguredInvoiceNumber, normalizeInvoicePrefix, type InvoiceSeries} from '@/lib/invoice-numbering';

type Series = {type: InvoiceSeries; prefix: string; label: string; next: number; version: number; preview: string | null};
type NumberSettings = {year: string; series: Series[]};

export default function InvoiceNumberSettings({isLive}: {isLive: boolean}) {
  const [data, setData] = useState<NumberSettings | null>(null);
  const [values, setValues] = useState<Partial<Record<InvoiceSeries, string>>>({});
  const [prefixes, setPrefixes] = useState<Partial<Record<InvoiceSeries, string>>>({});
  const [busy, setBusy] = useState<InvoiceSeries | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  function apply(result: NumberSettings) {
    setData(result);
    setValues(Object.fromEntries(result.series.map(row => [row.type, String(row.next)])));
    setPrefixes(Object.fromEntries(result.series.map(row => [row.type, row.prefix])));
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
    if (!Number.isSafeInteger(next) || next < 1 || (prefixes[row.type]?.trim().toUpperCase() === row.prefix && next < row.next)) {
      setError('Enter a whole number at least as large as the current next number.'); return;
    }
    let prefix: string;
    try {prefix = normalizeInvoicePrefix(prefixes[row.type] || ''); formatConfiguredInvoiceNumber(prefix, next);}
    catch (error) {setError((error as Error).message); return;}
    setBusy(row.type); setError(''); setMessage('');
    try {
      const res = await fetch('/api/company/invoice-numbering', {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({year: data.year, type: row.type, prefix, next, expectedNext: row.next, expectedPrefix: row.prefix, expectedVersion: row.version})});
      const body = await res.json();
      if (!res.ok) throw Error(body.error || 'Could not save invoice numbering.');
      setData(previous => previous ? {...previous, year: body.year, series: previous.series.map(entry => entry.type === row.type ? body.series.find((updated: Series) => updated.type === row.type) : entry)} : body);
      setValues(previous => ({...previous, [row.type]: String(body.series.find((entry: Series) => entry.type === row.type)?.next ?? next)}));
      setPrefixes(previous => ({...previous, [row.type]: prefix}));
      markChangesSaved('[data-unsaved-scope="numbering-' + row.type + '"]');
      setMessage('Prefix and next number saved. Existing bills are unchanged.');
    } catch (error) {setError((error as Error).message);}
    finally {setBusy(null);}
  }

  if (!isLive) return <Card title="Invoice numbering"><div className="body-pad">Connect a live company to configure its invoice series.</div></Card>;
  return <Card title="Invoice numbering" actions={<Btn secondary disabled={loading || !!busy} onClick={() => requestDiscardChanges(() => void load())}>Refresh</Btn>}>
    <div className="form-body stack">
      <p>Choose a printed prefix and next number for each series. They continue unchanged at year-end until you edit them. Existing bills keep their numbers. A prefix you used before continues from its next available number.</p>
      {loading ? <p role="status">Loading invoice numbers…</p> : data && <>
        <strong>Reporting financial year {data.year}</strong>
        <div className="form-grid">
          {data.series.map(row => {
            let preview = 'Invalid number';
            let validationError = '';
            try {preview = formatConfiguredInvoiceNumber(prefixes[row.type] || '', Number(values[row.type]));} catch (error) {validationError = (error as Error).message;}
            return <div className="card body-pad stack" key={row.type} data-unsaved-scope={"numbering-" + row.type}>
              <h3>{row.label}</h3><small>Current next number: {row.preview || 'Series exhausted'}</small>
              <Field label="Printed prefix"><input maxLength={11} value={prefixes[row.type] ?? ''} disabled={!!busy} onChange={e => setPrefixes(previous => ({...previous, [row.type]: e.target.value}))} placeholder="INV-26-27" /><small>Letters, numbers, / or -. The year is part of your prefix and stays unchanged.</small></Field>
              <Field label="Next sequence number">
                <input type="number" min={prefixes[row.type]?.trim().toUpperCase() === row.prefix ? row.next : 1} step="1" value={values[row.type] ?? ''} disabled={!!busy} onChange={e => setValues(previous => ({...previous, [row.type]: e.target.value}))} />
              </Field>
              <div>Preview <strong>{preview}</strong></div>
              {validationError && <small role="alert" className="error">{validationError}</small>}
              <Btn disabled={!!busy || preview === 'Invalid number' || Number(values[row.type]) < (prefixes[row.type]?.trim().toUpperCase() === row.prefix ? row.next : 1)} onClick={() => void save(row)}>{busy === row.type ? 'Saving…' : 'Save numbering'}</Btn>
            </div>;
          })}
        </div>
        <div className="notice">Non-GST services use Service numbering. GST or mixed services share Sales numbering with GST goods. Non-GST goods use Non-GST numbering. Eligible cancelled numbers can be reused within their original financial year and tax classification.</div>
      </>}
      {error && <p role="alert" className="error">{error}</p>}
      {message && <p role="status">{message}</p>}
    </div>
  </Card>;
}
