'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';


import {useEffect, useState} from 'react';
import {Field} from './ui';

type Party = {id: string; name: string};

export default function ReportPartyFilter({kind, value, onChange, initial, live}: {
  kind: 'customers' | 'suppliers';
  value: string;
  onChange: (value: string) => void;
  initial: Party[];
  live: boolean;
}) {
  const all = kind === 'customers' ? 'All customers' : 'All suppliers';
  const label = kind === 'customers' ? 'Customer' : 'Supplier';
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{records: Party[]; pages: number}>({records: initial, pages: 1});
  const [selected, setSelected] = useState<Party | undefined>(() => initial.find(party => party.id === value));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!live) return;
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({q: search, page: String(page), limit: '20', status: 'All'});
        const response = await fetch('/api/master/' + kind + '?' + params, {signal: controller.signal});
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load ' + kind + '.');
        if (active) setResult({
          records: (data.records || []).map((party: {_id: string; name: string}) => ({id: party._id, name: party.name})),
          pages: Math.max(1, data.totalPages || 1),
        });
      } catch (error) {
        if (active && !controller.signal.aborted) {
          setError(error instanceof Error ? error.message : 'Could not load ' + kind + '.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }, 250);
    return () => {active = false; window.clearTimeout(timer); controller.abort();};
  }, [kind, live, page, search]);

  const records = live ? result.records : initial.filter(party =>
    party.name.toLowerCase().includes(search.toLowerCase()));
  const selectedParty = selected?.id === value ? selected : initial.find(party => party.id === value);
  const choices = value !== all && !records.some(party => party.id === value)
    ? [{id: value, name: selectedParty?.name || value}, ...records]
    : records;

  return <div className="stack" style={{gap: 6, minWidth: 180, maxWidth: '100%'}} aria-busy={loading}>
    <Field label={'Find ' + label.toLowerCase()}>
      <input type="search" value={search} placeholder={'Search ' + kind + '…'} onChange={event => {
        setSearch(event.target.value); setPage(1);
      }}/>
    </Field>
    <Field label={label}>
      <select value={value} onChange={event => {
        setSelected(choices.find(party => party.id === event.target.value));
        onChange(event.target.value);
      }}>
        <option value={all}>{all}</option>
        {choices.map(party => <option key={party.id} value={party.id}>{party.name}</option>)}
      </select>
    </Field>
    {live && (result.pages > 1 || page > 1) && <div className="actions" style={{gap: 8}}>
      <button type="button" className="link-button" disabled={loading || page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
      <small>Page {page} of {result.pages}</small>
      <button type="button" className="link-button" disabled={loading || page >= result.pages} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
    {error && <small role="alert">{error}</small>}
  </div>;
}
