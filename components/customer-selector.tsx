'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import {useEffect, useState} from 'react';
import {useStore} from './store';
import {customerMatchesSearch, customerSearchQuery} from '@/lib/customer-search';
import {mapCustomerFromApi, mapSupplierFromApi} from '@/lib/mappers';
type Choice = {id: string; name: string; phone?: string};
export function CustomerSelector({value, onChange, selected, disabled = false, kind = 'customer', required = true, emptyLabel}: {
  value: string; onChange: (id: string) => void; selected?: Choice; disabled?: boolean; kind?: 'customer' | 'supplier'; required?: boolean; emptyLabel?: string;
}) {
  const {state, isLive, fetchCustomersPage, fetchSuppliersPage, companySession} = useStore();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<Choice[]>([]);
  const [remembered, setRemembered] = useState<Choice | undefined>(selected);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const parties = kind === 'customer' ? state.customers : state.suppliers;
  const searchPage = kind === 'customer' ? fetchCustomersPage : fetchSuppliersPage;
  const current = (selected?.id === value ? selected : undefined) ||
    parties.find(c => c.id === value) ||
    (remembered?.id === value ? remembered : undefined) || rows.find(c => c.id === value);
  useEffect(() => {
    if (!isLive || !value || current) return;
    let active = true;
    fetch('/api/master/' + kind + 's/' + encodeURIComponent(value), {cache: 'no-store'})
      .then(async r => {if (!r.ok) throw Error('Could not load selected record.'); return r.json();})
      .then(raw => {if (active) setRemembered(kind === 'customer' ? mapCustomerFromApi(raw.customer || raw) : mapSupplierFromApi(raw.supplier || raw));})
      .catch(() => {if (active) setError('Could not load selected record.');});
    return () => {active = false;};
  }, [isLive, value, current, kind, companySession?.tenantId]);
  useEffect(() => {
    if (!isLive || disabled) return;
    let active = true;
    setLoading(true); setError('');
    const timer = setTimeout(() => {
      searchPage({limit: 15, status: 'Active', q: customerSearchQuery(query) || undefined})
        .then(data => {if (active) setRows(data.records);})
        .catch(() => {if (active) setError('Could not search records.');})
        .finally(() => {if (active) setLoading(false);});
    }, query ? 250 : 0);
    return () => {active = false; clearTimeout(timer);};
  }, [query, isLive, disabled, searchPage, kind, companySession?.tenantId]);
  const matches = disabled ? [] : isLive ? rows : parties.filter(c => c.status !== 'Archived' && customerMatchesSearch(c, query)).slice(0, 15);
  const choices = current ? [current, ...matches.filter(c => c.id !== current.id)] : matches;
  return <div className="stack compact-search-picker">
    {!disabled && <input type="search" aria-label={'Search ' + kind + 's by name or phone'} placeholder="Search name or phone…" value={query} onChange={e => setQuery(e.target.value)} />}
    <select required={required} disabled={disabled} value={value} onChange={e => {
      setRemembered(choices.find(c => c.id === e.target.value)); onChange(e.target.value);
    }}>
      <option value="">{emptyLabel || 'Select ' + kind}</option>
      {value && !current && <option value={value}>Loading selected record…</option>}
      {choices.map(c => <option key={c.id} value={c.id}>{c.name}{c.phone ? ' · ' + c.phone : ''}</option>)}
    </select>
    {!disabled && loading && <small role="status">Searching customers…</small>}
    {error && <small role="alert" className="error">{error}</small>}
  </div>;
}
