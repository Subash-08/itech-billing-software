'use client';
import AccountHistory from './account-history';
import {useState, useEffect} from 'react';
import Link from 'next/link';
import {Plus, ArrowUpRight, Pencil, Phone, Mail, FileText, ArrowLeft, Archive, IndianRupee, AlarmClock, CalendarClock, UsersRound} from 'lucide-react';
import {useStore} from './store';
import {Customer, Supplier, uid, money, roundedTotal, balance, dateLabel} from '@/lib/domain';
import {PageHead, Card, SearchBox, Btn, Modal, Field, Empty, Badge} from './ui';
import {mapCustomerFromApi, mapSupplierFromApi} from '@/lib/mappers';
import {whatsappUrl} from '@/lib/whatsapp';
import {LoadingSkeleton} from './loading-skeleton';

export function PersonForm({
  supplier = false,
  existing,
  onClose,
  onSuccess,
}: {
  supplier?: boolean;
  existing?: Customer | Supplier;
  onClose: () => void;
  onSuccess?: (person?: Customer | Supplier) => void;
}) {
  const {
    state,
    isLive,
    saveCustomerApi,
    archiveCustomerApi,
    restoreCustomerApi,
    saveSupplierApi,
    archiveSupplierApi,
    restoreSupplierApi,
  } = useStore();

  const [form, setForm] = useState({
    name: existing?.name || '',
    phone: existing?.phone || '',
    email: existing?.email || '',
    address: existing?.address || '',
    gst: existing?.gst || '',
    type: (existing as Customer)?.type || 'Individual',
    notes: (existing as Customer)?.notes || '',
    terms: (existing as Supplier)?.terms || 30,
  });

  const [details, setDetails] = useState<Record<string, string>>(
    (existing as Customer)?.details || {
      state: 'Tamil Nadu',
      city: 'Salem',
      country: 'India',
      paymentTerms: '0',
      language: 'Tamil',
    }
  );

  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [busy, setBusy] = useState(false);

  const set = (k: string, v: string | number) => {
    setForm((f) => ({...f, [k]: v}));
    if (k === 'phone') {
      const raw = String(v).replace(/\D/g, '');
      const last10 = raw.slice(-10);
      const collection = supplier ? state.suppliers : state.customers;
      if (last10 && collection.some((c) => (c.phone || '').replace(/\D/g, '').slice(-10) === last10 && c.id !== existing?.id)) {
        setWarning('Notice: This phone number is already shared with another contact.');
      } else {
        setWarning('');
      }
    }
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!supplier && (!/^[+()0-9 .-]+$/.test(form.phone.trim()) ||
        form.phone.replace(/\D/g, '').length < 10 || form.phone.replace(/\D/g, '').length > 15)) {
      setError('Enter the customer phone number (10 to 15 digits).');
      return;
    }
    setBusy(true);
    setError('');

    try {
      if (supplier) {
        const res = await saveSupplierApi({...form}, existing?.id);
        if (res.warning) setWarning(res.warning);
        if (res.success) {
          onSuccess?.();
          onClose();
        }
      } else {
        const res = await saveCustomerApi({...form, details}, existing?.id);
        if (res.warning) setWarning(res.warning);
        if (res.success) {
          onSuccess?.(res.customer);
          onClose();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save.');
    } finally {
      setBusy(false);
    }
  }

  async function handleArchive() {
    if (!existing?.id) return;
    setBusy(true);
    try {
      const ok = supplier
        ? await archiveSupplierApi(existing.id)
        : await archiveCustomerApi(existing.id);
      if (ok) {
        onSuccess?.();
        onClose();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`${existing ? 'Edit' : 'Add'} ${supplier ? 'supplier' : 'customer'}`} onClose={onClose}>
      <form onSubmit={handleSubmit}>
        <div className="form-body">
          <div className="form-grid">
            <Field label={supplier ? 'Supplier name' : 'Customer name'}>
              <input required value={form.name} onChange={(e) => set('name', e.target.value)} />
            </Field>
            <Field label="Phone number">
              <input
                type="tel"
                required={!supplier}
                maxLength={30}
                autoComplete="tel"
                value={form.phone}
                onChange={(e) => set('phone', e.target.value)}
                placeholder={supplier ? 'Optional contact number' : 'Customer phone number (required)'}
              />
            </Field>
            <Field label="Email (optional)">
              <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} />
            </Field>
            {supplier ? (
              <Field label="Credit period in days">
                <input
                  type="number"
                  min="0"
                  required
                  value={form.terms}
                  onChange={(e) => set('terms', +e.target.value)}
                />
              </Field>
            ) : (
              <Field label="Customer type">
                <select value={form.type} onChange={(e) => set('type', e.target.value)}>
                  <option>Individual</option>
                  <option>Business</option>
                </select>
              </Field>
            )}
            <Field label="GSTIN (optional)">
              <input
                maxLength={15}
                pattern="[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]"
                value={form.gst}
                onChange={(e) => set('gst', e.target.value.toUpperCase())}
              />
            </Field>
            <Field label="Address">
              <textarea value={form.address} onChange={(e) => set('address', e.target.value)} />
            </Field>
            {!supplier && (
              <div className="full">
                <Field label="Notes">
                  <textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} />
                </Field>
              </div>
            )}
          </div>

          <details className="optional-fields spaced">
            <summary>More contact, billing and delivery details</summary>
            <div className="form-grid spaced">
              {Object.entries({
                contactPerson: 'Contact person',
                alternatePhone: 'Alternate phone',
                city: 'City',
                state: 'State / territory',
                postalCode: 'PIN code',
                country: 'Country',
                shippingAddress: 'Delivery address (blank = billing address)',
                paymentTerms: 'Default payment period (days)',
                creditLimit: 'Credit limit (₹, blank = no limit)',
                language: 'Preferred language',
                reference: 'Customer reference / referral',
              }).map(([key, label]) => (
                <Field key={key} label={label}>
                  <input
                    type={['paymentTerms', 'creditLimit'].includes(key) ? 'number' : 'text'}
                    min="0"
                    value={details[key] || ''}
                    onChange={(e) => setDetails({...details, [key]: e.target.value})}
                  />
                </Field>
              ))}
            </div>
          </details>

          {warning && (
            <p className="notice" style={{marginTop: 12, backgroundColor: '#fef3c7', color: '#92400e'}}>
              {warning}
            </p>
          )}
          {error && <p className="error">{error}</p>}
        </div>

        <div className="form-actions">
          {existing && isLive && (existing as any).status === 'Archived' ? (
            <Btn
              secondary
              onClick={async () => {
                setBusy(true);
                try {
                  const ok = supplier
                    ? await restoreSupplierApi(existing.id)
                    : await restoreCustomerApi(existing.id);
                  if (ok) {
                    onSuccess?.();
                    onClose();
                  }
                } finally {
                  setBusy(false);
                }
              }}
              disabled={busy}
            >
              Restore to active
            </Btn>
          ) : existing ? (
            <Btn secondary danger onClick={handleArchive} disabled={busy}>
              <Archive size={15} /> Archive
            </Btn>
          ) : null}
          <Btn secondary onClick={onClose} disabled={busy}>
            Cancel
          </Btn>
          <Btn type="submit" disabled={busy}>
            {busy ? 'Saving…' : `Save ${supplier ? 'supplier' : 'customer'}`}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

export default function People({supplier = false, id}: {supplier?: boolean; id?: string}) {
  const {state, isLive, companySession, fetchCustomersPage, fetchSuppliersPage, fetchCustomerProfileApi} = useStore();
  const tenantKey = isLive ? companySession?.tenantId || 'loading-company' : 'demo';
  const [loadedTenant, setLoadedTenant] = useState(tenantKey);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(false);
  const [type, setType] = useState('All');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [serverData, setServerData] = useState<{records: any[]; total: number; totalPages: number} | null>(null);
  const [supplierSummary, setSupplierSummary] = useState<any>(null);
  const [supplierSummaryError, setSupplierSummaryError] = useState('');
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [refreshIndex, setRefreshIndex] = useState(0);
  const [detailRecord, setDetailRecord] = useState<Customer | Supplier | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [customerProfile, setCustomerProfile] = useState<any>(null);
  const [customerProfileLoading, setCustomerProfileLoading] = useState(false);
  const [customerProfileError, setCustomerProfileError] = useState('');

  const isDetailRoute = Boolean(id && id !== 'new');

  useEffect(() => {
    setServerData(null);
    setSupplierSummary(null);
    setSupplierSummaryError('');
    setListError('');
    setEdit(false);
    setPage(1);
    setLoadedTenant(tenantKey);
  }, [tenantKey]);

  // Reset detail state whenever id OR supplier section changes
  useEffect(() => {
    setDetailRecord(null);
    setDetailLoading(false);
    setCustomerProfile(null);
    setCustomerProfileError('');
  }, [id, supplier, tenantKey]);

  useEffect(() => {
    setPage(1);
  }, [type, supplier]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPage(1);
      setDebouncedQuery(q.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    if (!isLive || !supplier || isDetailRoute) return;
    let active = true;
    setSupplierSummaryError('');
    fetch('/api/master/suppliers/summary', {cache: 'no-store'})
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load supplier overview.');
        if (active) setSupplierSummary(data);
      })
      .catch((error) => {
        if (active) setSupplierSummaryError(error instanceof Error ? error.message : 'Could not load supplier overview.');
      });
    return () => { active = false; };
  }, [isLive, supplier, isDetailRoute, refreshIndex, tenantKey]);

  useEffect(() => {
    if (isLive && !isDetailRoute) {
      let active = true;
      setListLoading(true);
      setListError('');
      const fetchFn = supplier ? fetchSuppliersPage : fetchCustomersPage;
      fetchFn({
        page,
        limit: 10,
        q: debouncedQuery || undefined,
        ...(supplier || type === 'All' ? {} : {type}),
      })
        .then((res) => {
          if (!active) return;
          setServerData(res);
          if (res && res.totalPages > 0 && page > res.totalPages) {
            setPage(res.totalPages);
          }
        })
        .catch((err) => {
          if (!active) return;
          setListError(err instanceof Error ? err.message : 'Failed to load records.');
        })
        .finally(() => {
          if (active) setListLoading(false);
        });
      return () => {
        // Let the read settle and ignore it after a filter or company change.
        active = false;
      };
    }
  }, [isLive, supplier, page, debouncedQuery, type, isDetailRoute, refreshIndex, fetchCustomersPage, fetchSuppliersPage, tenantKey]);

  useEffect(() => {
    if (!isLive || !isDetailRoute || !id) return;
    let active = true;
    setDetailLoading(true);
    fetch(`/api/master/${supplier ? 'suppliers' : 'customers'}/${encodeURIComponent(id)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('Record not found');
        const data = await res.json();
        if (active) {
          setDetailRecord(supplier ? mapSupplierFromApi(data) : mapCustomerFromApi(data));
        }
      })
      .catch(() => {
        if (active) setDetailRecord(null);
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isLive, id, supplier, isDetailRoute, refreshIndex, tenantKey]);

  useEffect(() => {
    if (!isLive || !isDetailRoute || !id || supplier) return;
    let active = true;
    setCustomerProfileLoading(true);
    setCustomerProfileError('');
    fetchCustomerProfileApi(id)
      .then((data) => {
        if (active) setCustomerProfile(data);
      })
      .catch((error) => {
        if (active) {
          setCustomerProfile(null);
          setCustomerProfileError(error instanceof Error ? error.message : 'Failed to load customer activity.');
        }
      })
      .finally(() => { if (active) setCustomerProfileLoading(false); });
    return () => {
      active = false;
    };
  }, [isLive, id, supplier, isDetailRoute, refreshIndex, fetchCustomerProfileApi, tenantKey]);

  const collection = isLive ? (serverData?.records || []) : (supplier ? state.suppliers : state.customers);
  const person = isDetailRoute
    ? (detailRecord || (supplier ? state.suppliers : state.customers).find((p) => p.id === id) || (serverData?.records || []).find((p) => p.id === id) || null)
    : null;
  const path = supplier ? '/suppliers' : '/customers';

  if (loadedTenant !== tenantKey) return <LoadingSkeleton label="Loading company records…" />;
  if (isDetailRoute && isLive && detailLoading) return <LoadingSkeleton label="Loading record…" />;
  if (isDetailRoute && !person) {
    return (
      <Empty
        title="Record not found"
        text={isLive ? 'This record may have been archived or belongs to another company.' : 'Demo records reset when the page is refreshed.'}
        action={<Link href={path}>Back to list</Link>}
      />
    );
  }

  const liveCustomerBills = (customerProfile?.invoices || []).map((invoice: any) => ({
    id: invoice._id,
    invoiceNumber: invoice.invoiceNumber,
    customerId: id || '',
    date: invoice.invoiceDate,
    due: invoice.invoiceDate,
    kind: invoice.invoiceKind === 'Service' ? 'Service' : 'Sale',
    category: invoice.businessCategory === 'UsedGoods' ? 'Used goods' : invoice.businessCategory === 'Service' ? 'Service' : 'New goods',
    status: invoice.status,
    lines: [],
    inclusive: true,
    notes: '',
    profit: null,
    total: (invoice.totalPaise || 0) / 100,
    dueAmount: (invoice.duePaise || 0) / 100,
    returnCredit: (invoice.returnCreditPaise || 0) / 100,
  }));
  const bills: any[] = person
    ? supplier
      ? state.purchases.filter((b) => b.supplierId === id)
      : isLive
        ? liveCustomerBills
        : state.bills.filter((b) => b.customerId === id && b.kind !== 'Quotation')
    : [];

  return (
    <>
      {id && (
        <Link className="back-link" href={path}>
          <ArrowLeft size={14} />
          All {supplier ? 'suppliers' : 'customers'}
        </Link>
      )}

      <PageHead
        title={person?.name || (supplier ? 'Suppliers' : 'Customers')}
        description={
          person
            ? `${person.id} · ${supplier ? 'Supplier account' : 'Customer profile and complete visit history'}`
            : supplier
            ? 'Your purchase partners, credit terms and outstanding bills.'
            : 'Every customer, every visit, one shared history.'
        }
        actions={
          <Btn onClick={() => setEdit(true)}>
            {person ? <Pencil size={16} /> : <Plus size={16} />}
            {person ? 'Edit details' : `Add ${supplier ? 'supplier' : 'customer'}`}
          </Btn>
        }
      />

      {person ? (
        <>
          <AccountHistory id={person.id} supplier={supplier} profile={!supplier ? customerProfile : undefined} />
          <div className="detail-grid spaced">
            <div className="stack">
              <Card
                title={supplier ? 'Purchase history' : 'Invoices and purchases'}
                actions={
                  <Link
                    className="text-link"
                    href={supplier ? '/purchases/new' : `/sales/new?customer=${id}`}
                  >
                    Create {supplier ? 'purchase' : 'invoice'} <Plus size={14} />
                  </Link>
                }
              >
                {isLive && !supplier && customerProfileLoading ? (
                  <LoadingSkeleton label="Loading invoices…" compact />
                ) : isLive && !supplier && customerProfileError ? (
                  <Empty title="Could not load invoices" text={customerProfileError} action={<Btn secondary onClick={() => setRefreshIndex((n) => n + 1)}>Retry</Btn>} />
                ) : bills.length ? (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Document</th>
                          <th>Date</th>
                          <th>Total</th>
                          <th>Due</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {bills.map((b) => (
                          <tr key={b.id}>
                            <td>
                              <Link className="record-link" href={`${supplier ? '/purchases' : '/sales'}/${b.id}`}>
                                {(b as any).invoiceNumber || b.id}
                              </Link>
                            </td>
                            <td>{dateLabel(b.date)}</td>
                            <td>{money(roundedTotal(b))}</td>
                            <td>{money(balance(state, b))}</td>
                            <td>
                              <Link href={`${supplier ? '/purchases' : '/sales'}/${b.id}`}>
                                <ArrowUpRight size={16} />
                              </Link>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty title="No invoices yet" text="Issued invoices for this customer will appear here." />
                )}
              </Card>

              {!supplier && (
                isLive && customerProfile ? (
                  <>
                    <Card title="Category purchase breakdown">
                      <div className="body-pad category-bars">
                        <div style={{display: 'flex', justifyContent: 'space-between', padding: '6px 0'}}>
                          <span>New Goods</span>
                          <strong>{money((customerProfile.contributions?.newGoodsTotalPaise || 0) / 100)}</strong>
                        </div>
                        <div style={{display: 'flex', justifyContent: 'space-between', padding: '6px 0'}}>
                          <span>Used Goods</span>
                          <strong>{money((customerProfile.contributions?.usedGoodsTotalPaise || 0) / 100)}</strong>
                        </div>
                        <div style={{display: 'flex', justifyContent: 'space-between', padding: '6px 0'}}>
                          <span>Services & Repairs</span>
                          <strong>{money((customerProfile.contributions?.serviceTotalPaise || 0) / 100)}</strong>
                        </div>
                        <div style={{display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderTop: '1px solid var(--border)', marginTop: 4}}>
                          <span>Total Invoiced</span>
                          <strong>{money((customerProfile.summary?.totalSalesPaise || 0) / 100)}</strong>
                        </div>
                        {(customerProfile.summary?.totalReturnsPaise || 0) > 0 && (
                          <div style={{display: 'flex', justifyContent: 'space-between', padding: '6px 0'}}>
                            <span>Returns / Adjustments</span>
                            <strong className="negative">−{money((customerProfile.summary.totalReturnsPaise || 0) / 100)}</strong>
                          </div>
                        )}
                        <div style={{display: 'flex', justifyContent: 'space-between', padding: '6px 0'}}>
                          <span>Total Collections</span>
                          <strong className="positive">{money((customerProfile.summary?.totalCollectionsPaise || 0) / 100)}</strong>
                        </div>
                      </div>
                    </Card>

                    <Card title="Customer activity timeline">
                      <div className="timeline">
                        {(customerProfile.timeline || []).map((item: any) => (
                          <div key={item.id}>
                            <small>{item.date}</small>
                            <strong>
                              {item.type === 'Invoice' ? (
                                <Link className="record-link" href={'/sales/' + item.id}>
                                  {item.reference}
                                </Link>
                              ) : item.type === 'ServiceJob' ? (
                                <Link className="record-link" href={'/services/' + item.id}>
                                  {item.reference}
                                </Link>
                              ) : item.type === 'Enquiry' ? (
                                <Link className="record-link" href="/enquiries">
                                  {item.reference}
                                </Link>
                              ) : (
                                item.reference
                              )}
                            </strong>
                            <p>{item.title}</p>
                            {typeof item.amountPaise === 'number' && (
                              <p>
                                <strong>{money(item.amountPaise / 100)}</strong>
                              </p>
                            )}
                            <Badge>{item.status}</Badge>
                          </div>
                        ))}
                        {(!customerProfile.timeline || !customerProfile.timeline.length) && (
                          <p className="muted" style={{padding: '12px 0'}}>No activity records recorded yet.</p>
                        )}
                      </div>
                    </Card>
                  </>
                ) : (
                  <>
                    <Card title="Service history">
                      <div className="timeline">
                        {state.jobs
                          .filter((j) => j.customerId === id)
                          .map((j) => (
                            <div key={j.id}>
                              <small>{dateLabel(j.date)}</small>
                              <strong>
                                <Link href={'/services/' + j.id}>
                                  {j.device} · {j.id}
                                </Link>
                              </strong>
                              <p>{j.problem}</p>
                              <Badge>{j.status}</Badge>
                            </div>
                          ))}
                        {!state.jobs.some((j) => j.customerId === id) && <p>No service visits yet.</p>}
                      </div>
                    </Card>
                    <Card title="Enquiries and quotations">
                      <div className="timeline">
                        {state.enquiries
                          .filter((e) => e.customerId === id)
                          .map((e) => (
                            <div key={e.id}>
                              <small>{dateLabel(e.date)}</small>
                              <strong>
                                <Link href="/enquiries">{e.requirement}</Link>
                              </strong>
                              <p>
                                {e.category} · {money(e.budget)}
                              </p>
                              <Badge>{e.status}</Badge>
                            </div>
                          ))}
                        {state.bills
                          .filter((b) => b.customerId === id && b.kind === 'Quotation')
                          .map((b) => (
                            <div key={b.id}>
                              <Link className="record-link" href={'/quotations/' + b.id}>
                                {b.id}
                              </Link>
                              <p>
                                {money(roundedTotal(b))} · {b.status}
                              </p>
                            </div>
                          ))}
                      </div>
                    </Card>
                  </>
                )
              )}
            </div>

            <div className="stack">
              <Card title="Contact details">
                <dl className="detail-list">
                  <div>
                    <dt>Phone</dt>
                    <dd>{person.phone || '—'}</dd>
                  </div>
                  <div>
                    <dt>Email</dt>
                    <dd>{person.email || '—'}</dd>
                  </div>
                  <div>
                    <dt>Address</dt>
                    <dd>{person.address || '—'}</dd>
                  </div>
                  <div>
                    <dt>GSTIN</dt>
                    <dd>{person.gst || 'Not provided'}</dd>
                  </div>
                  {supplier && (
                    <div>
                      <dt>Credit terms</dt>
                      <dd>{(person as Supplier).terms} days</dd>
                    </div>
                  )}
                </dl>
                <div className="body-pad">
                  {!supplier && whatsappUrl(person.phone || '', `Hello ${person.name}, thank you for visiting ${state.settings.name || (isLive ? 'our store' : 'iTech Computers')}. We appreciate your business and look forward to helping you again.`) ? (
                    <a className="btn secondary" target="_blank" rel="noopener noreferrer" href={whatsappUrl(person.phone || '', `Hello ${person.name}, thank you for visiting ${state.settings.name || (isLive ? 'our store' : 'iTech Computers')}. We appreciate your business and look forward to helping you again.`)!}>
                      Send thank-you on WhatsApp
                    </a>
                  ) : (
                    <Link className="btn secondary" href={`/communication?customer=${id}`}>
                      Preview WhatsApp message
                    </Link>
                  )}
                </div>
              </Card>

              <Card title={supplier ? 'Amount payable' : 'Amount to collect'}>
                <div className="body-pad">
                  <h1>
                    {isLive && !supplier && customerProfile
                      ? money((customerProfile.summary?.outstandingDuePaise || 0) / 100)
                      : money(bills.reduce((a, b) => a + balance(state, b), 0))}
                  </h1>
                  {isLive && !supplier && customerProfile && (customerProfile.summary?.availableAdvancesPaise || 0) > 0 && (
                    <p style={{color: 'var(--accent)', marginTop: 4}}>
                      Available advance: {money(customerProfile.summary.availableAdvancesPaise / 100)}
                    </p>
                  )}
                  <p className="spaced">Linked bills and opening balances determine this balance.</p>
                  <Link className="text-link spaced" href="/dues">
                    View outstanding bills <ArrowUpRight size={14} />
                  </Link>
                </div>
              </Card>

              {!supplier && (
                <Card title="Customer notes">
                  <p className="body-pad">{(person as Customer).notes || 'No notes added.'}</p>
                </Card>
              )}
            </div>
          </div>
        </>
      ) : (
        <>
          {supplier && (
            <section className="module-overview" aria-label="Supplier overview">
              <div className="module-overview-head">
                <div><span>Supplier overview</span><h2>Payments and due dates</h2></div>
                {supplierSummaryError && <button type="button" onClick={() => setRefreshIndex((value) => value + 1)}>Retry overview</button>}
              </div>
              <div className="module-overview-grid">
                <div className="module-metric danger"><IndianRupee size={18}/><span>Total to pay</span><strong>{supplierSummary ? money(supplierSummary.totalDuePaise / 100) : '…'}</strong><small>Includes unpaid supplier bills and opening balances</small></div>
                <div className="module-metric warning"><AlarmClock size={18}/><span>Overdue</span><strong>{supplierSummary ? money(supplierSummary.overduePaise / 100) : '…'}</strong><small>{supplierSummary ? `${supplierSummary.overdueCount} bill(s) past the agreed date` : 'Checking due dates…'}</small></div>
                <div className="module-metric info"><CalendarClock size={18}/><span>Due in 7 days</span><strong>{supplierSummary ? money(supplierSummary.dueSoonPaise / 100) : '…'}</strong><small>{supplierSummary ? `${supplierSummary.dueSoonCount} bill(s) due soon` : 'Checking upcoming bills…'}</small></div>
                <div className="module-metric neutral"><UsersRound size={18}/><span>Suppliers with balance</span><strong>{supplierSummary ? supplierSummary.suppliersWithBalance : '…'}</strong><small>{supplierSummary ? `${supplierSummary.activeSuppliers} active supplier(s)` : 'Checking supplier accounts…'}</small></div>
              </div>
            </section>
          )}
          <Card>
          <div className="toolbar">
            <SearchBox
              value={q}
              onChange={setQ}
              placeholder={`Search ${supplier ? 'supplier' : 'customer'} name or phone…`}
            />
            {!supplier && (
              <select aria-label="Customer type filter" value={type} onChange={(e) => setType(e.target.value)}>
                <option>All</option>
                <option>Individual</option>
                <option>Business</option>
              </select>
            )}
            <span className="muted">
              {isLive && serverData ? serverData.total : collection.length} {supplier ? 'suppliers' : 'customers'}
            </span>
          </div>

          {listLoading && !serverData ? (
            <LoadingSkeleton label="Loading records…" compact />
          ) : listError ? (
            <div className="table-wrap" style={{padding: '32px', textAlign: 'center'}}>
              <p className="error" style={{marginBottom: 12}}>{listError}</p>
              <Btn secondary onClick={() => setRefreshIndex((r) => r + 1)}>Retry</Btn>
            </div>
          ) : !collection.length ? (
            <Empty
              title={q ? 'No matching records' : `No ${supplier ? 'suppliers' : 'customers'} found`}
              text={q ? 'Try another search term or filter.' : `Click Add ${supplier ? 'supplier' : 'customer'} above to create the first record.`}
            />
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{supplier ? 'Supplier' : 'Customer'}</th>
                    <th>Contact</th>
                    <th>{supplier ? 'Credit period' : 'GSTIN'}</th>
                    <th>Outstanding</th>
                    {!supplier && <th>Sales activity</th>}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {(isLive
                    ? collection
                    : collection.filter(
                        (p) =>
                          (p.name + p.phone).toLowerCase().includes(q.toLowerCase()) &&
                          (supplier || type === 'All' || (p as Customer).type === type)
                      )
                  ).map((p) => {
                    const docs = supplier
                      ? state.purchases.filter((b) => b.supplierId === p.id)
                      : state.bills.filter((b) => b.customerId === p.id && b.kind !== 'Quotation');
                    return (
                      <tr key={p.id}>
                        <td>
                          <Link className="customer-cell" href={path + '/' + p.id}>
                            <div className="avatar">
                              {p.name
                                .split(' ')
                                .map((s: string) => s[0])
                                .slice(0, 2)
                                .join('')}
                            </div>
                            <div>
                              <strong>{p.name}</strong>
                              <small>{p.id}</small>
                            </div>
                          </Link>
                        </td>
                        <td>
                          {p.phone}
                          <small>{p.email}</small>
                        </td>
                        <td>{supplier ? `${(p as Supplier).terms} days` : (p as Customer).gst || 'Not provided'}</td>
                        <td className="amount">{money(isLive && !supplier ? ((p as Customer).outstandingDue || 0) : docs.reduce((a, b) => a + balance(state, b), 0))}</td>
                        {!supplier && <td>{isLive ? `${(p as Customer).invoiceCount || 0} invoice(s)` : `${docs.length} invoice(s)`}<small>{(p as Customer).lastActivityDate ? `Last: ${(p as Customer).lastActivityDate}` : 'No completed sales'}</small></td>}
                        <td>
                          <Link className="text-link" href={path + '/' + p.id}>
                            View profile <ArrowUpRight size={15} />
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {collection.length > 0 && (
            <div className="table-footer">
              <span>
                {isLive && serverData
                  ? `Showing ${collection.length} of ${serverData.total} records`
                  : `${collection.length} matching records`}
              </span>
              {isLive && serverData && serverData.totalPages > 1 && (
                <div style={{display: 'flex', gap: 8, alignItems: 'center'}}>
                  <span className="muted" style={{marginRight: 8}}>
                    Page {page} of {serverData.totalPages}
                  </span>
                  <Btn secondary disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                    Previous
                  </Btn>
                  <Btn secondary disabled={page >= serverData.totalPages} onClick={() => setPage((p) => p + 1)}>
                    Next
                  </Btn>
                </div>
              )}
            </div>
          )}
        </Card>
        </>
      )}

      {edit && (
        <PersonForm
          supplier={supplier}
          existing={person || undefined}
          onClose={() => setEdit(false)}
          onSuccess={() => setRefreshIndex((r) => r + 1)}
        />
      )}
    </>
  );
}
