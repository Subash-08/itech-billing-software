'use client';

import {useEffect, useState} from 'react';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';
import {type InvoiceSeries} from '@/lib/invoice-numbering';
import {invoiceFinancialYearForPreview} from '@/lib/invoice-tax-selection';
import {useStore} from './store';

type NumberSettings = {year: string; series: {type: InvoiceSeries; preview: string | null}[]};

export default function InvoiceNumberPreview({series, date, fixedNumber}: {
  series: InvoiceSeries; date: string; fixedNumber?: string;
}) {
  const {isLive, companySession} = useStore();
  const tenantId = companySession?.tenantId;
  const [snapshot, setSnapshot] = useState<{tenantId?: string; data: NumberSettings} | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const financialYear = invoiceFinancialYearForPreview(date);

  useEffect(() => {
    if (!isLive || !tenantId || fixedNumber) return;
    let active = true;
    let inFlight = false;
    let lastAttempt = 0;
    async function load() {
      if (inFlight || !active) return;
      inFlight = true;
      lastAttempt = Date.now();
      setLoading(true); setError('');
      try {
        // Read all three series once. Category, item and tax edits use this snapshot locally.
        const response = await fetch('/api/company/invoice-numbering', {cache: 'no-store'});
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load the next invoice number.');
        if (typeof data.year !== 'string' || !Array.isArray(data.series)) throw new Error('Invoice numbering is unavailable.');
        if (active) setSnapshot({tenantId, data});
      } catch (error) {
        if (active) setError(error instanceof Error ? error.message : 'Could not load the next invoice number.');
      } finally {
        inFlight = false;
        if (active) setLoading(false);
      }
    }
    function refreshIfStale() {
      if (document.visibilityState === 'visible' && Date.now() - lastAttempt >= 30000) void load();
    }
    void load();
    window.addEventListener('focus', refreshIfStale);
    document.addEventListener('visibilitychange', refreshIfStale);
    return () => {
      active = false;
      window.removeEventListener('focus', refreshIfStale);
      document.removeEventListener('visibilitychange', refreshIfStale);
    };
  }, [isLive, tenantId, fixedNumber, financialYear, refresh]);

  const data = snapshot?.tenantId === tenantId ? snapshot?.data : undefined;
  const yearMismatch = !!data && financialYear !== data.year;
  const row = data?.series.find(item => item.type === series);
  const value = fixedNumber || (!isLive ? 'Assigned when issued (demo)' : error ? 'Assigned when issued' :
    loading && !data ? 'Loading next number…' : yearMismatch ? 'Review invoice date' : row?.preview || 'Assigned when issued');

  return <div className="field" data-unsaved-ignore>
    <span>{fixedNumber ? 'Reused invoice number' : 'Expected invoice number'}</span>
    <input readOnly aria-label={fixedNumber ? 'Reused invoice number' : 'Expected invoice number'} value={value} />
    <small aria-live="polite">
      {fixedNumber ? 'Keeps the cancelled number. Its original goods/service and Non-GST classification must stay unchanged.' :
        !isLive ? 'Demo does not reserve numbers from your live company.' :
          'Preview only. The final number is assigned when issued; drafts do not reserve numbers.'}
    </small>
    {!fixedNumber && isLive && <>
      {yearMismatch && <small role="alert" className="error">Numbering is for {data?.year}. Use the current business date before issuing.</small>}
      {error && <small role="alert" className="error">{error} You can retry; this preview does not block saving a draft.</small>}
      {!!data && !yearMismatch && !row?.preview && <small role="alert" className="error">The selected series is unavailable or exhausted. Review Invoice numbering in Settings.</small>}
      <button type="button" className="link-button" disabled={loading} onClick={() => setRefresh(value => value + 1)}>
        {loading ? 'Refreshing number…' : 'Refresh expected number'}
      </button>
    </>}
  </div>;
}
