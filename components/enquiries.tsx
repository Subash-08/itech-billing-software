'use client';
import {businessDate} from '@/lib/business-date';
import {useState, useEffect, useCallback, useRef} from 'react';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';
import {mapEnquiryFromApi} from '@/lib/mappers';
import Link, {useRouter, useSearchParams} from '@/components/workspace-navigation';
import EnquiryQuotations from './enquiry-quotations';
import {markChangesSaved} from './unsaved-changes';
import {Plus, Pencil, ArrowUpRight, ChevronLeft, ChevronRight, UserPlus} from 'lucide-react';
import {Enquiry, uid, money} from '@/lib/domain';
import {useStore, PaginationResult} from './store';
import {PageHead, Card, SearchBox, Btn, Modal, Field, Badge, Empty} from './ui';
import {PersonForm} from './person-form';
import {CustomerSelector} from './customer-selector';

const cats = ['New laptop', 'Used laptop', 'PC build', 'Accessories', 'Other'];

export default function Enquiries() {
  const {state, setState, notify, isLive, fetchEnquiriesPage, saveEnquiryApi} = useStore();
  const router = useRouter();
  const params = useSearchParams();
  const selectedEnquiryId = params.get('enquiry');
  const [quotationEnquiry, setQuotationEnquiry] = useState<Enquiry | null>(null);
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const requestRef = useRef(0);
  useEffect(() => {const id = setTimeout(() => setDebouncedQ(q), 250); return () => clearTimeout(id);}, [q]);
  const [status, setStatus] = useState('All');
  const [cat, setCat] = useState('All');
  const [form, setForm] = useState<(Enquiry & {version?: number}) | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newCustomer, setNewCustomer] = useState(false);
  const [liveData, setLiveData] = useState<PaginationResult<Enquiry> | null>(null);
  useEffect(() => {
    if (!selectedEnquiryId) return;
    if (!isLive) {const enquiry = state.enquiries.find(item => item.id === selectedEnquiryId); if (enquiry) setForm({...enquiry}); return;}
    let active = true;
    fetch('/api/enquiries/' + encodeURIComponent(selectedEnquiryId)).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not open the enquiry.');
      if (active) setForm(mapEnquiryFromApi(data));
    }).catch(error => {if (active) notify(error.message || 'Could not open the enquiry.');});
    return () => {active = false;};
  }, [selectedEnquiryId, isLive]);


  const categoryOptions = Array.from(new Set([
    ...cats,
    ...state.enquiries.map((item) => item.category).filter(Boolean),
    ...(liveData?.records || []).map((item) => item.category).filter(Boolean),
  ])).sort((a, b) => a.localeCompare(b));

  const loadLiveEnquiries = useCallback(async () => {
    if (!isLive) return;
    const request = ++requestRef.current;
    setLoading(true);
    try {
      const res = await fetchEnquiriesPage({
        page,
        limit: 20,
        status: status === 'All' ? undefined : status,
        category: cat === 'All' ? undefined : cat,
        search: debouncedQ || undefined,
      });
      if (request === requestRef.current) setLiveData(res);
    } catch (err: any) {
      if (request === requestRef.current) notify(err.message || 'Failed to load enquiries.');
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [isLive, page, status, cat, debouncedQ, fetchEnquiriesPage, notify]);

  useEffect(() => {
    if (isLive) {
      loadLiveEnquiries();
    }
    return () => {requestRef.current++;};
  }, [isLive, loadLiveEnquiries]);

  // Demo fallback
  const demoList = state.enquiries.filter(
    (e) =>
      (e.requirement + (state.customers.find((c) => c.id === e.customerId)?.name || '')).toLowerCase().includes(q.toLowerCase()) &&
      (status === 'All' || e.status === status) &&
      (cat === 'All' || e.category === cat)
  );

  const records = isLive ? (liveData?.records || []) : demoList;
  const total = isLive ? (liveData?.total || 0) : demoList.length;
  const totalPages = isLive ? (liveData?.totalPages || 1) : 1;

  async function handleSave(e: React.FormEvent, createQuote = false) {
    e.preventDefault();
    const savedForm = (e.currentTarget as HTMLElement).closest('[role="dialog"]') as HTMLElement | null;
    if (!form || saving) return;

    if (isLive) {
      setSaving(true);
      try {
        const isEdit = form.version !== undefined || liveData?.records.some((rec) => rec.id === form.id);
        const payload = {
          customerId: form.customerId,
          source: form.source || '',
          category: form.category,
          requirement: form.requirement,
          budgetPaise: Math.round((form.budget || 0) * 100),
          followUpDate: form.followUp,
          notes: form.notes || '',
          status: form.status,
        };

        const res = await saveEnquiryApi(payload, isEdit ? form.id : undefined, form.version);
        if (!res.success) {
          notify(res.error || 'Failed to save enquiry.');
          return;
        }

        notify(isEdit ? 'Enquiry updated.' : 'Enquiry created.');
        markChangesSaved(savedForm);
        setForm(null);
        if (createQuote) router.push(`/quotations/new?enquiry=${res.enquiry?._id || res.enquiry?.enquiry?._id || form.id}&customer=${form.customerId}`);
        loadLiveEnquiries();
      } catch (err: any) {
        notify(err.message || 'Failed to save enquiry.');
      } finally {
        setSaving(false);
      }
    } else {
      setState((s) => ({
        ...s,
        enquiries: s.enquiries.some((e) => e.id === form.id)
          ? s.enquiries.map((e) => (e.id === form.id ? form : e))
          : [form, ...s.enquiries],
      }));
      notify('Enquiry saved.');
      markChangesSaved(savedForm);
      setForm(null);
      if (createQuote) router.push(`/quotations/new?enquiry=${form.id}&customer=${form.customerId}`);
    }
  }

  function getCustomerName(customerId: string) {
    return state.customers.find((c) => c.id === customerId)?.name || 'Unknown Customer';
  }

  return (
    <>
      <PageHead
        title="Enquiries"
        description="Keep a simple note of what customers need and when to follow up."
        actions={
          <Btn
            onClick={() =>
              setForm({
                id: uid('ENQ'),
                customerId: '',
                date: businessDate(),category: 'New laptop',
                requirement: '',
                budget: 0,
                status: 'Open',
                followUp: businessDate(),notes: '',
              })
            }
          >
            <Plus size={16} />
            New enquiry
          </Btn>
        }
      />
      <Card>
        <div className="toolbar">
          <SearchBox
            value={q}
            onChange={(val) => {
              setQ(val);
              setPage(1);
            }}
            placeholder="Search customer or requirement…"
          />
          <input
            aria-label="Enquiry category"
            list="enquiry-filter-categories"
            value={cat === 'All' ? '' : cat}
            onChange={(e) => {
              setCat(e.target.value.trim() || 'All');
              setPage(1);
            }}
            placeholder="All categories"
          />
          <datalist id="enquiry-filter-categories">
            {categoryOptions.map((c) => <option key={c} value={c} />)}
          </datalist>
          <select
            aria-label="Enquiry status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option>All</option>
            {['Open', 'Contacted', 'Quoted', 'Won', 'Closed'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Customer</th>
                <th>Requirement</th>
                <th>Budget</th>
                <th>Follow-up</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {records.map((e) => (
                <tr key={e.id}>
                  <td>
                    <Link className="record-link" href={'/customers/' + e.customerId}>
                      {e.customerSnapshot?.name || getCustomerName(e.customerId)}
                    </Link>
                    <small>{e.id}</small>
                  </td>
                  <td className="wrap-cell">
                    {e.requirement}
                    <small>{[e.category, e.source].filter(Boolean).join(' · ')}</small>
                  </td>
                  <td>{money(e.budget)}</td>
                  <td>
                    {e.followUp}
                    <small>
                      {e.followUp <= businessDate() && !['Won', 'Closed'].includes(e.status)
                        ? 'Follow up today'
                        : ''}
                    </small>
                  </td>
                  <td>
                    <Badge>{e.status}</Badge>
                  </td>
                  <td>
                    <div className="action-cell">
                      <button
                        className="icon-btn"
                        aria-label={'Edit ' + e.id}
                        onClick={() => setForm({...e})}
                      >
                        <Pencil size={16} />
                      </button>
                      {!['Won', 'Closed'].includes(e.status) && (
                        <Link className="text-link" href={`/quotations/new?enquiry=${e.id}&customer=${e.customerId}`}>
                          Quote <ArrowUpRight size={14} />
                        </Link>
                      )}
                      <button type="button" className="text-link" onClick={() => setQuotationEnquiry(e)}>Quotations</button>
                      <Link className="text-link" href={`/communication?customer=${e.customerId}`}>
                        Message
                      </Link>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {loading && <div style={{padding: '16px', textAlign: 'center'}} className="muted">Loading enquiries…</div>}
        {!loading && !records.length && <Empty title="No enquiries found" text="Try adjusting your search or filters, or create a new enquiry." />}

        <div className="table-footer" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
          <span>
            {total} {total === 1 ? 'enquiry' : 'enquiries'}
            {isLive ? ' · Live backend records' : ' · Demo state'}
          </span>
          {isLive && totalPages > 1 && (
            <div style={{display: 'flex', gap: '8px', alignItems: 'center'}}>
              <button
                className="btn secondary"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft size={16} /> Previous
              </button>
              <span>
                Page {page} of {totalPages}
              </span>
              <button
                className="btn secondary"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next <ChevronRight size={16} />
              </button>
            </div>
          )}
        </div>
      </Card>

      {form && (
        <Modal
          title={
            (isLive ? liveData?.records : state.enquiries)?.some((e) => e.id === form.id)
              ? 'Update enquiry'
              : 'New enquiry'
          }
          onClose={() => setForm(null)}
        >
          <form onSubmit={event => handleSave(event, (event.nativeEvent as SubmitEvent).submitter?.getAttribute('data-create-quote') === 'true')}>
            <div className="form-body form-grid">
              <Field label="Customer">
                <div className="field-with-action">
                  <CustomerSelector value={form.customerId}
                    selected={form.customerSnapshot ? {id: form.customerId, ...form.customerSnapshot} : undefined}
                    onChange={id => setForm({...form, customerId: id, customerSnapshot: undefined})} />
                  <button type="button" className="btn secondary" onClick={() => setNewCustomer(true)}>
                    <UserPlus size={15} /> Add customer
                  </button>
                </div>
              </Field>
              <Field label="How did they find us?"><input list="enquiry-sources" maxLength={80} value={form.source || ''} placeholder="Choose or type a source" onChange={e => setForm({...form, source:e.target.value})}/><datalist id="enquiry-sources">{['Walk-in','Phone call','WhatsApp','Referral','Facebook','Instagram','Google Maps','Website','Returning customer','Other'].map(s => <option key={s} value={s}/>)}</datalist></Field>
              <Field label="Category">
                <input
                  required
                  list="enquiry-form-categories"
                  value={form.category}
                  onChange={(e) => setForm({...form, category: e.target.value})}
                  placeholder="Choose or type a category"
                  maxLength={80}
                />
                <datalist id="enquiry-form-categories">
                  {categoryOptions.map((c) => <option key={c} value={c} />)}
                </datalist>
                <small className="muted">Choose a suggestion or type a new category.</small>
              </Field>
              <div className="full">
                <Field label="What are they looking for?">
                  <textarea
                    required
                    value={form.requirement}
                    onChange={(e) => setForm({...form, requirement: e.target.value})}
                  />
                </Field>
              </div>
              <Field label="Budget (₹)">
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.budget}
                  onChange={(e) => setForm({...form, budget: +e.target.value})}
                />
              </Field>
              <Field label="Follow-up date">
                <input
                  type="date"
                  required
                  value={form.followUp}
                  onChange={(e) => setForm({...form, followUp: e.target.value})}
                />
              </Field>
              <Field label="Status">
                <select
                  value={form.status}
                  onChange={(e) => setForm({...form, status: e.target.value})}
                  disabled={form.status === 'Won'}
                >
                  {form.status === 'Won' ? (
                    <option value="Won">Won (Completed via sales invoice)</option>
                  ) : (
                    ['Open', 'Contacted', 'Quoted', 'Closed'].map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))
                  )}
                </select>
                {form.status === 'Won' && (
                  <small className="muted" style={{display: 'block', marginTop: '4px'}}>
                    Won enquiries are linked to issued invoices and cannot be reopened.
                  </small>
                )}
              </Field>
              <div className="full">
                <Field label="Notes">
                  <textarea
                    value={form.notes}
                    onChange={(e) => setForm({...form, notes: e.target.value})}
                  />
                </Field>
              </div>
            </div>
            <div className="form-actions">
              <Btn secondary onClick={() => setForm(null)}>
                Cancel
              </Btn>
              <Btn type="submit" disabled={saving}>
                {saving ? 'Saving…' : 'Save enquiry'}
              </Btn>
              {!['Won', 'Closed'].includes(form.status) && <button type="submit" className="btn secondary" data-create-quote="true" disabled={saving}>Save & create quotation</button>}
            </div>
          </form>
        </Modal>
      )}
      {quotationEnquiry && <EnquiryQuotations enquiry={quotationEnquiry} onClose={() => {setQuotationEnquiry(null); if (isLive) void loadLiveEnquiries();}} />}
      {newCustomer && (
        <PersonForm
          onClose={() => setNewCustomer(false)}
          onSuccess={(person) => {
            if (person?.id && form) setForm({...form, customerId: person.id, customerSnapshot: {name: person.name, phone: person.phone}});
          }}
        />
      )}
    </>
  );
}
