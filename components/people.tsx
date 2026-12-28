'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import dynamic from 'next/dynamic';
const AccountHistory = dynamic(() => import('./account-history'), {loading: () => <LoadingSkeleton label="Loading account history…" variant="detail" />});
import {PersonForm} from './person-form';
const CustomerSettlement = dynamic(() => import('./customer-settlement'));
const CustomerCreditAction = dynamic(() => import('./customer-credit-action'));
import {useState, useEffect} from 'react';
import Link from '@/components/workspace-navigation';
import {Plus, ArrowUpRight, Pencil, Phone, Mail, FileText, ArrowLeft, Archive, IndianRupee, AlarmClock, CalendarClock, UsersRound} from 'lucide-react';
import {useStore} from './store';
import {Customer, Supplier, uid, money, roundedTotal, balance, dateLabel} from '@/lib/domain';
import {PageHead, Card, SearchBox, Btn, Modal, Field, Empty, Badge} from './ui';
import {mapCustomerFromApi, mapSupplierFromApi} from '@/lib/mappers';
import {whatsappUrl} from '@/lib/whatsapp';
import {LoadingSkeleton} from './loading-skeleton';

export {PersonForm} from './person-form';

export default function People({supplier = false, id}: {supplier?: boolean; id?: string}) {
  const {state, isLive, companySession, fetchCustomersPage, fetchSuppliersPage, fetchCustomerProfileApi} = useStore();
  const tenantKey = isLive ? companySession?.tenantId || 'loading-company' : 'demo';
  const [loadedTenant, setLoadedTenant] = useState(tenantKey);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(false);
  const [collect,setCollect]=useState(false);
  const [creditAction,setCreditAction]=useState<'apply'|'refund'|null>(null);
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
    if (!isLive || !isDetailRoute || !id || !supplier) return;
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
    setDetailLoading(true);
    setCustomerProfileLoading(true);
    setCustomerProfileError('');
    fetchCustomerProfileApi(id)
      .then((data) => {
        if (active) {setCustomerProfile(data);setDetailRecord(mapCustomerFromApi(data.customer));}
      })
      .catch((error) => {
        if (active) {
          setCustomerProfile(null);
          setCustomerProfileError(error instanceof Error ? error.message : 'Failed to load customer activity.');
        }
      })
      .finally(() => { if (active) {setCustomerProfileLoading(false);setDetailLoading(false);} });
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
  if (isDetailRoute && isLive && !supplier && !person && customerProfileError) return <Empty title="Could not load customer" text={customerProfileError} action={<Btn secondary onClick={()=>setRefreshIndex(n=>n+1)}>Retry</Btn>}/>;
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
    total: (invoice.effectiveTotalPaise ?? invoice.totalPaise ?? 0) / 100,
    originalTotal: (invoice.originalTotalPaise ?? invoice.totalPaise ?? 0)/100,
    adjustmentTotalPaise: invoice.adjustmentTotalPaise || 0,
    netInvoice: (invoice.netInvoicePaise || 0)/100,
    settlementLabel: invoice.settlementLabel,
    returnStatus: invoice.returnStatus,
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
      {collect&&id&&<CustomerSettlement customerId={id} onClose={()=>setCollect(false)} onSuccess={()=>setRefreshIndex(n=>n+1)}/>}
      {creditAction&&id&&<CustomerCreditAction customerId={id} mode={creditAction} onClose={()=>setCreditAction(null)} onSaved={()=>setRefreshIndex(n=>n+1)}/>}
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
                          <th>Current invoice value</th>
                          <th>Due</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {bills.map((b) => (
                          <tr key={b.id} data-record-href={'/sales/' + b.id}>
                            <td>
                              <Link className="record-link" href={`${supplier ? '/purchases' : '/sales'}/${b.id}`}>
                                {(b as any).invoiceNumber || b.id}
                              </Link>
                            </td>
                            <td>{dateLabel(b.date)}</td>
                            <td>{!supplier && isLive ? <>
                              {(b.adjustmentTotalPaise || b.status==='Cancelled') ? <small>Original {money(b.originalTotal)}</small>:null}
                              <strong>{money(b.total)}</strong>
                              {b.returnCredit>0&&<small>Returned {money(b.returnCredit)} · Net {money(b.netInvoice)}</small>}
                              <small><Badge>{b.status === 'Cancelled' ? b.status : b.returnStatus || b.settlementLabel || b.status}</Badge></small>
                            </>:money(roundedTotal(b))}</td>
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
                          <span>Invoices after corrections</span>
                          <strong>{money((customerProfile.summary?.totalSalesPaise || 0) / 100)}</strong>
                        </div>
                        {(customerProfile.summary?.totalReturnsPaise || 0) > 0 && (
                          <div style={{display: 'flex', justifyContent: 'space-between', padding: '6px 0'}}>
                            <span>Return credits</span>
                            <strong className="negative">−{money((customerProfile.summary.totalReturnsPaise || 0) / 100)}</strong>
                          </div>
                        )}
                        <div style={{display:'flex',justifyContent:'space-between',padding:'6px 0'}}><span>Net purchases after returns</span><strong>{money((customerProfile.summary?.netSalesPaise||0)/100)}</strong></div>
                        {(customerProfile.summary?.totalRefundsPaise||0)>0&&<div><span>Money refunded </span><strong>{money(customerProfile.summary.totalRefundsPaise/100)}</strong></div>}
                        <div style={{display: 'flex', justifyContent: 'space-between', padding: '6px 0'}}>
                          <span>Money received</span>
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
                            <p>{item.title}</p>{item.originalAmountPaise != null && item.originalAmountPaise !== item.amountPaise && <small>Original {money(item.originalAmountPaise/100)}</small>}{item.returnStatus&&<small><Badge>{item.returnStatus}</Badge></small>}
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
                    {isLive && !supplier
                      ? customerProfile ? money((customerProfile.summary?.outstandingDuePaise || 0) / 100) : '—'
                      : money(bills.reduce((a, b) => a + balance(state, b), 0))}
                  </h1>
                  {isLive && !supplier && customerProfile && <>
                    <div className="notice spaced">
                      <strong>Customer balance available</strong>
                      <h2>{money((customerProfile.summary?.availableAdvancesPaise || 0) / 100)}</h2>
                      <small>Money available to refund or use on another bill.</small>
                    </div>
                    <div className="actions spaced">
                      {(customerProfile.summary?.outstandingDuePaise||0)>0&&<Btn onClick={()=>setCollect(true)}>Receive payment</Btn>}
                      {(customerProfile.summary?.availableAdvancesPaise||0)>0&&<>{(customerProfile.summary?.outstandingDuePaise||0)>0&&<Btn secondary onClick={()=>setCreditAction('apply')}>Use on a bill</Btn>}<Btn secondary onClick={()=>setCreditAction('refund')}>Refund customer</Btn></>}
                    </div>
                  </>}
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
                      <tr key={p.id} data-record-href={path + '/' + p.id}>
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
