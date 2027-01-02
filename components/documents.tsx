'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import {isNonGstInvoice} from '@/lib/invoice-numbering';
import {categoryInvoiceTaxDefaults, changeInvoicePriceMode, newServiceTaxDefaults, preferredInvoiceTemplate, serviceGstTemplateCompatible, applyInvoiceTaxType, composerInvoiceSeries, inferInvoiceTaxType, invoiceTemplateTaxFeedback, type InvoiceTaxType, type ItemTax} from '@/lib/invoice-tax-selection';
import InvoiceNumberPreview from './invoice-number-preview';
import {isNonGstTemplate} from '@/lib/extensions';
import {markChangesSaved} from './unsaved-changes';
import {customerMatchesSearch, customerSearchQuery} from '@/lib/customer-search';
import {effectiveInvoiceTotalPaise} from '@/lib/invoice-liability';
import {businessDate} from '@/lib/business-date';
import {documentRoundOffPaise, type DocumentRoundingPolicy} from '@/lib/document-rounding';
import {LoadingSkeleton} from './loading-skeleton';

import { useState, useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import Link from '@/components/workspace-navigation';
import {allocateDiscountPaise} from '@/lib/gst';
import { useRouter, useSearchParams } from '@/components/workspace-navigation';
import {
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  Printer,
  Download,
  ArrowUpRight,
  Check,
  FileText,
  AlertCircle,
  RotateCcw,
  Archive,
  MessageCircle,
} from 'lucide-react';
import { uploadFile } from '@/lib/upload';
import {
  Bill,
  Line,
  Purchase,
  uid,
  totals,
  lineTotal,
  roundedTotal,
  money,
  balance,
  paid,
  dateLabel,
  State,
} from '@/lib/domain';
import SupplyReference from './supply-reference';
const ProductForm = dynamic(() => import('./inventory').then(m => m.ProductForm), {loading: () => <LoadingSkeleton compact label="Opening product form…" />});
const SupplierSettlement = dynamic(() => import('./supplier-settlement'));
const SupplierDeadline = dynamic(() => import('./supplier-deadline'));
const ReceiptAccountEditor = dynamic(() => import('./receipt-account-editor'));
const InvoiceCorrections = dynamic(() => import('./invoice-corrections'));
import { assertOpen, nextDate } from '@/lib/closing';
import { issueBill, receivePurchase, addPayment } from '@/lib/operations';
import { useStore } from './store';
import { PageHead, Card, Btn, Field, Modal, SearchBox, Empty, Badge, csvDownload } from './ui';
const PaymentDialog = dynamic(() => import('./payments').then(module => module.PaymentDialog));
import { invoiceWhatsAppMessage, whatsappUrl } from '@/lib/whatsapp';
import { PersonForm } from './person-form';
import { InvoiceTemplate } from '@/lib/extensions';
const InvoicePaper = dynamic(() => import('./templates').then(m => m.TemplateInvoice), {loading: () => <LoadingSkeleton label="Loading invoice layout…" />});
const PrintDialog = dynamic(() => import('./templates').then(m => m.PrintDialog), {loading: () => <LoadingSkeleton compact label="Opening print options…" />});
import { mapPurchaseFromApi, mapInvoiceFromApi, mapQuotationFromApi, mapTemplateFromApi, mapCustomerFromApi, mapSupplierFromApi } from '@/lib/mappers';
import {sameGstState} from '@/lib/indian-states';
import PricingHelper from './pricing-helper';
import {
  IssueInvoiceModal,
  StockAllocationModal,
  CustomerReceiptModal,
  QuotationCancelModal,
  QuotationReopenModal,
  InvoiceCancelModal,
} from './sales-modals';

export { InvoicePaper };

const blankLine = (): Line => ({
  productId: '',
  name: '',
  qty: 1,
  rate: 0,
  discount: 0,
  tax: 18,
  taxTreatment: 'Taxable',
  serials: [],
  hsn: '998713',
  warranty: 0,
  clientLineKey: uid('CLK'),
});

const taxableMultiplier = (line: Line) =>
  line.taxTreatment === 'Exempt' || line.taxTreatment === 'NonGST' || !line.tax ? 1 : 1 + line.tax / 100;
const moneyRate = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const lineUsesInclusiveRate = (line: Line, documentInclusive: boolean) =>
  line.priceEntryMode ? line.priceEntryMode === 'Inclusive' : documentInclusive;
const inclusiveRate = (line: Line, documentInclusive: boolean) =>
  moneyRate(lineUsesInclusiveRate(line, documentInclusive) ? line.rate : line.rate * taxableMultiplier(line));
const exclusiveRate = (line: Line, documentInclusive: boolean) =>
  moneyRate(lineUsesInclusiveRate(line, documentInclusive) ? line.rate / taxableMultiplier(line) : line.rate);

const PC_COMPONENT_CATEGORIES = [
  'Processor', 'Motherboard', 'RAM', 'GPU', 'SSD', 'HDD', 'Cooler', 'SMPS', 'Cabinet',
  'Printer', 'Monitor', 'Keyboard & Mouse', 'UPS', 'Speaker', 'Gaming Pad', 'Headphones',
  'Wi-Fi Dongle', 'CPU Fan', 'External HDD', 'Antivirus', 'Operating System',
] as const;

export function DocumentComposer({
  purchase = false,
  quotation = false,
  existingId,
}: {
  purchase?: boolean;
  quotation?: boolean;
  existingId?: string;
}) {
  const {
    state,
    run,
    notify,
    isLive,
    savePurchaseApi,
    confirmPurchaseOrderApi,
    receivePurchaseStockApi,
    recordReceiveShortcutApi,
    recordReceiveAndPayShortcutApi,
    fetchSuppliersPage,
    fetchProductsPage,
    fetchCustomersPage,
    saveQuotationApi,
    fetchQuotationDetailApi,
    saveInvoiceDraftApi,
    fetchInvoiceDetailApi,
    issueInvoiceApi,
    refreshMasterData,
  } = useStore();
  const router = useRouter();
  const params = useSearchParams();

  const editId = params.get('edit') || (existingId && existingId !== 'new' ? existingId : undefined);
  const convertedFromQuotationId = params.get('fromQuotation');
  const [activeDraftId, setActiveDraftId] = useState<string | undefined>(editId);
  const isEditMode = !!editId;
  const isReceiptMode = purchase && !!existingId && existingId !== 'new';
  const [receiptLoaded, setReceiptLoaded] = useState(false);
  const receiptAttempt = useRef<{ key: string; fingerprint: string; date: string } | null>(null);
  const source = state.bills.find((b) => b.id === (params.get('from') || params.get('edit')));
  const existing = state.purchases.find((p) => p.id === (existingId || params.get('edit')));
  const job = state.jobs.find((j) => j.id === (params.get('job') || source?.jobId));
  const enquiry = state.enquiries.find((e) => e.id === params.get('enquiry'));
  const initialService = !!params.get('job') || !!job || source?.category === 'Service' || params.get('kind') === 'Service';
  const pcBuildMode = quotation && params.get('mode') === 'pc-build';

  const [loadedVersion, setLoadedVersion] = useState<number | undefined>((existing as any)?.version);
  const [loadedBillStatus, setLoadedBillStatus] = useState<string | undefined>((existing as any)?.billStatus);
  const [replacementNumber, setReplacementNumber] = useState('');
  const isPosted = purchase && (existing?.billStatus === 'Posted' || loadedBillStatus === 'Posted');

  const [customerId, setCustomerId] = useState(
    existing?.supplierId || source?.customerId || job?.customerId || enquiry?.customerId || params.get('customer') || ''
  );
  const [invoiceDiscountMode, setInvoiceDiscountMode] = useState<'Percentage' | 'Amount'>('Percentage');
  const [invoiceDiscount, setInvoiceDiscount] = useState(0);
  const [discountLabel, setDiscountLabel] = useState('');
  const [roundOff, setRoundOff] = useState((isEditMode ? (purchase ? existing?.roundOff : source?.roundOff) : 0) || 0);
  const [roundingPolicy, setRoundingPolicy] = useState<DocumentRoundingPolicy | undefined>(
    isEditMode || isReceiptMode ? (purchase ? (existing as any)?.roundingPolicy : (source as any)?.roundingPolicy) : 'NearestRupee'
  );
  const [originalLines, setOriginalLines] = useState<Line[]>(() => {
    if (existing) {
      return existing.lines.map((line: any) => ({
        ...line,
        clientLineKey: line.clientLineKey || uid('CLK'),
        qty: isReceiptMode ? Math.max(0, (line.quantityOrdered ?? line.qty) - (line.quantityReceived ?? 0) - (line.quantityCancelled ?? 0)) : (line.quantityOrdered ?? line.qty),
        serials: [],
      }));
    }
    if (source?.lines) {
      return source.lines.map((l: any) => ({
        ...l,
        clientLineKey: l.clientLineKey || uid('CLK'),
        serials: [],
      }));
    }
    if (job) {
      return newServiceTaxDefaults([
        {
          ...blankLine(),
          name: job.work || job.problem,
          rate: Math.max(
            0,
            (job.final || job.estimate) -
            job.parts.reduce((a, x) => a + (state.products.find((p) => p.id === x.productId)?.price || 0) * x.qty, 0)
          ),
        },
        ...job.parts.map((part) => {
          const p = state.products.find((p) => p.id === part.productId)!;
          return { ...blankLine(), productId: p.id, name: p.name, description: p.description || '', qty: part.qty, rate: p.price, tax: p.tax, hsn: p.hsn };
        }),
      ]);
    }
    return [];
  });
  const [billTaxType, setBillTaxType] = useState<InvoiceTaxType>(() => initialService && !source && !isEditMode && !params.get('from') && !convertedFromQuotationId ? originalLines.length ? inferInvoiceTaxType(originalLines) : 'NonGST' : inferInvoiceTaxType(originalLines));
  const taxTypeChosenByUser = useRef(false);
  const taxBeforeNonGst = useRef(new Map<string, ItemTax>());
  const hasBillTaxSelector = !purchase && !quotation;
  const taxSourceKey = `${editId || ''}|${params.get('from') || ''}|${params.get('job') || ''}`;
  useEffect(() => {
    taxTypeChosenByUser.current = false;
    taxBeforeNonGst.current.clear();
  }, [taxSourceKey]);

  function rememberItemTaxes(items: readonly Line[]) {
    for (const line of items) {
      if (line.clientLineKey && line.taxTreatment !== 'NonGST') {
        taxBeforeNonGst.current.set(line.clientLineKey, {tax: line.tax, taxTreatment: line.taxTreatment || 'Taxable'});
      }
    }
  }
  function setLines(next: Line[] | ((previous: Line[]) => Line[])) {
    setOriginalLines(previous => {
      const items = typeof next === 'function' ? next(previous) : next;
      if (!hasBillTaxSelector || billTaxType !== 'NonGST') return items;
      rememberItemTaxes(items);
      return applyInvoiceTaxType(items, 'NonGST');
    });
  }
  function hydrateTaxLines(items: Line[]) {
    if (!hasBillTaxSelector) {setOriginalLines(items); return;}
    const type = taxTypeChosenByUser.current ? billTaxType : inferInvoiceTaxType(items);
    if (!taxTypeChosenByUser.current) setBillTaxType(type);
    rememberItemTaxes(items);
    setOriginalLines(applyInvoiceTaxType(items, type === 'NonGST' ? 'NonGST' : 'Mixed'));
  }

  const [date, setDate] = useState(businessDate());
  const [due, setDue] = useState(
    existing?.due || nextDate(businessDate(), purchase ? 30 : quotation ? 7 : 0)
  );
  const [taxMode, setTaxMode] = useState<'Intra-state' | 'Inter-state'>(
    existing?.taxMode || source?.taxMode || 'Intra-state'
  );
  const [placeOfSupply, setPlaceOfSupply] = useState(
    existing?.placeOfSupply || source?.placeOfSupply || state.settings.state || ''
  );
  const [inclusive, setInclusive] = useState(existing?.inclusive ?? source?.inclusive ?? (initialService ? false : true));
  const invoiceDiscountBps = !purchase && !quotation && invoiceDiscountMode === 'Percentage' ? Math.round(invoiceDiscount * 100) : 0;
  const invoiceDiscountPaise = !purchase && !quotation && invoiceDiscountMode === 'Amount' ? Math.round(invoiceDiscount * 100) : 0;
  let discountShares: number[] = [];
  let invoiceDiscountError = '';
  if (invoiceDiscountPaise) {
    try {
      const bases = originalLines.map(line => Math.max(0, Math.round(lineTotal(line, inclusive, taxMode).base * 100)));
      discountShares = allocateDiscountPaise(bases, invoiceDiscountPaise);
    } catch {
      invoiceDiscountError = 'Invoice discount cannot exceed the amount before GST after item discounts.';
    }
  }
  const lines = originalLines.map((line, index) => ({...line, invoiceDiscountBps, invoiceLineDiscountPaise: discountShares[index] || 0}));
  const [notes, setNotes] = useState(existing?.notes || source?.notes || (pcBuildMode ? 'Pre-built PC configuration quotation.' : ''));
  const [category, setCategory] = useState<Bill['category']>(initialService ? 'Service' : source?.category || 'New goods');
  const service = !purchase && category === 'Service';
  const expectedSeries = composerInvoiceSeries(service ? 'Service' : 'Sale', lines, billTaxType);
  const [ref, setRef] = useState(existing?.reference || '');
  const [product, setProduct] = useState('');
  const [search, setSearch] = useState('');
  const [supplierSearch, setSupplierSearch] = useState('');
  const [supplierChoices, setSupplierChoices] = useState(state.suppliers);
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerSearchError, setCustomerSearchError] = useState('');
  const [customerSearchLoading, setCustomerSearchLoading] = useState(false);
  const [customerChoices, setCustomerChoices] = useState(state.customers);
  const [productChoices, setProductChoices] = useState(state.products);
  const supplierSearchRequestRef = useRef(0);
  const customerSearchRequestRef = useRef(0);
  const productSearchRequestRef = useRef(0);
  const [serialIndex, setSerialIndex] = useState<number | null>(null);
  const [serialText, setSerialText] = useState('');
  const [allocatingLineIndex, setAllocatingLineIndex] = useState<number | null>(null);
  const [newPerson, setNewPerson] = useState(false);
  const [review, setReview] = useState(false);
  const [newProduct, setNewProduct] = useState(false);
  const [serviceId, setServiceId] = useState('');
  const [pcCustom, setPcCustom] = useState({ label: '', category: '', description: '', price: '', qty: '1' });

  const addPcComponent = (categoryName: string) => {
    setLines(current => [
      ...current,
      {
        ...blankLine(),
        lineType: 'Charge',
        name: categoryName,
        description: `PC build component: ${categoryName}`,
        hsn: '847330',
        qty: 1,
        rate: 0,
      } as Line,
    ]);
  };

  const addPcCustomItem = () => {
    const name = pcCustom.label.trim() || pcCustom.category.trim();
    const quantity = Number(pcCustom.qty);
    const enteredPrice = Number(pcCustom.price);
    if (!name) return notify('Enter a label or category for the custom PC item.');
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isInteger(quantity)) return notify('Quantity must be a positive whole number.');
    if (!Number.isFinite(enteredPrice) || enteredPrice < 0) return notify('Price must be zero or greater.');
    setLines(current => [
      ...current,
      {
        ...blankLine(),
        lineType: 'Charge',
        name,
        description: pcCustom.description.trim() || (pcCustom.category.trim() ? `PC build component: ${pcCustom.category.trim()}` : ''),
        hsn: '847330',
        qty: quantity,
        rate: enteredPrice,
      } as Line,
    ]);
    setPcCustom({ label: '', category: '', description: '', price: '', qty: '1' });
  };

  const changePriceEntryMode = (nextInclusive: boolean) => {
    if (nextInclusive === inclusive) return;
    setLines(current => changeInvoicePriceMode(current, service ? 'Service' : 'Sale', inclusive, nextInclusive));
    setInclusive(nextInclusive);
  };

  const changeEnteredRate = (index: number, mode: 'Inclusive' | 'Exclusive', value: number) => {
    if (!Number.isFinite(value) || value < 0) return;
    setLines(current => current.map((line, lineIndex) => lineIndex === index ? {
      ...line,
      rate: moneyRate(value),
      priceEntryMode: mode,
    } : line));
  };

  const changeTaxTreatment = (index: number, selection: string) => {
    if (hasBillTaxSelector) {
      taxTypeChosenByUser.current = true;
      if ((selection === 'NonGST' && billTaxType === 'GST') || (selection !== 'NonGST' && billTaxType === 'NonGST')) setBillTaxType('Mixed');
    }
    setOriginalLines(current => current.map((line, lineIndex) => {
      if (lineIndex !== index) return line;
      if (selection === 'NonGST' || selection === 'Exempt') {
        return {...line, taxTreatment: selection, tax: 0};
      }
      return {...line, taxTreatment: 'Taxable', tax: Number(selection)};
    }));
  };
  const [payRows, setPayRows] = useState<{ account: string; amount: string; method: string }[]>([]);
  const [templateId, setTemplateId] = useState(source?.templateId || state.defaultTemplateId);
  const templateChosenByUser = useRef(false);
  const nonGstSelection = isNonGstInvoice(lines) || (hasBillTaxSelector && !lines.length && billTaxType === 'NonGST');
  const selectedTemplate = state.templates.find(template => template.id === templateId);
  const templateTaxFeedback = selectedTemplate ? invoiceTemplateTaxFeedback(nonGstSelection, isNonGstTemplate(selectedTemplate), service ? 'Service' : 'Sale') : null;

  function restoreItemTax(line: Line): ItemTax | undefined {
      const previous = line.clientLineKey ? taxBeforeNonGst.current.get(line.clientLineKey) : undefined;
      if (previous) return previous;
      const productRecord = productChoices.find(item => item.id === line.productId) || state.products.find(item => item.id === line.productId);
      if (productRecord) return {tax: productRecord.tax, taxTreatment: 'Taxable'};
      const serviceRecord = state.serviceCatalog.find(item => item.id === line.serviceId);
      return serviceRecord ? {tax: serviceRecord.tax, taxTreatment: 'Taxable'} :
        service && !isEditMode && !source && !line.productId ? {tax: 18, taxTreatment: 'Taxable'} : undefined;
  }
  function changeBillTaxType(next: InvoiceTaxType) {
    taxTypeChosenByUser.current = true;
    if (next === 'NonGST') rememberItemTaxes(originalLines);
    const restore = restoreItemTax;
    if (next === 'GST' && originalLines.some(line => line.taxTreatment === 'NonGST' && !restore(line))) {
      notify('Some original GST rates are unavailable. These items are set to 0%; choose their correct rates before issuing.');
    }
    setBillTaxType(next);
    setOriginalLines(current => applyInvoiceTaxType(current, next, restore));
    if (service) {
      const template = preferredInvoiceTemplate(state.templates, 'Service', next === 'NonGST', state.defaultTemplateId);
      if (template) {setTemplateId(template.id); templateChosenByUser.current = false;}
    }
  }
  useEffect(() => {
    // Initial demo state may render before live bootstrap completes. Only an
    // implicit selection follows the live default; explicit choices never switch.
    if (!templateChosenByUser.current && !source?.templateId && !params.get('edit') && !params.get('from')) {
      const preferred = preferredInvoiceTemplate(state.templates, service ? 'Service' : 'Sale', nonGstSelection, state.defaultTemplateId);
      if (!purchase && preferred) setTemplateId(preferred.id);
    }
  }, [isLive, state.defaultTemplateId, state.templates, source?.templateId, params, purchase, service, nonGstSelection]);
  const [shipSeparate, setShipSeparate] = useState(!!source?.shipTo);
  const [shipTo, setShipTo] = useState(
    source?.shipTo || { name: '', address: '', phone: '', state: 'Tamil Nadu', postalCode: '' }
  );
  // The address on a document is a snapshot. It may be corrected for this one
  // invoice without silently changing the customer's master record.
  const [billTo, setBillTo] = useState(
    source?.billTo || { name: '', address: '', phone: '', state: '', stateCode: '', postalCode: '' }
  );
  const hydratedCustomerRef = useRef(source?.billTo ? customerId : '');
  const [orderRef, setOrderRef] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [dispatch, setDispatch] = useState('');
  const [busy, setBusy] = useState(false);
  const [attachmentFileId, setAttachmentFileId] = useState((existing as any)?.attachmentFileId || '');
  const [attachmentName, setAttachmentName] = useState('');
  const [uploadingAttachment, setUploadingAttachment] = useState(false);

  // Phase 3.5 & 4 Modals
  const [postModalOpen, setPostModalOpen] = useState(false);
  const [postInvoiceNumber, setPostInvoiceNumber] = useState('');
  const [postInvoiceDate, setPostInvoiceDate] = useState(businessDate());
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [payAccount, setPayAccount] = useState('Cash');
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [conflictMessage, setConflictMessage] = useState('');
  const [receiveShortcutKey, setReceiveShortcutKey] = useState(() => `record-receive-${uid('IDEM')}`);
  const [receivePayShortcutKey, setReceivePayShortcutKey] = useState(() => `record-receive-pay-${uid('IDEM')}`);
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [issueTargetDraft, setIssueTargetDraft] = useState<{ id: string; version: number; totalPaise: number; customerId: string } | null>(null);

  const [id] = useState(
    existing?.id ||
    (quotation && params.get('edit') ? source?.id : undefined) ||
    `${purchase ? 'PUR' : quotation ? 'QUO' : service ? 'SVC' : 'INV'}-2026-${String(
      100 + state.bills.length + state.purchases.length + 1
    ).padStart(4, '0')}`
  );

  const person = purchase
    ? supplierChoices.find((c) => c.id === customerId) || state.suppliers.find((c) => c.id === customerId)
    : customerChoices.find((c) => c.id === customerId) || state.customers.find((c) => c.id === customerId);

  const setSupplyFromDestination = (destinationState: string, destinationCode = '') => {
    const nextPlace = destinationState.trim() || state.settings.state?.trim() || '';
    setPlaceOfSupply(nextPlace);
    const sameState = sameGstState(state.settings.state, nextPlace, state.settings.stateCode, destinationCode);
    if (sameState !== undefined) setTaxMode(sameState ? 'Intra-state' : 'Inter-state');
  };

  useEffect(() => {
    if (purchase || !person || hydratedCustomerRef.current === person.id) return;
    const next = {
      name: person.name || '',
      address: person.address || '',
      phone: person.phone || '',
      state: (person as any)?.details?.state || (person as any)?.state || '',
      stateCode: (person as any)?.details?.stateCode || (person as any)?.stateCode || (person.gst?.slice(0,2).match(/^\d{2}$/)?.[0] || ''),
      postalCode: (person as any)?.details?.postalCode || (person as any)?.postalCode || '',
    };
    setBillTo(next);
    hydratedCustomerRef.current = person.id;
    if (!shipSeparate) setSupplyFromDestination(next.state, next.stateCode);
  }, [purchase, person?.id, shipSeparate, state.settings.state, state.settings.stateCode]);

  useEffect(() => {
    if (!purchase && !placeOfSupply.trim() && state.settings.state?.trim()) {
      setSupplyFromDestination(state.settings.state, state.settings.stateCode);
    }
  }, [purchase, placeOfSupply, state.settings.state, state.settings.stateCode]);

  const lineSubtotalPaise = Math.round(totals({lines, inclusive, taxMode}).total * 100);
  const effectiveRoundOff = documentRoundOffPaise(lineSubtotalPaise, Math.round(roundOff * 100), roundingPolicy) / 100;
  const bill: Bill = {
    invoiceDiscountBps, invoiceDiscountPaise, discountLabel, roundOff: effectiveRoundOff, roundingPolicy,
    id,
    customerId,
    date,
    due,
    kind: quotation ? 'Quotation' : service ? 'Service' : 'Sale',
    category,
    status: quotation ? 'Draft' : 'Issued',
    lines,
    inclusive,
    taxMode,
    placeOfSupply,
    notes,
    profit: null,
    templateId,
    billTo,
    shipTo: shipSeparate ? shipTo : undefined,
    orderRef,
    deliveryNote,
    dispatch,
    jobId: service ? job?.id : undefined,
    enquiryId: source?.enquiryId || enquiry?.id,
    sourceId: quotation ? undefined : source?.id,
  };

  const doc: Purchase = {
    roundOff: effectiveRoundOff, roundingPolicy,
    id,
    supplierId: customerId,
    date,
    due,
    reference: ref,
    status: 'Ordered',
    lines: lines.map((l: any) => ({
      ...l,
      clientLineKey: l.clientLineKey || uid('CLK'),
    })),
    inclusive,
    taxMode,
    placeOfSupply,
    notes,
    attachmentFileId: attachmentFileId || undefined,
  };

  const sum = totals(bill);

  useEffect(() => {
    if (!purchase || !isLive) return;
    const requestId = ++supplierSearchRequestRef.current;
    const timer = window.setTimeout(() => {
      fetchSuppliersPage({ limit: 15, q: supplierSearch.trim() || undefined }).then(result => {
        if (requestId === supplierSearchRequestRef.current) setSupplierChoices(previous => [...result.records, ...previous.filter(s => s.id === customerId && !result.records.some(item => item.id === s.id))]);
      }).catch(() => { });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [purchase, isLive, supplierSearch, customerId, fetchSuppliersPage]);

  useEffect(() => {
    if (purchase || !isLive) return;
    const requestId = ++customerSearchRequestRef.current;
    setCustomerSearchLoading(true);
    setCustomerSearchError('');
    const timer = window.setTimeout(() => {
      fetchCustomersPage({ limit: 15, q: customerSearchQuery(customerSearch) || undefined, status: 'Active' }).then(result => {
        if (requestId === customerSearchRequestRef.current) setCustomerChoices(previous => [...result.records, ...previous.filter(customer => customer.id === customerId && !result.records.some(item => item.id === customer.id))]);
      }).catch(() => {if (requestId === customerSearchRequestRef.current) setCustomerSearchError('Could not search customers. Please try again.');}).finally(() => {if (requestId === customerSearchRequestRef.current) setCustomerSearchLoading(false);});
    }, 250);
    return () => {window.clearTimeout(timer); customerSearchRequestRef.current += 1;};
  }, [purchase, isLive, customerSearch, customerId, fetchCustomersPage]);

  useEffect(() => {
    if (!isLive || !customerId) return;
    const choices = purchase ? supplierChoices : customerChoices;
    if (choices.some(person => person.id === customerId)) return;
    let active = true;
    const url = '/api/master/' + (purchase ? 'suppliers/' : 'customers/') + encodeURIComponent(customerId);
    fetch(url, {cache: 'no-store'}).then(async response => {
      if (!response.ok) throw Error('Could not load selected party.');
      return response.json();
    }).then(raw => {
      if (!active) return;
      if (purchase) {
        const supplier = mapSupplierFromApi(raw.supplier || raw);
        setSupplierChoices(previous => previous.some(item => item.id === supplier.id) ? previous : [...previous, supplier]);
      } else {
        const customer = mapCustomerFromApi(raw.customer || raw);
        setCustomerChoices(previous => previous.some(item => item.id === customer.id) ? previous : [...previous, customer]);
      }
    }).catch(() => {if (active) setCustomerSearchError('Could not load the selected customer or supplier.');});
    return () => {active = false;};
  }, [isLive, purchase, customerId, supplierChoices, customerChoices]);

  useEffect(() => {
    if (!isLive) return;
    const requestId = ++productSearchRequestRef.current;
    const timer = window.setTimeout(() => {
      fetchProductsPage({ limit: 15, q: search.trim() || undefined, status: 'Active' }).then(result => {
        if (requestId === productSearchRequestRef.current) setProductChoices(result.records);
      }).catch(() => { });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [isLive, search, fetchProductsPage]);

  const reloadLatestDraft = async () => {
    const fromId = params.get('from');
    if (!editId && !fromId) return;
    const loadId = editId || fromId;
    if (!loadId) return;
    taxTypeChosenByUser.current = false;
    taxBeforeNonGst.current.clear();
    try {
      if (purchase) {
        setReceiptLoaded(false);
        const res = await fetch(`/api/purchases/${encodeURIComponent(loadId)}`);
        if (!res.ok) throw new Error('Failed to load purchase draft.');
        const data = await res.json();
        const p = data.purchase || data;
        setRoundingPolicy(p.roundingPolicy);
        setRoundOff((p.roundOffPaise || 0) / 100);
        setLoadedVersion(p.version);
        setLoadedBillStatus(p.billStatus);
        if (p.supplierId) setCustomerId(p.supplierId);
        if (!isReceiptMode && (p.orderDate || p.date)) setDate(p.orderDate || p.date);
        if (p.dueDate || p.due) setDue(p.dueDate || p.due);
        if (p.taxMode) setTaxMode(p.taxMode);
        if (p.placeOfSupply) setPlaceOfSupply(p.placeOfSupply);
        if (p.inclusive !== undefined) setInclusive(p.inclusive);
        if (p.notes !== undefined) setNotes(p.notes);
        if (p.supplierInvoiceNumber || p.reference) setRef(p.supplierInvoiceNumber || p.reference);
        if (p.attachmentFileId) setAttachmentFileId(p.attachmentFileId);
        const mapped = mapPurchaseFromApi(p);
        setLines(mapped.lines.map((line: any) => ({
          ...line,
          qty: isReceiptMode ? Math.max(0, line.quantityOrdered - line.quantityReceived - line.quantityCancelled) : line.quantityOrdered,
          serials: [],
        })));
        setReceiptLoaded(true);
        notify('Reloaded latest purchase draft.');
      } else if (quotation) {
        const data = await fetchQuotationDetailApi(loadId);
        const q = data.quotation || data;
        setRoundingPolicy(editId ? q.roundingPolicy : 'NearestRupee');
        setRoundOff(editId ? (q.roundOffPaise || 0) / 100 : 0);
        setCategory(q.invoiceKind === 'Service' || q.businessCategory === 'Service' ? 'Service' : q.businessCategory === 'UsedGoods' ? 'Used goods' : 'New goods');
        setLoadedVersion(q.version);
        if (q.customerId) setCustomerId(q.customerId);
        if (q.quotationDate || q.date) setDate(q.quotationDate || q.date);
        if (q.validUntil || q.due) setDue(q.validUntil || q.due);
        if (q.taxMode) setTaxMode(q.taxMode);
        if (q.placeOfSupply) setPlaceOfSupply(q.placeOfSupply);
        if (q.billTo) setBillTo(q.billTo);
        if (q.shipTo) { setShipSeparate(true); setShipTo(q.shipTo); } else setShipSeparate(false);
        if (q.inclusive !== undefined) setInclusive(q.inclusive);
        if (q.notes !== undefined) setNotes(q.notes);
        if (q.templateId) setTemplateId(q.templateId);
        if (q.orderReference) setOrderRef(q.orderReference);
        if (q.lines?.length) {
          hydrateTaxLines(q.lines.map((l: any) => ({
            ...blankLine(),
            productId: l.productId || '',
            name: l.name || l.description || '',
            qty: l.qty ?? l.quantity ?? 1,
            rate: l.rate ?? (l.unitRatePaise ? l.unitRatePaise / 100 : 0),
            discount: l.discount ?? (l.discountValue ? l.discountValue / 100 : 0),
            discountType: l.discountType || 'Percentage',
            tax: l.tax ?? (l.taxBasisPoints ? l.taxBasisPoints / 100 : 0),
            taxTreatment: l.taxTreatment || 'Taxable',
            priceEntryMode: l.priceEntryMode || (l.inclusive === false ? 'Exclusive' : l.inclusive === true ? 'Inclusive' : undefined),
            directCost: l.directCostPaise == null ? undefined : l.directCostPaise / 100,
            directCostConfirmed: l.directCostConfirmed === true,
            hsn: l.hsn || '',
            sac: l.sac || '',
            warranty: l.warranty ?? l.warrantyMonths ?? 0,
            lineType: l.lineType || 'Product',
            stockAllocations: l.stockAllocations || [],
            serials: l.serials || [],
            clientLineKey: l.clientLineKey || uid('CLK'),
          })));
        }
        notify('Loaded quotation details.');
      } else {
        if (fromId) {
          const data = await fetchQuotationDetailApi(fromId);
          const q = data.quotation || data;
          setRoundingPolicy(q.roundingPolicy);
          setRoundOff((q.roundOffPaise || 0) / 100);
          setCategory(q.invoiceKind === 'Service' || q.businessCategory === 'Service' ? 'Service' : q.businessCategory === 'UsedGoods' ? 'Used goods' : 'New goods');
          if (q.customerId) setCustomerId(q.customerId);
          if (q.taxMode) setTaxMode(q.taxMode);
          if (q.placeOfSupply) setPlaceOfSupply(q.placeOfSupply);
          if (q.billTo) setBillTo(q.billTo);
          if (q.shipTo) { setShipSeparate(true); setShipTo(q.shipTo); } else setShipSeparate(false);
          if (q.inclusive !== undefined) setInclusive(q.inclusive);
          if (q.notes !== undefined) setNotes(q.notes);
          if (q.templateId) setTemplateId(q.templateId);
          if (q.lines?.length) {
            hydrateTaxLines(q.lines.map((l: any) => ({
              ...blankLine(),
              productId: l.productId || '',
              name: l.name || l.description || '',
              qty: l.qty ?? l.quantity ?? 1,
              rate: l.rate ?? (l.unitRatePaise ? l.unitRatePaise / 100 : 0),
              discount: l.discount ?? (l.discountValue ? l.discountValue / 100 : 0),
              discountType: l.discountType || 'Percentage',
              tax: l.tax ?? (l.taxBasisPoints ? l.taxBasisPoints / 100 : 0),
              taxTreatment: l.taxTreatment || 'Taxable',
              priceEntryMode: l.priceEntryMode || (l.inclusive === false ? 'Exclusive' : l.inclusive === true ? 'Inclusive' : undefined),
              hsn: l.hsn || '',
              sac: l.sac || '',
              warranty: l.warranty ?? l.warrantyMonths ?? 0,
              lineType: l.lineType || 'Product',
              stockAllocations: [],
              serials: [],
              clientLineKey: uid('CLK'),
            })));
          }
          notify('Loaded items from quotation.');
        } else if (editId) {
          const data = await fetchInvoiceDetailApi(editId, 'invoice');
          const inv = data.invoice || data;
          setInvoiceDiscountMode(inv.invoiceDiscountPaise ? 'Amount' : 'Percentage');
          setInvoiceDiscount((inv.invoiceDiscountPaise || inv.invoiceDiscountBps || 0)/100);
          setDiscountLabel(inv.discountLabel || '');
          setRoundOff((inv.roundOffPaise || 0)/100);
          setRoundingPolicy(inv.roundingPolicy);
          setLoadedVersion(inv.version);
          setLoadedBillStatus(inv.status);
          setReplacementNumber(inv.status === 'Draft' ? inv.numberReuse?.number || '' : '');
          if (inv.customerId) setCustomerId(inv.customerId);
          if (inv.invoiceDate || inv.date) setDate(inv.invoiceDate || inv.date);
          if (inv.dueDate || inv.due) setDue(inv.dueDate || inv.due);
          if (inv.taxMode) setTaxMode(inv.taxMode);
          if (inv.placeOfSupply) setPlaceOfSupply(inv.placeOfSupply);
          if (inv.billTo) setBillTo(inv.billTo);
          if (inv.shipTo) { setShipSeparate(true); setShipTo(inv.shipTo); } else setShipSeparate(false);
          if (inv.inclusive !== undefined) setInclusive(inv.inclusive);
          if (inv.notes !== undefined) setNotes(inv.notes);
          if (inv.templateId) setTemplateId(inv.templateId);
          if (inv.orderReference) setOrderRef(inv.orderReference);
          if (inv.deliveryNote) setDeliveryNote(inv.deliveryNote);
          if (inv.dispatchThrough) setDispatch(inv.dispatchThrough);
          if (inv.lines?.length) {
            hydrateTaxLines(inv.lines.map((l: any) => ({
              ...blankLine(),
              productId: l.productId || '',
              name: l.name || l.description || '',
              qty: l.qty ?? l.quantity ?? 1,
              rate: l.rate ?? (l.unitRatePaise ? l.unitRatePaise / 100 : 0),
              discount: l.discount ?? (l.discountValue ? l.discountValue / 100 : 0),
              discountType: l.discountType || 'Percentage',
              tax: l.tax ?? (l.taxBasisPoints ? l.taxBasisPoints / 100 : 0),
              taxTreatment: l.taxTreatment || 'Taxable',
              priceEntryMode: l.priceEntryMode || (l.inclusive === false ? 'Exclusive' : l.inclusive === true ? 'Inclusive' : undefined),
              hsn: l.hsn || '',
              sac: l.sac || '',
              warranty: l.warranty ?? l.warrantyMonths ?? 0,
              lineType: l.lineType || 'Product',
              stockAllocations: l.stockAllocations || [],
              serials: l.stockAllocations?.flatMap((a: any) => a.serials || []) || l.serials || [],
              clientLineKey: l.clientLineKey || uid('CLK'),
              directCost: l.directCostPaise == null ? undefined : l.directCostPaise / 100,
              directCostConfirmed: l.directCostConfirmed === true,
            })));
          }
          notify('Reloaded latest invoice draft.');
        }
      }
    } catch (err: any) {
      notify(err.message || 'Could not reload document details.');
    }
  };

  useEffect(() => {
    if (isLive && (isEditMode || (!purchase && params.get('from')))) {
      reloadLatestDraft();
    } else if (isLive && !purchase && params.get('job') && !isEditMode) {
      const jobId = params.get('job')!;
      fetch(`/api/services/${encodeURIComponent(jobId)}`)
        .then((r) => r.json())
        .then((data) => {
          const j = data.job || data;
          if (j.customerId) setCustomerId(j.customerId);
          setCategory('Service');
          const serviceLines: Line[] = [];
          const labourPaise = j.estimate?.estimatedCostPaise || 0;
          serviceLines.push({
            ...blankLine(),
            name: `${j.device?.brand || ''} ${j.device?.model || ''} - Repair Service: ${j.reportedProblem || 'Service Work'}`.trim(),
            qty: 1,
            rate: labourPaise ? labourPaise / 100 : 0,
            lineType: 'Service',
            sac: '998713',
            serviceJobId: j._id,
            clientLineKey: uid('CLK'),
          });
          for (const p of (j.parts || [])) {
            if (p.reversed) continue;
            serviceLines.push({
              ...blankLine(),
              productId: p.productId,
              partId: p.partId,
              name: p.productName,
              qty: p.quantity,
              rate: (p.billingRatePaise || p.unitCostPaise || 0) / 100,
              tax: (p.taxBasisPoints ?? 1800) / 100,
              hsn: p.hsn || '847330',
              lineType: 'ConsumedPart',
              priceEntryMode: p.priceEntryMode || 'Inclusive',
              serviceJobId: j._id,
              serials: p.serials || [],
              clientLineKey: uid('CLK'),
            });
          }
          rememberItemTaxes(serviceLines);
          const defaults = taxTypeChosenByUser.current ? serviceLines : newServiceTaxDefaults(serviceLines);
          hydrateTaxLines(defaults);
          notify('Loaded service job details and consumed parts.');
        })
        .catch(() => { });
    }
  }, [isLive, isEditMode, editId]);

  function update(i: number, k: keyof Line, v: unknown) {
    if (isReceiptMode && k !== 'qty' && k !== 'serials') return;
    setLines((ls) => ls.map((l, n) => (n === i ? { ...l, [k]: v, ...(k === 'qty' ? { serials: [] } : {}) } : l)));
  }

  async function uploadPurchaseAttachment(file?: File) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return notify('Attachment must be 5 MB or smaller.');
    setUploadingAttachment(true);
    try {
      const data = await uploadFile(file);
      setAttachmentFileId(data._id || data.id);
      setAttachmentName(file.name);
      notify('Supplier document attached.');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Attachment upload failed.');
    } finally {
      setUploadingAttachment(false);
    }
  }

  function addProduct() {
    if (isReceiptMode) {
      notify('Receive products already on this purchase. Create a separate purchase for additional items.');
      return;
    }
    const p = productChoices.find((p) => p.id === product) || state.products.find((p) => p.id === product);
    if (!p) return;
    if (lines.some((l) => l.productId === p.id && l.lineType !== 'Charge')) {
      notify('This product is already added. Change its quantity in the row.');
      return;
    }
    const addedLine = {
        ...blankLine(),
        productId: p.id,
        lineType: 'Product',
        name: p.name,
        description: p.description || '',
        qty: 1,
        rate: purchase
          ? inclusive
            ? p.cost
            : p.cost / (1 + p.tax / 100)
          : inclusive
            ? p.price
            : Math.round((p.price / (1 + p.tax / 100)) * 100) / 100,
        discount: 0,
        tax: p.tax,
        priceEntryMode: inclusive ? 'Inclusive' : 'Exclusive',
        serials: [],
        isSerialTracked: p.isSerialTracked,
        hsn: p.hsn,
        warranty: p.warranty,
        clientLineKey: uid('CLK'),
      } as Line;
    const defaultUsedSale = hasBillTaxSelector && p.condition === 'Used' && lines.length === 0 &&
      !taxTypeChosenByUser.current && !isEditMode && !source && !replacementNumber;
    if (defaultUsedSale) {
      rememberItemTaxes([addedLine]);
      const defaults = categoryInvoiceTaxDefaults('Used goods', [addedLine]);
      setOriginalLines(defaults.lines);
      setBillTaxType(defaults.taxType);
      const preferred = preferredInvoiceTemplate(state.templates, 'Sale', true, state.defaultTemplateId);
      if (preferred) setTemplateId(preferred.id);
      templateChosenByUser.current = false;
    } else setLines(ls => [...ls, addedLine]);
    if (p.condition === 'Used' && lines.length === 0) setCategory('Used goods');
    setProduct('');
  }

  function reorder(i: number, dir: number) {
    const next = [...lines];
    [next[i], next[i + dir]] = [next[i + dir], next[i]];
    setLines(next);
  }

  function validateBasic(forIssue = false): boolean {
    if (!purchase && !billTo.name.trim()) {
      notify('Enter the bill-to name for this document. Billing address is optional.');
      return false;
    }
    if (shipSeparate && !shipTo.name.trim()) {
      notify('Enter the ship-to name, or use the billing details. The delivery address is optional.');
      return false;
    }
    if (!purchase) {
      if (!placeOfSupply.trim()) {
        notify('Enter the place of supply.');
        return false;
      }
      const destination = shipSeparate ? shipTo : billTo;
      const destinationMatchesPlace = destination.state?.trim()
        ? sameGstState(destination.state, placeOfSupply, destination.stateCode)
        : undefined;
      if (destinationMatchesPlace === false) {
        notify('Place of supply must match the bill-to or ship-to state. Correct either field.');
        return false;
      }
      const sameState = sameGstState(state.settings.state, placeOfSupply, state.settings.stateCode);
      if (sameState === true && taxMode === 'Inter-state') {
        notify('Interstate supply needs a destination outside the shop state. Choose Within state for CGST + SGST.');
        return false;
      }
      if (sameState === false && taxMode === 'Intra-state') {
        notify('A destination outside the shop state needs Interstate / IGST.');
        return false;
      }
    }
    if (
      !person ||
      !lines.length ||
      lines.some(
        (l) =>
          typeof l.name !== 'string' || !l.name.trim() ||
          ![l.qty, l.rate, l.discount, l.tax].every(Number.isFinite) ||
          l.qty <= 0 ||
          !Number.isInteger(l.qty) ||
          l.rate < 0 ||
          l.discount < 0 ||
          l.discount > (l.discountType === 'Amount' ? l.qty * l.rate : 100) ||
          l.tax < 0 ||
          l.tax > 100
      ) ||
      due < date
    ) {
      notify('Choose a customer/supplier, add valid items and check the due date.');
      return false;
    }
    return true;
  }

  async function handlePurchaseAction(action: 'draft' | 'confirm' | 'post' | 'receive' | 'receive_pay') {
    if (busy) return;
    // Receiving is independent of bill editing and payment. No due-date or rate
    // validation is needed; the server owns the original purchase snapshot.
    if (isReceiptMode) {
      if (!editId || !receiptLoaded) { notify('Wait for the purchase to load, or reload it before receiving.'); return; }
      const productLines = lines.filter(line => line.lineType !== 'Charge');
      for (const line of productLines as any[]) {
        const remaining = line.quantityOrdered - line.quantityReceived - line.quantityCancelled;
        if (!line.lineId || !Number.isInteger(line.qty) || line.qty < 0 || line.qty > remaining) {
          notify('Enter a whole quantity between zero and the remaining quantity for each product.'); return;
        }
        if (line.qty > 0 && (line.isSerialTracked ? line.serials.length !== line.qty : line.serials.length !== 0)) {
          notify(line.isSerialTracked ? `Enter ${line.qty} serial numbers for ${line.name}.` : `${line.name} does not track serial numbers.`); return;
        }
      }
      const receiptLines = productLines.filter(line => line.qty > 0).map((line: any) => ({
        lineId: line.lineId, quantityReceived: line.qty, serials: line.serials || [],
      }));
      if (!receiptLines.length) { notify('Enter a quantity to receive for at least one product.'); return; }
      const fingerprint = JSON.stringify(receiptLines);
      if (receiptAttempt.current && receiptAttempt.current.fingerprint !== fingerprint) {
        notify('The previous receipt attempt has different quantities. Reopen the purchase and check its receipt history before submitting a changed receipt.'); return;
      }
      receiptAttempt.current ??= {
        key: `receipt-${crypto.randomUUID()}`, fingerprint,
        date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
      };
      setBusy(true);
      try {
        const ok = await receivePurchaseStockApi(editId, receiptLines, {
          idempotencyKey: receiptAttempt.current.key, receiptDate: receiptAttempt.current.date,
        });
        if (ok) { notify('Stock received. No supplier payment was recorded; any unpaid amount remains due.'); router.push('/purchases/' + editId); }
      } catch (error: unknown) {
        notify(error instanceof Error ? error.message : 'Unable to receive stock.');
      } finally { setBusy(false); }
      return;
    }
    if (!validateBasic()) return;

    if (!isLive) {
      // Fallback in-memory
      const ok = run((s) => {
        let next: State = s;
        assertOpen(s, date);
        if (action === 'post' || action === 'receive' || action === 'receive_pay') {
          next = receivePurchase(s, doc);
        } else {
          if (s.purchases.some((p) => p.id === id)) throw new Error('Purchase number already exists.');
          next = { ...s, purchases: [doc, ...s.purchases] };
        }
        return next;
      }, 'Purchase updated.');
      if (ok) router.push('/purchases/' + id);
      return;
    }

    setBusy(true);
    try {
      if (action === 'draft') {
        const res = await savePurchaseApi(doc, false, isEditMode ? editId : undefined, isEditMode ? loadedVersion : undefined);
        if (res.success) {
          notify('Purchase draft saved.');
          router.push('/purchases/' + (res.purchase?._id || res.purchase?.id || id));
        } else {
          if (res.error?.includes('conflict') || res.error?.includes('version') || res.error?.includes('409')) {
            setConflictMessage(res.error);
            setConflictModalOpen(true);
          } else {
            notify(res.error || 'Failed to save purchase draft.');
          }
        }
      } else if (action === 'confirm') {
        const saveRes = await savePurchaseApi(doc, false);
        if (!saveRes.success) {
          notify(saveRes.error || 'Failed to save purchase order.');
          return;
        }
        const purId = saveRes.purchase?._id || saveRes.purchase?.id || id;
        const confRes = await confirmPurchaseOrderApi(purId, saveRes.purchase?.version || 1);
        if (confRes.success) {
          notify('Purchase order confirmed.');
          router.push('/purchases/' + purId);
        } else {
          notify(confRes.error || 'Saved as draft, but could not confirm order.');
          router.push('/purchases/' + purId);
        }
      } else if (action === 'post') {
        if (!postInvoiceNumber && ref) setPostInvoiceNumber(ref);
        setPostModalOpen(true);
      } else if (action === 'receive') {
        if (!ref.trim()) {
          notify('Enter the supplier invoice number before recording and receiving stock.');
          return;
        }
        const receiptLines = lines
          .filter((l: any) => l.lineType !== 'Charge')
          .map((l: any) => ({
            clientLineKey: l.clientLineKey,
            quantityReceived: l.qty,
            serials: l.serials || [],
          }));
        const res = await recordReceiveShortcutApi({
          purchase: { ...doc, supplierInvoiceNumber: ref.trim(), supplierInvoiceDate: postInvoiceDate },
          receiptLines,
          supplierInvoiceNumber: ref.trim(),
          supplierInvoiceDate: postInvoiceDate,
          idempotencyKey: receiveShortcutKey,
        });
        if (res.success) {
          setReceiveShortcutKey(`record-receive-${uid('IDEM')}`);
          notify('Purchase created and stock received.');
          router.push('/purchases/' + (res.purchase?._id || res.purchase?.id || id));
        } else {
          notify(res.error || 'Failed to record and receive purchase.');
        }
      } else if (action === 'receive_pay') {
        if (sum.total <= 0) {
          notify('Nothing to pay. Use Receive items to record the stock.');
          return;
        }
        if (!postInvoiceNumber && ref) setPostInvoiceNumber(ref);
        setPayModalOpen(true);
      }
    } catch (error: unknown) {
      notify(error instanceof Error ? error.message : 'Unable to save purchase.');
    } finally {
      setBusy(false);
    }
  }

  async function submitPostModal(e: React.FormEvent) {
    e.preventDefault();
    if (!postInvoiceNumber.trim()) return notify('Enter the supplier invoice number.');
    setBusy(true);
    try {
      const res = await savePurchaseApi(
        {
          ...doc,
          reference: postInvoiceNumber.trim(),
          supplierInvoiceDate: postInvoiceDate,
        },
        true
      );
      if (res.success) {
        setPostModalOpen(false);
        notify('Supplier bill posted.');
        router.push('/purchases/' + (res.purchase?._id || res.purchase?.id || id));
      } else {
        notify(res.error || 'Failed to post supplier bill.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitReceiveAndPay(e: React.FormEvent) {
    e.preventDefault();
    if (!postInvoiceNumber.trim()) return notify('Enter the supplier invoice number.');
    setBusy(true);
    try {
      const receiptLines = lines
        .filter((l: any) => l.lineType !== 'Charge')
        .map((l: any) => ({
          clientLineKey: l.clientLineKey,
          quantityReceived: l.qty,
          serials: l.serials || [],
        }));
      const res = await recordReceiveAndPayShortcutApi({
        purchase: {
          ...doc,
          reference: postInvoiceNumber.trim(),
          supplierInvoiceDate: postInvoiceDate,
        },
        receiptLines,
        payment: {
          components: [{
            amountPaise: Math.round(sum.total * 100),
            account: payAccount === 'Cash' ? 'Cash' : 'Bank',
            method: payAccount === 'Cash' ? 'Cash' : 'BankTransfer',
            reference: '',
          }],
          recordExcessAsAdvance: false,
          notes: '',
        },
        supplierInvoiceNumber: postInvoiceNumber.trim(),
        supplierInvoiceDate: postInvoiceDate,
        idempotencyKey: receivePayShortcutKey,
      });
      if (res.success) {
        setReceivePayShortcutKey(`record-receive-pay-${uid('IDEM')}`);
        setPayModalOpen(false);
        notify('Purchase created, stock received, and payment settled.');
        router.push('/purchases/' + (res.purchase?._id || res.purchase?.id || id));
      } else {
        notify(res.error || 'Failed to record receive and pay.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSalesAction(action: 'save_draft' | 'issue') {
    if (invoiceDiscountError) { notify(invoiceDiscountError); return; }
    if (templateTaxFeedback?.blocked) {notify(templateTaxFeedback.message); return;}
    if (busy) return;
    const wrongLine = lines.findIndex(l => category !== 'Service'
      ? l.lineType === 'Service' || l.lineType === 'ConsumedPart'
      : l.lineType === 'Product' || (!l.lineType && !!l.productId));
    if (wrongLine >= 0) {
      notify(`Item ${wrongLine + 1}: ${category === 'Service' ? 'Use consumed parts from the service job, or bill this product on a sales invoice.' : 'Choose Service in Business category for service-only billing. If product rows are present, bill the services separately; consumed parts must come from their service job.'}`);
      return;
    }
    if (action === 'issue' && payRows.some(p => !/^\d+(?:\.\d{1,2})?$/.test(p.amount.trim()) || Number(p.amount) <= 0)) {
      notify('Enter a positive payment amount with up to two decimal places, or remove the unused payment row for credit.');
      return;
    }
    if (!validateBasic(action === 'issue')) return;

    if (!isLive) {
      return saveSales();
    }

    if (!quotation && action === 'issue') {
      const missing = lines.findIndex(l => l.lineType !== 'Service' && l.lineType !== 'Charge' && l.lineType !== 'ConsumedPart' && l.productId &&
        (l.stockAllocations ?? []).reduce((n, a) => n + a.quantity, 0) !== l.qty);
      if (missing >= 0) {
        notify(`Select ${lines[missing].qty} unit(s) of ${lines[missing].name} from received stock, then save or issue again.`);
        setAllocatingLineIndex(missing);
        return;
      }
    }
    setBusy(true);
    try {
      let templateRecord: InvoiceTemplate | undefined;
      if (templateId) {
        templateRecord = state.templates.find((t) => t.id === templateId);
        if (!templateRecord || templateRecord.status === 'Archived') {
          try {
            const tRes = await fetch(`/api/master/templates/${encodeURIComponent(templateId)}`);
            if (tRes.ok) {
              const tDoc = await tRes.json();
              templateRecord = mapTemplateFromApi(tDoc);
            }
          } catch { }
        }
        if (!templateRecord || templateRecord.status === 'Archived') {
          notify('The selected invoice template is unavailable or archived. Please select an active template.');
          setBusy(false);
          return;
        }
      } else {
        templateRecord = state.templates.find((t) => t.id === state.defaultTemplateId && t.status !== 'Archived')
          || state.templates.find((t) => t.status !== 'Archived');
        if (!templateRecord) {
          notify('No active invoice template is available. Please configure an invoice template.');
          setBusy(false);
          return;
        }
      }

      const compatibility = invoiceTemplateTaxFeedback(isNonGstInvoice(lines), isNonGstTemplate(templateRecord), service ? 'Service' : 'Sale');
      if (service && !isNonGstInvoice(lines) && !serviceGstTemplateCompatible(templateRecord)) {
        notify('Select the GST Sales Invoice layout to show GST amounts and the tax summary for this service bill.'); return;
      }
      if (compatibility.blocked) {
        notify(compatibility.message);
        return;
      }
      let chosenTemplateRev = templateRecord.currentRevision ?? templateRecord.revision;
      if (typeof chosenTemplateRev !== 'number' || chosenTemplateRev < 1) {
        try {
          const tRes = await fetch(`/api/master/templates/${encodeURIComponent(templateRecord.id)}`);
          if (tRes.ok) {
            const tDoc = await tRes.json();
            const reloaded = mapTemplateFromApi(tDoc);
            chosenTemplateRev = reloaded.currentRevision ?? reloaded.revision;
          }
        } catch { }
      }

      if (typeof chosenTemplateRev !== 'number' || chosenTemplateRev < 1) {
        notify(`Template configuration error: revision information is missing for template "${templateRecord.name}". Please reload or edit the template.`);
        setBusy(false);
        return;
      }

      const chosenTemplateId = templateRecord.id;

      const linesPayload = lines.map((l: Line) => {
        const isSvc = l.lineType === 'Service' || (!l.lineType && !l.productId && category === 'Service');
        const isChg = l.lineType === 'Charge' || (!l.lineType && !l.productId && category !== 'Service');
        const isConsumed = l.lineType === 'ConsumedPart';
        const treatment = (l.taxTreatment || 'Taxable') as 'Taxable' | 'Exempt' | 'NonGST';
        const isZeroTax = treatment === 'Exempt' || treatment === 'NonGST';
        const common = {
          clientLineKey: l.clientLineKey || uid('CLK'),
          description: (l.name || 'Item').trim(),
          details: (l.description || '').trim(),
          quantity: Math.max(1, Math.round(l.qty || 1)),
          unitRatePaise: Math.round((l.rate || 0) * 100),
          discountType: (l.discountType || 'Percentage') as 'Percentage' | 'Amount',
          discountValue: Math.round((l.discount || 0) * 100),
          taxBasisPoints: isZeroTax ? 0 : Math.round((l.tax || 0) * 100),
          taxTreatment: treatment,
          priceEntryMode: (l.priceEntryMode || (inclusive ? 'Inclusive' : 'Exclusive')) as 'Inclusive' | 'Exclusive',
          directCostPaise: l.directCostConfirmed ? Math.round((l.directCost || 0) * 100) : undefined,
          directCostConfirmed: l.directCostConfirmed === true,
        };

        if (isChg) {
          return {
            ...common,
            lineType: 'Charge' as const,
            sac: l.sac || l.hsn || '998713',
          };
        }
        if (isSvc) {
          return {
            ...common,
            lineType: 'Service' as const,
            serviceId: l.serviceId || undefined,
            sac: l.sac || l.hsn || '998713',
            serviceJobId: l.serviceJobId || (service ? job?.id : undefined),
            warrantyMonths: Number(l.warranty || 0),
          };
        }
        if (isConsumed) {
          return {
            ...common,
            lineType: 'ConsumedPart' as const,
            serviceJobId: l.serviceJobId || params.get('job') || job?.id || '',
            partId: (l as any).partId || '',
            productId: l.productId,
            lotId: (l as any).lotId || undefined,
            hsn: l.hsn || '847330',
            serials: l.serials || [],
            warrantyMonths: Number(l.warranty || 0),
          };
        }
        return {
          ...common,
          lineType: 'Product' as const,
          productId: l.productId,
          hsn: l.hsn || '84713010',
          stockAllocations: (l.stockAllocations && l.stockAllocations.length > 0)
            ? l.stockAllocations
            : (l.serials?.length
              ? [{
                lotId: l.lotId || '',
                quantity: l.serials.length,
                serials: l.serials,
              }]
              : []),
          warrantyMonths: Number(l.warranty || 0),
        };
      });

      if (quotation) {
        const payload = {
          idempotencyKey: `quote-save-${uid('IDEM')}`,
          customerId,
          invoiceKind: (category === 'Service' ? 'Service' : 'Sale') as 'Sale' | 'Service',
          businessCategory: (category === 'Used goods' ? 'UsedGoods' : category === 'Service' ? 'Service' : 'NewGoods') as any,
          roundingPolicy, roundOffPaise: Math.round(effectiveRoundOff * 100),
          quotationDate: date,
          validUntil: due >= date ? due : date,
          inclusive: !!inclusive,
          taxMode,
          placeOfSupply,
          billTo,
          shipTo: shipSeparate ? shipTo : undefined,
          templateId: chosenTemplateId,
          templateRevision: chosenTemplateRev,
          orderReference: orderRef.trim(),
          notes: notes.trim(),
          serviceJobId: params.get('job') || (job as any)?._id || (job as any)?.id || undefined,
          enquiryId: params.get('enquiry') || (enquiry as any)?._id || (enquiry as any)?.id || undefined,
          lines: linesPayload,
        };

        const res = await saveQuotationApi(payload, editId, loadedVersion);
        if (res.success) {
          markChangesSaved('[data-unsaved-scope="document-composer"]');
          notify('Quotation saved successfully.');
          const quoteId = res.quotation?._id || res.quotation?.id || id;
          router.push('/quotations/' + quoteId);
        } else {
          notify(res.error || 'Failed to save quotation.');
        }
        return;
      }

      // Sales Invoice Draft
      const invoicePayload = {
        invoiceDiscountBps, invoiceDiscountPaise, discountLabel, roundingPolicy, roundOffPaise: Math.round(effectiveRoundOff * 100),
        idempotencyKey: `inv-save-${uid('IDEM')}`,
        customerId,
        invoiceKind: (category === 'Service' ? 'Service' : 'Sale') as 'Sale' | 'Service',
        businessCategory: (category === 'Used goods' ? 'UsedGoods' : category === 'Service' ? 'Service' : 'NewGoods') as any,
        invoiceDate: date,
        dueDate: due >= date ? due : date,
        inclusive: !!inclusive,
        taxMode,
        placeOfSupply,
        billTo,
        shipTo: shipSeparate ? shipTo : undefined,
        templateId: chosenTemplateId,
        templateRevision: chosenTemplateRev,
        orderReference: orderRef.trim(),
        deliveryNote: deliveryNote.trim(),
        dispatchThrough: dispatch.trim(),
        notes: notes.trim(),
        sourceQuotationId: params.get('from') || undefined,
        serviceJobId: params.get('job') || (job as any)?._id || (job as any)?.id || undefined,
        enquiryId: params.get('enquiry') || (enquiry as any)?._id || (enquiry as any)?.id || undefined,
        lines: linesPayload,
      };

      const targetDraftId = activeDraftId || editId;
      const res = await saveInvoiceDraftApi(invoicePayload, targetDraftId, loadedVersion);
      if (!res.success) {
        notify(res.error || 'Failed to save invoice draft.');
        return;
      }

      const draftObj = res.draft || {};
      const draftId = draftObj._id || draftObj.id || targetDraftId || id;
      const draftVer = draftObj.version || (loadedVersion ? loadedVersion + 1 : 1);
      const draftTotalPaise = draftObj.totalPaise ?? Math.round(sum.total * 100);

      markChangesSaved('[data-unsaved-scope="document-composer"]');
      setActiveDraftId(draftId);
      setLoadedVersion(draftVer);
      setRoundingPolicy(draftObj.roundingPolicy);
      setRoundOff((draftObj.roundOffPaise || 0) / 100);

      if (action === 'save_draft') {
        notify('Invoice draft saved.');
        router.push('/sales/' + draftId);
      } else if (action === 'issue') {
        setIssueTargetDraft({
          id: draftId,
          version: draftVer,
          totalPaise: draftTotalPaise,
          customerId,
        });
        setIssueModalOpen(true);
      }
    } finally {
      setBusy(false);
    }
  }

  function saveSales(receive = false) {
    if (invoiceDiscountError) { notify(invoiceDiscountError); return; }
    if (templateTaxFeedback?.blocked) {notify(templateTaxFeedback.message); return;}
    if (!validateBasic()) return;
    if (payRows.some((p) => !Number.isFinite(+p.amount) || +p.amount <= 0)) {
      notify('Enter a positive payment amount or remove the unused payment row.');
      return;
    }
    const ok = run((s) => {
      let next: State = s;
      next = issueBill(
        quotation && params.get('edit') ? { ...s, bills: s.bills.filter((b) => b.id !== id) } : s,
        bill
      );
      if (!quotation) {
        for (const p of payRows) {
          next = addPayment(next, {
            id: uid('PAY'),
            date,
            direction: 'In',
            account: p.account,
            amount: Number(p.amount),
            purpose: 'Customer payment',
            reference: id,
            party: customerId,
            note: p.method + ' · at creation',
          });
        }
      }
      return next;
    }, quotation ? 'Quotation saved.' : 'Invoice, stock, payment, outstanding and warranty updated.');
    if (ok) router.push(`${quotation ? '/quotations' : '/sales'}/${id}`);
  }

  return (
    <div className={purchase ? 'purchase-workspace' : undefined} data-unsaved-scope="document-composer">
      <input type="hidden" data-unsaved-value name="document-stock-allocations" value={JSON.stringify(lines.map(line => ({productId: line.productId, serials: line.serials, lotId: line.lotId, stockAllocations: line.stockAllocations, directCost: line.directCost, directCostConfirmed: line.directCostConfirmed})))} readOnly />
      <input type="hidden" data-unsaved-value name="document-attachment" value={attachmentFileId} readOnly />
      <Link className="back-link" href={purchase ? '/purchases' : quotation ? '/quotations' : '/sales'}>
        <ArrowLeft size={14} />
        Back to {purchase ? 'purchases' : quotation ? 'quotations' : 'invoices'}
      </Link>

      {!purchase && !quotation && convertedFromQuotationId && (
        <div className="notice" role="status">
          <strong>Invoice draft created from quotation.</strong> The quoted prices were copied unchanged. Review prices, quantities, tax and stock before issuing; changes here do not alter the quotation.
        </div>
      )}

      <PageHead
        title={
          isReceiptMode
            ? 'Receive stock — payment optional'
            : purchase
              ? 'New purchase'
              : quotation
                ? pcBuildMode ? 'New pre-built PC quotation' : 'New quotation'
                : service
                  ? 'New service invoice'
                  : 'New sales invoice'
        }
        description={
          purchase
            ? (isReceiptMode ? 'Receive delivered goods into inventory. No money leaves Cash or Bank. Pay the supplier later from this purchase or the supplier profile.' : 'Record a supplier bill and receive goods without payment, or choose Record + Receive + Pay to pay now.')
            : quotation
              ? pcBuildMode
                ? 'Build a clear PC configuration estimate. Add catalogue products for stock-linked parts and placeholders for options still being decided.'
                : 'Prepare an estimate. Stock and money stay unchanged until a sale is confirmed.'
              : replacementNumber ? `This draft will reuse ${replacementNumber} when issued.` : 'Add items, check the totals and issue the customer’s invoice.'
        }
        actions={
          <>
            <Btn secondary onClick={() => setReview(true)}>
              <FileText size={16} />
              Preview
            </Btn>
            {purchase ? (
              isReceiptMode ? (
                <Btn disabled={busy || !receiptLoaded} onClick={() => handlePurchaseAction('receive')}>
                  <Check size={16} />
                  Receive stock
                </Btn>
              ) : (
                <div className="composer-actions" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <Btn secondary disabled={busy} onClick={() => handlePurchaseAction('draft')}>
                    Save draft
                  </Btn>
                  <Btn secondary disabled={busy} onClick={() => handlePurchaseAction('receive')}>
                    {sum.total > 0 ? 'Receive items · pay later' : 'Receive items'}
                  </Btn>
                  <Btn disabled={busy || sum.total <= 0} onClick={() => handlePurchaseAction('receive_pay')}>
                    <Check size={16} />
                    Receive items & pay now
                  </Btn>
                  <details className="optional-fields">
                    <summary>More purchase options</summary>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.5rem' }}>
                      <Btn secondary disabled={busy} onClick={() => handlePurchaseAction('confirm')}>
                        Create order only
                      </Btn>
                      <Btn secondary disabled={busy} onClick={() => handlePurchaseAction('post')}>
                        Record supplier bill only
                      </Btn>
                    </div>
                  </details>
                </div>
              )
            ) : (
              <div className="composer-actions" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {quotation ? (
                  <Btn disabled={busy} onClick={() => handleSalesAction('save_draft')}>
                    <Check size={16} /> Save quotation
                  </Btn>
                ) : (
                  <>
                    <Btn secondary disabled={busy} onClick={() => handleSalesAction('save_draft')}>
                      Save draft
                    </Btn>
                    <Btn disabled={busy} onClick={() => handleSalesAction('issue')}>
                      <Check size={16} /> Issue invoice
                    </Btn>
                  </>
                )}
              </div>
            )}
          </>
        }
      />

      <div className="stack">
        <Card
          title={purchase ? 'Supplier and purchase details' : 'Customer and document details'}
          actions={
            <Btn secondary onClick={() => setNewPerson(true)}>
              <Plus size={14} />
              {purchase ? 'Add supplier' : 'Add customer'}
            </Btn>
          }
        >
          <div className="form-body form-grid">
            <Field label={purchase ? 'Supplier *' : 'Customer *'}>
              {purchase && isLive && <input type="search" value={supplierSearch} onChange={(e) => setSupplierSearch(e.target.value)} placeholder="Search live suppliers…" />}
              {!purchase && <><input type="search" aria-label="Search customers by name or phone" value={customerSearch} onChange={(e) => setCustomerSearch(e.target.value)} placeholder="Search name or phone number…" />{isLive && customerSearchLoading && <small role="status">Searching customers…</small>}{customerSearchError && <small role="alert" className="error">{customerSearchError}</small>}</>}
              <select
                value={customerId}
                onChange={(e) => {
                  setCustomerId(e.target.value);
                  hydratedCustomerRef.current = '';
                  const c = purchase
                    ? supplierChoices.find((c) => c.id === e.target.value) || state.suppliers.find((c) => c.id === e.target.value)
                    : customerChoices.find((c) => c.id === e.target.value) || state.customers.find((c) => c.id === e.target.value);
                  const days = purchase
                    ? Number((c as any)?.terms ?? (c as any)?.paymentTermsDays ?? (c as any)?.details?.paymentTerms ?? 30)
                    : Number((c as any)?.details?.paymentTerms || 0);
                  setDue(nextDate(date, Number.isFinite(days) ? Math.max(0, days) : (purchase ? 30 : 0)));
                  if (!purchase && c) {
                    const nextBillTo = {
                      name: c.name || '',
                      address: c.address || '',
                      phone: c.phone || '',
                      state: (c as any)?.details?.state || (c as any)?.state || '',
                      stateCode: (c as any)?.details?.stateCode || (c as any)?.stateCode || (c.gst?.slice(0,2).match(/^\d{2}$/)?.[0] || ''),
                      postalCode: (c as any)?.details?.postalCode || (c as any)?.postalCode || '',
                    };
                    setBillTo(nextBillTo);
                    hydratedCustomerRef.current = c.id;
                    if (!shipSeparate) setSupplyFromDestination(nextBillTo.state, nextBillTo.stateCode);
                  }
                }}
              >
                <option value="">Select {purchase ? 'supplier' : 'customer'}</option>
                {(purchase ? supplierChoices : (isLive ? customerChoices : state.customers.filter(customer => customer.id === customerId || customerMatchesSearch(customer, customerSearch)))).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.phone}
                  </option>
                ))}
              </select>
            </Field>

            {!purchase && (
              <Field label="Invoice layout / template">
                <select
                  value={templateId}
                  onChange={(e) => {
                    templateChosenByUser.current = true;
                    setTemplateId(e.target.value);
                  }}
                >
                  <option value="">Select a saved template</option>
                  {state.templates.filter(t => (!isLive || t.status === 'Active') && (!isNonGstTemplate(t) || nonGstSelection || t.id === templateId)).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
                {!!templateTaxFeedback?.message && <small role={templateTaxFeedback.blocked ? 'alert' : undefined} className={templateTaxFeedback.blocked ? 'error' : undefined}>
                  {templateTaxFeedback.message}
                </small>}
                {isLive && state.templates.filter(t => t.status === 'Active').length === 0 ? (
                  <div style={{ marginTop: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <span style={{ color: '#d97706', fontSize: '0.85rem' }}>No saved templates found.</span>
                    <Link className="text-link" href="/templates" target="_blank" rel="noopener noreferrer">
                      Create template (opens new tab)
                    </Link>
                    <button
                      type="button"
                      className="link-button"
                      style={{ fontSize: '0.85rem', color: 'var(--primary)' }}
                      onClick={async () => {
                        await refreshMasterData();
                        notify('Templates refreshed.');
                      }}
                    >
                      Refresh templates
                    </button>
                  </div>
                ) : (
                  <div style={{ marginTop: '0.25rem', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    <Link className="text-link" href="/templates" target="_blank" rel="noopener noreferrer">
                      Edit layouts and logo (new tab)
                    </Link>
                    <button
                      type="button"
                      className="link-button"
                      style={{ fontSize: '0.85rem', color: 'var(--muted, #666)' }}
                      onClick={async () => {
                        await refreshMasterData();
                        notify('Templates refreshed.');
                      }}
                    >
                      Refresh
                    </button>
                  </div>
                )}
              </Field>
            )}

            {hasBillTaxSelector ? <InvoiceNumberPreview series={expectedSeries.type} date={date} fixedNumber={replacementNumber || undefined} /> :
              <Field label="Document number"><input readOnly value={id} /></Field>}

            <Field label="Date">
              <input type="date" max={businessDate()} value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>

            <Field label={quotation ? 'Valid until' : 'Due date'}>
              <input type="date" min={date} value={due} onChange={(e) => setDue(e.target.value)} />
            </Field>

            {purchase ? (
              <Field label="Supplier invoice / reference">
                <input
                  value={ref}
                  onChange={(e) => setRef(e.target.value)}
                  placeholder="e.g. CIT/26/8053 (optional for order/draft)"
                />
              </Field>
            ) : (
              <Field label="Business category">
                <select value={category} disabled={Boolean(params.get('job'))} onChange={(e) => {
                  const next = e.target.value as Bill['category'];
                  const incompatible = lines.some(l => next === 'Service'
                    ? l.lineType === 'Product' || (!l.lineType && Boolean(l.productId))
                    : l.lineType === 'Service' || l.lineType === 'ConsumedPart');
                  if (incompatible) {
                    notify(next === 'Service'
                      ? 'Remove product-sale rows before switching to Service. Bill physical goods separately; consumed parts come from a service job.'
                      : 'Remove service and consumed-part rows before switching to goods. Keep repair work on a separate service invoice.');
                    return;
                  }
                  if (replacementNumber && (next === 'Service') !== service) {
                    notify('This draft reuses a cancelled number. Keep its original sales/service category.');
                    return;
                  }
                  setCategory(next);
                  if (hasBillTaxSelector && !replacementNumber) {
                    rememberItemTaxes(originalLines);
                    const defaults = categoryInvoiceTaxDefaults(next, originalLines, restoreItemTax);
                    setOriginalLines(defaults.lines);
                    setBillTaxType(defaults.taxType);
                    taxTypeChosenByUser.current = false;
                    const preferred = preferredInvoiceTemplate(state.templates, next === 'Service' ? 'Service' : 'Sale', defaults.taxType === 'NonGST', state.defaultTemplateId);
                    templateChosenByUser.current = false;
                    if (preferred) setTemplateId(preferred.id);
                    if (!originalLines.length) setInclusive(next !== 'Service');
                    if (defaults.taxType === 'GST' && originalLines.some(line => line.taxTreatment === 'NonGST' && !restoreItemTax(line))) {
                      notify('Category changed to GST. Some GST rates are unavailable and were set to 0%; review them before issuing.');
                    }
                  }
                  setProduct('');
                  setServiceId('');
                }}>
                  <option>New goods</option>
                  <option>Used goods</option>
                  <option>Service</option>
                </select>
                <span className="muted">
                  {hasBillTaxSelector ? <>Changing category selects GST for New goods or Non-GST for Used goods and Service, with the matching template. You can then change Bill tax type; use Mixed to choose per item.</> :
                    <>This classifies the sale; it does not decide GST. For a legally non-GST sale—including an eligible used item—choose <strong>Non-GST</strong> in that item’s GST column. Service bills repair work separately.</>}
                </span>
              </Field>
            )}

            {hasBillTaxSelector && <Field label="Bill tax type">
              <select value={billTaxType} onChange={event => changeBillTaxType(event.target.value as InvoiceTaxType)}>
                <option value="GST">GST</option>
                <option value="NonGST">Non-GST</option>
                <option value="Mixed">Mixed · choose per item</option>
              </select>
              <small>{billTaxType === 'NonGST'
                ? service ? 'Non-GST service uses the SRV sequence and Service Invoice layout. No GST is added.' : 'Every item and added charge is Non-GST. Uses the NG sequence. Entered rates stay unchanged; review the total.'
                : billTaxType === 'Mixed'
                  ? service ? 'Mixed service bills use INV unless all items are Non-GST. Review each service and part separately.' : 'Choose GST, Exempt or Non-GST for each item. If every item is Non-GST, the NG sequence is used.'
                  : 'Keeps each item’s GST rate or Exempt treatment. Changing an item to Non-GST selects Mixed.'}</small>
              {billTaxType === 'GST' && <small>{service ? 'GST service uses INV and the GST Sales Invoice layout. Select inclusive or exclusive pricing below and check the GST rate.' : 'After switching back from Non-GST, check each restored GST rate and the total.'}</small>}
              {service && <small>At 18% GST, entering ₹500 with inclusive pricing totals ₹500; exclusive pricing totals ₹590. Check whether GST applies before choosing Non-GST.</small>}
            </Field>}

            <Field label="GST supply type">
              <select value={taxMode} onChange={(e) => {
                setTaxMode(e.target.value as typeof taxMode);
                const destination = shipSeparate ? shipTo.state : billTo.state;
                if (destination) setPlaceOfSupply(destination);
              }}>
                <option value="Intra-state">Within state · CGST + SGST</option>
                <option value="Inter-state">Interstate · IGST</option>
              </select>
            </Field>

            <Field label="Place of supply">
              <input
                value={placeOfSupply}
                onChange={(e) => setSupplyFromDestination(e.target.value)}
                placeholder="State / union territory"
              />
              <span className="muted">GST type is selected automatically when the shop and destination states are recognized.</span>
            </Field>

            <Field label="Default rate entry for new items">
              <select
                value={inclusive ? 'inclusive' : 'exclusive'}
                onChange={(e) => changePriceEntryMode(e.target.value === 'inclusive')}
              >
                <option value="inclusive">GST inclusive · entered rate includes tax</option>
                <option value="exclusive">GST exclusive · add tax to entered rate</option>
              </select>
              <span className="muted">Both rate columns remain editable on every item. Editing either one recalculates the other.</span>
            </Field>

            {person && (
              <div className="full customer-preview">
                <strong>{person.name}</strong>
                <span>
                  {person.phone} · {person.email || 'No email'}
                </span>
                <p>{person.address}</p>
                <small>GSTIN: {person.gst || 'Not provided'}</small>
                {!purchase && (person as any).details?.creditLimit && (
                  <p>
                    Credit limit: {money(Number((person as any).details?.creditLimit))} · Review existing and new dues
                    before allowing credit.
                  </p>
                )}
                {!purchase && (
                  <p>
                    Existing outstanding:{' '}
                    {money(
                      state.bills
                        .filter((b) => b.customerId === customerId && b.kind !== 'Quotation')
                        .reduce((n, b) => n + balance(state, b), 0)
                    )}
                  </p>
                )}
              </div>
            )}
          </div>

          {!purchase && (
            <div className="form-body">
              <div className="form-grid">
                <div className="full">
                  <strong>Buyer (Bill to)</strong>
                  <p className="muted">These details are saved on this document only. Updating them does not change the customer profile.</p>
                </div>
                {Object.entries({
                  name: 'Bill-to name',
                  address: 'Billing address',
                  phone: 'Billing phone',
                  state: 'State / territory',
                  stateCode: 'State code',
                  postalCode: 'PIN code',
                }).map(([k, label]) => (
                  <Field key={k} label={`${label}${k === 'name' ? ' *' : ''}`}>
                    <input
                      value={(billTo as any)[k] || ''}
                      onChange={(e) => {
                        const next = { ...billTo, [k]: e.target.value };
                        setBillTo(next);
                        if (k === 'state' && !shipSeparate) setSupplyFromDestination(e.target.value, next.stateCode);
                        if (k === 'stateCode' && !shipSeparate) setSupplyFromDestination(next.state, e.target.value);
                      }}
                    />
                  </Field>
                ))}
                <p className="muted full">Only the bill-to name is required. Saved customer details are filled automatically; leave unavailable address fields empty rather than entering a placeholder.</p>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={shipSeparate}
                  onChange={(e) => {
                    setShipSeparate(e.target.checked);
                    if (e.target.checked && !shipTo.name) {
                      setShipTo({
                        name: person?.name || '',
                        address: (person as any)?.details?.shippingAddress || person?.address || '',
                        phone: person?.phone || '',
                        state: (person as any)?.details?.state || billTo.state || state.settings.state || '',
                        postalCode: (person as any)?.details?.postalCode || '',
                      });
                      setSupplyFromDestination((person as any)?.details?.shippingState || (person as any)?.details?.state || billTo.state || state.settings.state || '');
                    }
                  }}
                />
                Ship to a different address
              </label>
              {shipSeparate ? (
                <div className="form-grid">
                  {Object.entries({
                    name: 'Ship-to name',
                    address: 'Delivery address',
                    phone: 'Delivery phone',
                    state: 'State / territory',
                    postalCode: 'PIN code',
                  }).map(([k, label]) => (
                    <Field key={k} label={label}>
                      <input
                        value={(shipTo as any)[k]}
                        onChange={(e) => {
                          const next = {...shipTo, [k]: e.target.value};
                          setShipTo(next);
                          if (k === 'state') setSupplyFromDestination(e.target.value);
                        }}
                      />
                    </Field>
                  ))}
                </div>
              ) : (
                <p>Ship to uses the selected customer’s billing details.</p>
              )}
            </div>
          )}
        </Card>

        <Card
          title={purchase ? 'Purchase items' : service ? 'Service and parts' : pcBuildMode ? 'PC build configuration' : 'Invoice items'}
          sub={
            'Enter either the GST-inclusive or GST-exclusive rate; the other updates automatically. Discounts apply before GST.'
          }
          actions={<span className="muted">{lines.length} lines</span>}
        >
          {pcBuildMode && (
            <div className="pc-build-picker">
              <div className="pc-build-heading">
                <div>
                  <strong>Quick-add PC components</strong>
                  <p className="muted">Choose catalogue products below when the exact stocked item is known. These quick rows are non-stock quotation placeholders and never create or reduce inventory.</p>
                </div>
              </div>
              <div className="pc-component-grid">
                {PC_COMPONENT_CATEGORIES.map(component => (
                  <button type="button" className="btn secondary" key={component} onClick={() => addPcComponent(component)}>
                    <span>{component}</span><Plus size={14} />
                  </button>
                ))}
              </div>
              <details className="pc-custom-item">
                <summary>Add custom PC item</summary>
                <div className="form-grid" style={{ marginTop: '0.75rem' }}>
                  <Field label="Label *"><input value={pcCustom.label} onChange={e => setPcCustom(value => ({ ...value, label: e.target.value }))} placeholder="e.g. Assembly charge" /></Field>
                  <Field label="Category"><input value={pcCustom.category} onChange={e => setPcCustom(value => ({ ...value, category: e.target.value }))} placeholder="e.g. Accessories" /></Field>
                  <Field label="Description"><input value={pcCustom.description} onChange={e => setPcCustom(value => ({ ...value, description: e.target.value }))} placeholder="Specification or model" /></Field>
                  <Field label="Price"><input type="number" min="0" step="0.01" value={pcCustom.price} onChange={e => setPcCustom(value => ({ ...value, price: e.target.value }))} /></Field>
                  <Field label="Qty"><input type="number" min="1" step="1" value={pcCustom.qty} onChange={e => setPcCustom(value => ({ ...value, qty: e.target.value }))} /></Field>
                  <div className="field"><span>&nbsp;</span><Btn secondary onClick={addPcCustomItem}><Plus size={14} /> Add custom item</Btn></div>
                </div>
              </details>
            </div>
          )}
          {!service && (
            <div className="toolbar">
              <SearchBox value={search} onChange={setSearch} placeholder="Find a product…" />
              <select
                aria-label="Select product to add"
                value={product}
                onChange={(e) => setProduct(e.target.value)}
                style={{ flex: 1 }}
              >
                <option value="">Choose a product</option>
                {(isLive ? productChoices : state.products)
                  .filter((p) => (p.name + p.model).toLowerCase().includes(search.toLowerCase()))
                  .map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name} · {money(purchase ? p.cost : p.price)} · {p.stock} on hand
                    </option>
                  ))}
              </select>
              <Btn secondary onClick={addProduct}>
                <Plus size={15} />
                Add item
              </Btn>
              <Btn secondary onClick={() => setNewProduct(true)}>
                {purchase ? 'Create product' : 'Create inventory product'}
              </Btn>
            </div>
          )}
          {purchase && (
            <p className="muted body-pad" style={{ paddingTop: 0, paddingBottom: '0.5rem' }}>
              The product’s saved cost is only a starting value. Edit the rate on this purchase when the supplier price changes; the received lot keeps that exact historical cost while the product remains the same item.
            </p>
          )}

          {service && (
            <div className="toolbar">
              <select
                aria-label="Service catalogue"
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
              >
                <option value="">Choose a standard service</option>
                {state.serviceCatalog
                  .filter((x) => x.active)
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} · {money(x.rate)}
                    </option>
                  ))}
              </select>
              <Btn
                secondary
                onClick={() => {
                  const x = state.serviceCatalog.find((x) => x.id === serviceId);
                  if (x) {
                    setLines((ls) => [
                      ...ls,
                      {
                        ...blankLine(),
                        lineType: 'Service',
                        serviceId: x.id,
                        name: x.name,
                        description: x.description || '',
                        rate: inclusive ? x.rate : x.rate / (1 + x.tax / 100),
                        tax: x.tax,
                        hsn: x.sac,
                        warranty: x.warranty,
                        clientLineKey: uid('CLK'),
                      } as any,
                    ]);
                  }
                  setServiceId('');
                }}
              >
                Add service
              </Btn>
              <Link className="text-link" href="/service-catalog">
                Manage services
              </Link>
            </div>
          )}

          <div className="table-wrap">
            <table className="line-table">
              <thead>
                <tr>
                  <th>Item / HSN</th>
                  <th>Qty</th>
                  <th>Rate incl. GST</th>
                  <th>Rate excl. GST</th>
                  <th>Discount</th>
                  <th>GST</th>
                  <th>Total</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={(l as any).clientLineKey || i}>
                    <td>
                      <input
                        aria-label={`Item ${i + 1} description`}
                        className="table-input wide-input"
                        value={l.name}
                        onChange={(e) => update(i, 'name', e.target.value)}
                      />
                      <textarea
                        aria-label={`Item ${i + 1} additional details`}
                        className="line-description-input"
                        maxLength={1000}
                        rows={2}
                        placeholder="Optional product / service details printed below the item name"
                        value={l.description || ''}
                        onChange={(e) => update(i, 'description', e.target.value)}
                      />
                      <div className="line-meta">
                        <input
                          aria-label={`Item ${i + 1} HSN`}
                          placeholder="HSN / SAC"
                          value={l.hsn}
                          onChange={(e) => update(i, 'hsn', e.target.value)}
                        />
                        {l.productId && !service && l.lineType !== 'Charge' && (!purchase || l.isSerialTracked) && (
                          <button
                            type="button"
                            onClick={() => {
                              if (!purchase && !quotation && isLive) {
                                setAllocatingLineIndex(i);
                              } else {
                                setSerialIndex(i);
                                setSerialText(l.serials.join('\n'));
                              }
                            }}
                          >
                            {purchase
                              ? 'Enter receipt serials'
                              : quotation
                                ? 'Serials at sale'
                                : (l as any).stockAllocations?.length
                                  ? `${(l as any).stockAllocations.reduce((s: number, a: any) => s + (a.quantity || 0), 0)} allocated`
                                  : l.isSerialTracked
                                    ? 'Select stock & serial'
                                    : 'Select stock lot'}
                          </button>
                        )}
                        {l.productId && purchase && !isReceiptMode && l.lineType !== 'Charge' && (
                          <Badge>{l.isSerialTracked ? 'Enter serials before receiving stock' : 'Quantity tracked'}</Badge>
                        )}
                        {l.productId && purchase && isReceiptMode && !l.isSerialTracked && l.lineType !== 'Charge' && (
                          <Badge>Quantity tracked · no serial required</Badge>
                        )}
                        {l.lineType === 'Charge' && <Badge>Non-stock charge</Badge>}
                      </div>
                      {purchase && !isReceiptMode && <PricingHelper line={l} inclusive={inclusive} purchase />}
                      {!purchase && !isPosted && l.productId && (() => {
                        const selectedProduct = productChoices.find(p => p.id === l.productId)
                          || state.products.find(p => p.id === l.productId);
                        if (!selectedProduct) return null;
                        const referenceCostBeforeGst = selectedProduct.tax > 0
                          ? selectedProduct.cost / (1 + selectedProduct.tax / 100)
                          : selectedProduct.cost;
                        return <PricingHelper
                          line={l}
                          inclusive={inclusive}
                          fixedCost={Math.round(referenceCostBeforeGst * 100) / 100}
                          alwaysVisible
                          showLockedHint
                          referenceNote="Estimate uses the product reference cost. Final issued profit uses the exact selected stock-lot cost."
                          onApply={(exclusiveRate, inclusiveRate) => {
                            const mode = lineUsesInclusiveRate(l, inclusive) ? 'Inclusive' : 'Exclusive';
                            changeEnteredRate(i, mode, mode === 'Inclusive' ? inclusiveRate : exclusiveRate);
                          }}
                        />;
                      })()}
                      {!purchase && !isPosted && !l.productId && (l.lineType === 'Service' || l.lineType === 'Charge') && (
                        <PricingHelper line={l} inclusive={inclusive}
                          initialCost={l.directCost}
                          alwaysVisible
                          showLockedHint
                          showEstimateSummary={false}
                          onCostConfirm={costPaise => setLines(current => current.map((row, idx) => idx === i
                            ? {...row, directCost: costPaise / 100, directCostConfirmed: true}
                            : row))}
                          onApply={(exclusiveRate, inclusiveRate) => {
                            const mode = lineUsesInclusiveRate(l, inclusive) ? 'Inclusive' : 'Exclusive';
                            changeEnteredRate(i, mode, mode === 'Inclusive' ? inclusiveRate : exclusiveRate);
                          }} />
                      )}
                    </td>
                    <td>
                      <input
                        aria-label={`Item ${i + 1} quantity`}
                        className="table-input"
                        type="number"
                        min={isReceiptMode ? 0 : 1}
                        max={isReceiptMode ? Math.max(0, (l as any).quantityOrdered - (l as any).quantityReceived - (l as any).quantityCancelled) : undefined}
                        disabled={isPosted && !isReceiptMode}
                        value={l.qty}
                        onChange={(e) => update(i, 'qty', +e.target.value)}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`Item ${i + 1} rate including GST`}
                        className="table-input"
                        type="number"
                        min="0"
                        step="0.01"
                        disabled={isPosted}
                        value={inclusiveRate(l, inclusive)}
                        onChange={(e) => changeEnteredRate(i, 'Inclusive', +e.target.value)}
                      />
                      {lineUsesInclusiveRate(l, inclusive) && <small className="muted">Last entered</small>}
                    </td>
                    <td>
                      <input
                        aria-label={`Item ${i + 1} rate excluding GST`}
                        className="table-input"
                        type="number"
                        min="0"
                        step="0.01"
                        disabled={isPosted}
                        value={exclusiveRate(l, inclusive)}
                        onChange={(e) => changeEnteredRate(i, 'Exclusive', +e.target.value)}
                      />
                      {!lineUsesInclusiveRate(l, inclusive) && <small className="muted">Last entered</small>}
                    </td>
                    <td>
                      <input
                        aria-label={`Item ${i + 1} discount`}
                        className="table-input"
                        type="number"
                        min="0"
                        max={l.discountType === 'Amount' ? l.qty * l.rate : 100}
                        disabled={isPosted}
                        value={l.discount}
                        onChange={(e) => update(i, 'discount', +e.target.value)}
                      />
                      <select
                        aria-label={`Item ${i + 1} discount type`}
                        value={l.discountType || 'Percentage'}
                        disabled={isPosted}
                        onChange={(e) => {
                          update(i, 'discountType', e.target.value);
                          update(i, 'discount', 0);
                        }}
                      >
                        <option value="Percentage">%</option>
                        <option value="Amount">₹ per line</option>
                      </select>
                    </td>
                    <td>
                      <select
                        aria-label={`Item ${i + 1} GST rate or treatment`}
                        className="table-input"
                        disabled={isPosted}
                        value={l.taxTreatment === 'Exempt' || l.taxTreatment === 'NonGST' ? l.taxTreatment : String(l.tax)}
                        onChange={(e) => changeTaxTreatment(i, e.target.value)}
                      >
                        {[0, 5, 12, 18, 28].map((v) => (
                          <option key={v} value={String(v)}>
                            {v}%
                          </option>
                        ))}
                        <option value="Exempt">Exempt</option>
                        <option value="NonGST">Non-GST</option>
                      </select>
                    </td>
                    <td className="amount">
                      {money(lineTotal(l, inclusive).total)}
                      <small>Base {money(lineTotal(l, inclusive).base)}</small>
                      <small>GST {money(lineTotal(l, inclusive).tax)}</small>
                    </td>
                    <td>
                      <div className="action-cell">
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={i === 0}
                          aria-label={`Move item ${i + 1} up`}
                          onClick={() => reorder(i, -1)}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={i === lines.length - 1}
                          aria-label={`Move item ${i + 1} down`}
                          onClick={() => reorder(i, 1)}
                        >
                          <ArrowDown size={14} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`Remove item ${i + 1}`}
                          onClick={() => setLines((ls) => ls.filter((_, n) => i !== n))}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {!lines.length && (
            <Empty
              title="Add your first item"
              text={service ? 'Add the service work and charges below.' : 'Choose a product above to start this document.'}
            />
          )}

          <div className="toolbar">
            <Btn
              secondary
              onClick={() =>
                setLines((ls) => [
                  ...ls,
                  {
                    ...blankLine(),
                    lineType: 'Charge',
                    name: 'Shipping charge',
                    qty: 1,
                    rate: 0,
                    tax: 18,
                    warranty: 0,
                    clientLineKey: uid('CLK'),
                  } as any,
                ])
              }
            >
              Add shipping charge
            </Btn>
            <Btn
              secondary
              onClick={() =>
                setLines((ls) => [
                  ...ls,
                  {
                    ...blankLine(),
                    lineType: 'Charge',
                    name: 'Additional charge',
                    qty: 1,
                    rate: 0,
                    tax: 18,
                    warranty: 0,
                    clientLineKey: uid('CLK'),
                  } as any,
                ])
              }
            >
              Add other charge
            </Btn>
            {!purchase && (
              <Btn secondary onClick={() => setLines((ls) => [...ls, { ...blankLine(), lineType: category === 'Service' ? 'Service' : 'Charge' }])}>
                <Plus size={14} />
                Add {category === 'Service' ? 'service' : 'custom charge'} line
              </Btn>
            )}
            <span className="muted">A custom charge is financial only and never adds or removes inventory. Create an inventory product first when selling a physical item.</span>
          </div>
          {!purchase && <div className="notice spaced"><strong>Pricing and margin:</strong> Add your margin to the GST-exclusive stock cost, then use that exclusive selling rate. GST applies to the complete taxable selling value, including the margin. If you instead enter a final customer price in “Rate incl. GST”, the app separates its taxable value and GST automatically.</div>}
        </Card>

        {!quotation && !purchase && (
          <><Card title="Invoice adjustments"><div className="form-body form-grid">
            <Field label="Invoice discount type">
              <select value={invoiceDiscountMode} onChange={e => {
                setInvoiceDiscountMode(e.target.value === 'Amount' ? 'Amount' : 'Percentage');
                setInvoiceDiscount(0);
              }}>
                <option value="Percentage">Percentage (%)</option>
                <option value="Amount">Amount (₹)</option>
              </select>
            </Field>
            <Field label={invoiceDiscountMode === 'Amount' ? 'Invoice discount before GST (₹)' : 'Invoice discount (%)'}>
              <input type="number" min="0" max={invoiceDiscountMode === 'Percentage' ? 100 : undefined} step="0.01" value={invoiceDiscount || ''} placeholder="0" onChange={e => {
                const value = Math.max(0, Number(e.target.value));
                setInvoiceDiscount(invoiceDiscountMode === 'Percentage' ? Math.min(100, value) : value);
              }}/>
              {invoiceDiscountError && <small role="alert">{invoiceDiscountError}</small>}
            </Field>
            <Field label="Discount name"><input maxLength={80} placeholder="e.g. Diwali discount" value={discountLabel} onChange={e => setDiscountLabel(e.target.value)}/></Field>
            <Field label={roundingPolicy === 'NearestRupee' ? 'Automatic round off (₹)' : 'Round-off adjustment (₹)'}><input type="number" min="-0.99" max="0.99" step="0.01" value={roundingPolicy === 'NearestRupee' ? effectiveRoundOff : roundOff || ''} readOnly={roundingPolicy === 'NearestRupee'} placeholder="0.00" onChange={e => setRoundOff(Number(e.target.value))}/></Field>
          </div></Card></> )}
        {!quotation && !purchase && (
          <Card
            title="Payment received"
            sub="Leave empty for credit. Add one or more payments for a full, partial or split payment."
          >
            <div className="form-body stack">
              {payRows.map((p, i) => (
                <div className="payment-entry-row" key={i}>
                  <Field label="Method">
                    <select
                      value={p.method}
                      onChange={(e) =>
                        setPayRows((rows) =>
                          rows.map((r, n) =>
                            n === i
                              ? {
                                ...r,
                                method: e.target.value,
                                account: e.target.value === 'Cash' ? 'Cash' : 'Bank account',
                              }
                              : r
                          )
                        )
                      }
                    >
                      <option>Cash</option>
                      <option>GPay / UPI</option>
                      <option>Bank transfer</option>
                      <option>Card</option>
                    </select>
                  </Field>
                  <Field label="Account">
                    <select
                      value={p.account}
                      onChange={(e) =>
                        setPayRows((rows) => rows.map((r, n) => (n === i ? { ...r, account: e.target.value } : r)))
                      }
                    >
                      {(p.method === 'Cash' ? ['Cash'] : ['Bank account']).map((a) => (
                        <option key={a}>{a}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Amount">
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={p.amount}
                      onChange={(e) =>
                        setPayRows((rows) => rows.map((r, n) => (n === i ? { ...r, amount: e.target.value } : r)))
                      }
                    />
                  </Field>
                  <Btn secondary onClick={() => setPayRows((rows) => rows.filter((_, n) => n !== i))}>
                    Remove
                  </Btn>
                </div>
              ))}
              <div className="actions">
                <Btn secondary onClick={() => setPayRows((rows) => [...rows, { account: 'Cash', method: 'Cash', amount: '' }])}>
                  Add payment
                </Btn>
                <Btn
                  secondary
                  onClick={() =>
                    setPayRows([
                      {
                        account: 'Cash',
                        method: 'Cash',
                        amount: String(Math.max(0, roundedTotal(bill) - (existing ? paid(state, id) : 0))),
                      },
                    ])
                  }
                >
                  Pay remaining in cash
                </Btn>
              </div>
              <div className="summary-row">
                <span>Remaining outstanding</span>
                <strong
                  className={
                    sum.total -
                      payRows.reduce((n, p) => n + (+p.amount || 0), 0) -
                      (existing ? paid(state, id) : 0) <
                      0
                      ? 'error'
                      : ''
                  }
                >
                  {money(
                    sum.total -
                    payRows.reduce((n, p) => n + (+p.amount || 0), 0) -
                    (existing ? paid(state, id) : 0)
                  )}
                </strong>
              </div>
            </div>
          </Card>
        )}

        <div className="detail-grid">
          <Card title="Notes and terms">
            <div className="body-pad">
              {purchase && isLive && (
                <Field label="Supplier bill / purchase attachment">
                  {!isReceiptMode && <input
                    type="file"
                    accept="application/pdf,image/png,image/jpeg"
                    disabled={uploadingAttachment}
                    onChange={(e) => void uploadPurchaseAttachment(e.target.files?.[0])}
                  />}
                  <small>
                    {uploadingAttachment
                      ? 'Uploading…'
                      : attachmentFileId
                        ? `${attachmentName || 'Attachment'} is linked to this purchase.`
                        : isReceiptMode
                          ? 'No bill file is linked. Finish receiving, then attach it from the purchase overview.'
                          : 'PDF, JPG or PNG up to 5 MB. Files are private to this company.'}
                  </small>
                  {isReceiptMode && attachmentFileId && (
                    <a className="btn secondary" href={`/api/files/${attachmentFileId}`} target="_blank" rel="noopener noreferrer">Download attached bill</a>
                  )}
                  {!isReceiptMode && attachmentFileId && (
                    <Btn secondary onClick={() => { setAttachmentFileId(''); setAttachmentName(''); }}>
                      Remove attachment
                    </Btn>
                  )}
                </Field>
              )}
              <details className="optional-fields">
                <summary>Order and delivery references</summary>
                <Field label="Buyer order number">
                  <input value={orderRef} onChange={(e) => setOrderRef(e.target.value)} />
                </Field>
                <Field label="Delivery note">
                  <input value={deliveryNote} onChange={(e) => setDeliveryNote(e.target.value)} />
                </Field>
                <Field label="Dispatched through">
                  <input value={dispatch} onChange={(e) => setDispatch(e.target.value)} />
                </Field>
              </details>
              <Field label="Printed notes">
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Warranty terms, payment terms, delivery instructions…"
                />
              </Field>
            </div>
          </Card>

          <div className="summary-box">
            <div className="summary-row">
              <span>Taxable value</span>
              <b>{money(sum.base)}</b>
            </div>
            {taxMode === 'Inter-state' ? (
              <div className="summary-row">
                <span>IGST</span>
                <b>{money(sum.igst)}</b>
              </div>
            ) : (
              <>
                <div className="summary-row">
                  <span>CGST</span>
                  <b>{money(sum.cgst)}</b>
                </div>
                <div className="summary-row">
                  <span>SGST</span>
                  <b>{money(sum.sgst)}</b>
                </div>
              </>
            )}
            {effectiveRoundOff !== 0 && <div className="summary-row"><span>Round off</span><b>{money(effectiveRoundOff)}</b></div>}
            <div className="summary-row total">
              <span>Total</span>
              <b>{money(sum.total)}</b>
            </div>
            <small>Discounts are applied to each item before calculating tax.</small>
          </div>
        </div>

        <div className="form-actions">
          <Link className="btn secondary" href={purchase ? '/purchases' : quotation ? '/quotations' : '/sales'}>
            Cancel
          </Link>
          {purchase ? (
            isReceiptMode ? (
              <Btn disabled={busy} onClick={() => handlePurchaseAction('receive')}>
                Confirm stock receipt
              </Btn>
            ) : (
              <>
                <Btn secondary disabled={busy} onClick={() => handlePurchaseAction('draft')}>
                  Save draft
                </Btn>
                <Btn secondary disabled={busy} onClick={() => handlePurchaseAction('receive')}>
                  Receive items · pay later
                </Btn>
                <Btn disabled={busy || sum.total <= 0} onClick={() => handlePurchaseAction('receive_pay')}>
                  Receive items & pay now
                </Btn>
              </>
            )
          ) : (
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {quotation ? (
                <Btn disabled={busy} onClick={() => handleSalesAction('save_draft')}>
                  Save quotation
                </Btn>
              ) : (
                <>
                  <Btn secondary disabled={busy} onClick={() => handleSalesAction('save_draft')}>
                    Save draft
                  </Btn>
                  <Btn disabled={busy} onClick={() => handleSalesAction('issue')}>
                    Issue invoice
                  </Btn>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {postModalOpen && (
        <Modal title="Record supplier bill (amount payable)" onClose={() => setPostModalOpen(false)}>
          <form onSubmit={submitPostModal}>
            <div className="form-body form-grid">
              <Field label="Supplier invoice number *" hint="Enter the number printed on the supplier's bill. It is used to detect duplicate bills and appears in supplier statements.">
                <input
                  required
                  maxLength={100}
                  value={postInvoiceNumber}
                  onChange={(e) => setPostInvoiceNumber(e.target.value)}
                  placeholder="e.g. INV-9082"
                />
              </Field>
              <Field label="Supplier invoice date *">
                <input
                  required
                  type="date"
                  max={businessDate()}
                  value={postInvoiceDate}
                  onChange={(e) => setPostInvoiceDate(e.target.value)}
                />
              </Field>
              <p className="notice full">
                This saves the supplier's bill number and creates the amount you owe. It does not receive stock or move Cash/Bank. The attached supplier PDF/photo remains the original bill document.
              </p>
            </div>
            <div className="form-actions">
              <Btn secondary onClick={() => setPostModalOpen(false)}>
                Cancel
              </Btn>
              <Btn type="submit" disabled={busy}>
                {busy ? 'Saving…' : 'Save amount payable'}
              </Btn>
            </div>
          </form>
        </Modal>
      )}

      {payModalOpen && (
        <Modal title="Record, Receive & Pay supplier" onClose={() => setPayModalOpen(false)}>
          <form onSubmit={submitReceiveAndPay}>
            <div className="form-body form-grid">
              <Field label="Supplier invoice number *" hint="Enter the number printed on the supplier's bill. If no formal bill was supplied, use its delivery-note or supplier reference number.">
                <input
                  required
                  value={postInvoiceNumber}
                  onChange={(e) => setPostInvoiceNumber(e.target.value)}
                  placeholder="e.g. INV-9082"
                />
              </Field>
              <Field label="Supplier invoice date *">
                <input required type="date" max={businessDate()} value={postInvoiceDate} onChange={(e) => setPostInvoiceDate(e.target.value)} />
              </Field>
              <Field label="Payment account">
                <select value={payAccount} onChange={(e) => setPayAccount(e.target.value)}>
                  <option>Cash</option>
                  <option>Bank account</option>
                </select>
              </Field>
              <div className="full notice">
                Total to pay: <strong>{money(sum.total)}</strong>. All stock will be marked as received and payment
                recorded against this purchase.
              </div>
            </div>
            <div className="form-actions">
              <Btn secondary onClick={() => setPayModalOpen(false)}>
                Cancel
              </Btn>
              <Btn type="submit" disabled={busy}>
                {busy ? 'Processing…' : 'Confirm Receive & Pay'}
              </Btn>
            </div>
          </form>
        </Modal>
      )}

      {conflictModalOpen && (
        <Modal title="Version Conflict" onClose={() => setConflictModalOpen(false)}>
          <div className="form-body">
            <div className="notice error">
              <AlertCircle size={20} />
              <p>{conflictMessage || 'This purchase order has been updated by another user or session.'}</p>
            </div>
            <p>Please reload the latest purchase details before making modifications.</p>
          </div>
          <div className="form-actions">
            <Btn secondary onClick={() => setConflictModalOpen(false)}>
              Cancel
            </Btn>
            <Btn
              onClick={async () => {
                await reloadLatestDraft();
                setConflictModalOpen(false);
              }}
            >
              Reload latest
            </Btn>
          </div>
        </Modal>
      )}

      {newProduct && <ProductForm onClose={() => setNewProduct(false)} />}
      {newPerson && (
        <PersonForm
          supplier={purchase}
          onClose={() => setNewPerson(false)}
          onSuccess={(created) => {
            if (purchase) {
              void fetchSuppliersPage({ limit: 50, q: supplierSearch.trim() || undefined })
                .then((result) => setSupplierChoices(result.records))
                .catch(() => { });
            } else {
              if (created && 'type' in created && created.id) {
                setCustomerChoices(current => [created, ...current.filter(customer => customer.id !== created.id)]);
                setCustomerId(created.id);
                setCustomerSearch(created.name);
                return;
              }
              void fetchCustomersPage({ limit: 50, q: customerSearch.trim() || undefined, status: 'Active' })
                .then((result) => {
                  setCustomerChoices(result.records);
                  const createdCustomer = created && 'type' in created ? created : result.records[0];
                  if (createdCustomer?.id) {
                    setCustomerId(createdCustomer.id);
                    setCustomerSearch(createdCustomer.name);
                  }
                })
                .catch(() => { });
            }
          }}
        />
      )}

      {serialIndex !== null && (
        <Modal
          title={`Serial numbers · ${lines[serialIndex].name}`}
          onClose={() => setSerialIndex(null)}
        >
          <div className="form-body">
            {purchase ? (
              <Field label={`Enter ${lines[serialIndex].qty} serial number(s), one per line`}>
                <textarea value={serialText} onChange={(e) => setSerialText(e.target.value)} />
              </Field>
            ) : (
              <>
                <p className="notice">
                  Select exactly {lines[serialIndex].qty} available serial unit(s).
                </p>
                <div className="serial-list">
                  {state.products
                    .find((p) => p.id === lines[serialIndex].productId)
                    ?.serials.map((n) => {
                      const blocked = false;
                      return (
                        <label key={n}>
                          <input
                            type="checkbox"
                            disabled={blocked}
                            checked={lines[serialIndex].serials.includes(n)}
                            onChange={(e) =>
                              update(
                                serialIndex,
                                'serials',
                                e.target.checked
                                  ? [...lines[serialIndex].serials, n]
                                  : lines[serialIndex].serials.filter((x) => x !== n)
                              )
                            }
                          />
                          {n}
                        </label>
                      );
                    })}
                </div>
                {!state.products.find((p) => p.id === lines[serialIndex].productId)?.serials.length && (
                  <p>This product uses quantity tracking; no serial selection is needed.</p>
                )}
              </>
            )}
          </div>
          <div className="form-actions">
            <Btn
              onClick={() => {
                if (purchase) {
                  update(
                    serialIndex,
                    'serials',
                    serialText
                      .split(/[\n,]+/)
                      .map((s) => s.trim())
                      .filter(Boolean)
                  );
                }
                setSerialIndex(null);
              }}
            >
              Done
            </Btn>
          </div>
        </Modal>
      )}

      {review && !purchase && (
        <PrintDialog
          bills={[{ ...bill, previewPaid: payRows.reduce((n, p) => n + (+p.amount || 0), 0) }]}
          onClose={() => setReview(false)}
        />
      )}

      {review && purchase && (
        <Modal title="Document preview" wide onClose={() => setReview(false)}>
          <InvoicePaper bill={bill} supplier={person as any} />
          <div className="form-actions">
            <Btn secondary onClick={() => window.print()}>
              <Printer size={16} />
              Print / save PDF
            </Btn>
            <Btn onClick={() => setReview(false)}>Continue editing</Btn>
          </div>
        </Modal>
      )}

      {allocatingLineIndex !== null && lines[allocatingLineIndex] && (
        <StockAllocationModal
          key={`${allocatingLineIndex}-${lines[allocatingLineIndex].productId}`}
          isOpen={allocatingLineIndex !== null}
          onClose={() => setAllocatingLineIndex(null)}
          line={lines[allocatingLineIndex]}
          customerId={customerId}
          onSave={(allocations, serials) => {
            setLines((ls) =>
              ls.map((l, i) =>
                i === allocatingLineIndex
                  ? { ...l, stockAllocations: allocations, serials }
                  : l
              )
            );
          }}
        />
      )}

      {issueModalOpen && issueTargetDraft && (
        <IssueInvoiceModal
          isOpen={issueModalOpen}
          onClose={() => setIssueModalOpen(false)}
          draft={issueTargetDraft}
          initialPayments={payRows}
          onIssued={(inv) => {
            const invoiceId = inv?.invoiceId || inv?._id || inv?.id || issueTargetDraft.id;
            router.push('/sales/' + invoiceId);
          }}
        />
      )}
    </div>
  );
}

function LivePurchaseLifecycle({
  record,
  onRefresh,
}: {
  record: Purchase;
  onRefresh?: () => void;
}) {
  const {
    postPurchaseBillApi,
    confirmPurchaseOrderApi,
    closePurchaseRemainderApi,
    cancelPurchaseApi,
    notify,
  } = useStore();
  const [postOpen, setPostOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [closeRemainderOpen, setCloseRemainderOpen] = useState(false);
  const [reasonText, setReasonText] = useState('');
  const [busy, setBusy] = useState(false);
  const [invoiceNumber, setInvoiceNumber] = useState(record.reference || '');
  const [invoiceDate, setInvoiceDate] = useState(businessDate());

  const canConfirm = record.documentStatus === 'Draft';
  const canPost = record.billStatus === 'NotPosted' && record.documentStatus !== 'Cancelled';
  const canReceive =
    record.billStatus === 'Posted' &&
    !['Received', 'ClosedPartlyReceived'].includes(record.receiptStatus || '');
  const canCloseRemainder = record.receiptStatus === 'PartlyReceived';
  const canCancel =
    record.billStatus === 'NotPosted' &&
    record.receiptStatus === 'NotReceived' &&
    record.documentStatus !== 'Cancelled';

  return (
    <>
      {canConfirm && (
        <Btn
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const res = await confirmPurchaseOrderApi(record.id, record.version);
            setBusy(false);
            if (res.success) {
              notify('Purchase order confirmed.');
              onRefresh?.();
            } else {
              notify(res.error || 'Failed to confirm purchase order.');
            }
          }}
        >
          Confirm order
        </Btn>
      )}

      {canPost && <Btn onClick={() => setPostOpen(true)}>Record supplier bill</Btn>}

      {canReceive && (
        <Link className="btn" href={`/purchases/${record.id}/receive`}>
          Add received stock
        </Link>
      )}

      {canCloseRemainder && (
        <Btn secondary disabled={busy} onClick={() => setCloseRemainderOpen(true)}>
          Close remainder
        </Btn>
      )}

      {canCancel && (
        <Btn secondary disabled={busy} onClick={() => setCancelOpen(true)}>
          Cancel order
        </Btn>
      )}

      {postOpen && (
        <Modal title="Record supplier bill (amount payable)" onClose={() => setPostOpen(false)}>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              const res = await postPurchaseBillApi(
                record.id,
                invoiceNumber.trim(),
                invoiceDate,
                record.version
              );
              setBusy(false);
              if (res.success) {
                setPostOpen(false);
                notify('Supplier bill posted.');
                onRefresh?.();
              } else {
                notify(res.error || 'Failed to post supplier bill.');
              }
            }}
          >
            <div className="form-body form-grid">
              <Field label="Supplier invoice number *" hint="Enter the supplier's printed bill number. This records their document reference; it does not create one of your sales invoices.">
                <input
                  required
                  maxLength={100}
                  value={invoiceNumber}
                  onChange={(event) => setInvoiceNumber(event.target.value)}
                />
              </Field>
              <Field label="Supplier invoice date *">
                <input
                  required
                  type="date"
                  max={businessDate()}
                  value={invoiceDate}
                  onChange={(event) => setInvoiceDate(event.target.value)}
                />
              </Field>
              <p className="notice full">
                This records the supplier's bill number and amount due. It does not create one of your customer invoices, receive stock, or move Cash/Bank.
              </p>
            </div>
            <div className="form-actions">
              <Btn secondary onClick={() => setPostOpen(false)}>
                Cancel
              </Btn>
              <Btn type="submit" disabled={busy}>
                {busy ? 'Saving…' : 'Save amount payable'}
              </Btn>
            </div>
          </form>
        </Modal>
      )}

      {closeRemainderOpen && (
        <Modal title="Close unreceived remainder" onClose={() => setCloseRemainderOpen(false)}>
          <div className="form-body">
            <p>
              Are you sure you want to close the unreceived remainder of this purchase order? Received stock stays
              available, but remaining quantities cannot be received later.
            </p>
            <Field label="Reason (optional)">
              <input
                value={reasonText}
                onChange={(e) => setReasonText(e.target.value)}
                placeholder="Supplier out of stock, cancelled remaining..."
              />
            </Field>
          </div>
          <div className="form-actions">
            <Btn secondary onClick={() => setCloseRemainderOpen(false)}>
              Back
            </Btn>
            <Btn
              danger
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const ok = await closePurchaseRemainderApi(record.id, record.version, reasonText.trim() || undefined);
                setBusy(false);
                if (ok) {
                  setCloseRemainderOpen(false);
                  onRefresh?.();
                }
              }}
            >
              Close remainder
            </Btn>
          </div>
        </Modal>
      )}

      {cancelOpen && (
        <Modal title="Cancel purchase order" onClose={() => setCancelOpen(false)}>
          <div className="form-body">
            <p>
              Cancel this unposted purchase order? It has no stock movements or financial effect, and will remain in
              history as cancelled.
            </p>
          </div>
          <div className="form-actions">
            <Btn secondary onClick={() => setCancelOpen(false)}>
              Keep order
            </Btn>
            <Btn
              danger
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const ok = await cancelPurchaseApi(record.id, record.version);
                setBusy(false);
                if (ok) {
                  setCancelOpen(false);
                  onRefresh?.();
                }
              }}
            >
              Cancel order
            </Btn>
          </div>
        </Modal>
      )}
    </>
  );
}

export default function Documents({
  quotation = false,
  purchase = false,
  id,
}: {
  quotation?: boolean;
  purchase?: boolean;
  id?: string;
}) {
  const {
    state,
    setState,
    notify,
    isLive,
    fetchPurchaseDetailApi,
    fetchPurchaseReceiptsApi,
    fetchPurchaseAllocationsApi,
    fetchPurchaseReturnsApi,
    fetchPurchaseCreditNotesApi,
    reversePurchaseReceiptApi,
    reverseSupplierReturnApi,
    reverseSupplierPaymentApi,
    reverseSupplierAllocationApi,
    reverseSupplierCreditNoteApi,
    fetchPurchasesPage,
    fetchQuotationsPage,
    fetchQuotationDetailApi,
    shareQuotationApi,
    convertQuotationApi,
    cancelQuotationApi,
    reopenQuotationApi,
    fetchInvoicesPage,
    fetchInvoiceDetailApi,
    cancelInvoiceDraftApi,
    issueInvoiceApi,
    recordCustomerReceiptApi,
  } = useStore();
  const router = useRouter();
  const searchParams = useSearchParams();

  const [q, setQ] = useState(() => searchParams?.get('search') || searchParams?.get('q') || '');
  const [debouncedQ, setDebouncedQ] = useState(q);
  const [status, setStatus] = useState('All');
  const [docStatusFilter, setDocStatusFilter] = useState(() => searchParams?.get('docStatus') || 'All');
  const [billStatusFilter, setBillStatusFilter] = useState(() => searchParams?.get('billStatus') || 'All');
  const [receiptStatusFilter, setReceiptStatusFilter] = useState(() => searchParams?.get('receiptStatus') || 'All');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState(() => searchParams?.get('paymentStatus') || 'All');
  const [payment, setPayment] = useState(false);
  const [date, setDate] = useState(() => searchParams?.get('date') || '');
  const [cancel, setCancel] = useState(false);
  const [print, setPrint] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const invoicePreviewRef = useRef<HTMLDivElement>(null);
  const [batchPrintBills, setBatchPrintBills] = useState<Bill[]>([]);
  const [batchPreparing, setBatchPreparing] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState(() => searchParams?.get('category') || 'All categories');
  const [invoicePaymentFilter, setInvoicePaymentFilter] = useState(() => searchParams?.get('paymentStatus') || 'All');
  const [invoiceTaxFilter, setInvoiceTaxFilter] = useState(() => searchParams?.get('taxMode') || 'All');
  const [invoiceDateFrom, setInvoiceDateFrom] = useState(() => searchParams?.get('dateFrom') || '');
  const [invoiceDateTo, setInvoiceDateTo] = useState(() => searchParams?.get('dateTo') || '');
  const [purchasePage, setPurchasePage] = useState(() => Math.max(1, parseInt(searchParams?.get('page') || '1', 10)));
  const [quotationPage, setQuotationPage] = useState(1);
  const [quotationPageData, setQuotationPageData] = useState<{ records: Bill[]; total: number; totalPages: number } | null>(null);
  const [quotationListLoading, setQuotationListLoading] = useState(false);

  const [invoicePage, setInvoicePage] = useState(1);
  const invoiceCursors = useRef(new Map<number, string>());
  const [invoicePageData, setInvoicePageData] = useState<{ records: Bill[]; total: number; totalPages: number; nextCursor?: string | null } | null>(null);
  const [invoiceListLoading, setInvoiceListLoading] = useState(false);
  const invoiceListRequestRef = useRef(0);

  const [salesSummary, setSalesSummary] = useState<any>(null);

  // Live Modals for Quotation & Invoice
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [issueTargetDraft, setIssueTargetDraft] = useState<{ id: string; version: number; totalPaise: number; customerId: string } | null>(null);
  const [receiptModalOpen, setReceiptModalOpen] = useState(false);
  const [receiptTargetInvoice, setReceiptTargetInvoice] = useState<{ id: string; customerId: string; dueAmount: number } | null>(null);
  const [quoteCancelOpen, setQuoteCancelOpen] = useState(false);
  const [quoteReopenOpen, setQuoteReopenOpen] = useState(false);
  const [invCancelOpen, setInvCancelOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [q]);

  // Sync active purchase list filters to URL
  useEffect(() => {
    if (!purchase || id) return;
    const url = new URL(window.location.href);
    if (q.trim()) url.searchParams.set('search', q.trim()); else url.searchParams.delete('search');
    if (docStatusFilter !== 'All') url.searchParams.set('docStatus', docStatusFilter); else url.searchParams.delete('docStatus');
    if (billStatusFilter !== 'All') url.searchParams.set('billStatus', billStatusFilter); else url.searchParams.delete('billStatus');
    if (receiptStatusFilter !== 'All') url.searchParams.set('receiptStatus', receiptStatusFilter); else url.searchParams.delete('receiptStatus');
    if (paymentStatusFilter !== 'All') url.searchParams.set('paymentStatus', paymentStatusFilter); else url.searchParams.delete('paymentStatus');
    if (date) url.searchParams.set('date', date); else url.searchParams.delete('date');
    if (purchasePage > 1) url.searchParams.set('page', String(purchasePage)); else url.searchParams.delete('page');
    window.history.replaceState(null, '', url.pathname + url.search);
  }, [purchase, id, q, docStatusFilter, billStatusFilter, receiptStatusFilter, paymentStatusFilter, date, purchasePage]);

  useEffect(() => {
    if (purchase || quotation || id) return;
    const url = new URL(window.location.href);
    if (q.trim()) url.searchParams.set('search', q.trim()); else url.searchParams.delete('search');
    if (status !== 'All') url.searchParams.set('status', status); else url.searchParams.delete('status');
    if (invoicePaymentFilter !== 'All') url.searchParams.set('paymentStatus', invoicePaymentFilter); else url.searchParams.delete('paymentStatus');
    if (categoryFilter !== 'All categories') url.searchParams.set('category', categoryFilter); else url.searchParams.delete('category');
    if (invoiceTaxFilter !== 'All') url.searchParams.set('taxMode', invoiceTaxFilter); else url.searchParams.delete('taxMode');
    if (invoiceDateFrom) url.searchParams.set('dateFrom', invoiceDateFrom); else url.searchParams.delete('dateFrom');
    if (invoiceDateTo) url.searchParams.set('dateTo', invoiceDateTo); else url.searchParams.delete('dateTo');
    if (invoicePage > 1) url.searchParams.set('page', String(invoicePage)); else url.searchParams.delete('page');
    window.history.replaceState(null, '', url.pathname + url.search);
  }, [purchase, quotation, id, q, status, invoicePaymentFilter, categoryFilter, invoiceTaxFilter, invoiceDateFrom, invoiceDateTo, invoicePage]);

  // Detail view state
  const [detailData, setDetailData] = useState<any>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const detailRequestRef = useRef(0);
  const [quotationSharing, setQuotationSharing] = useState(false);
  const quotationShareAttempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const [detailTab, setDetailTab] = useState<'Overview' | 'Receipts' | 'Payments' | 'Returns' | 'Credit notes'>('Overview');
  const [purchaseAttachmentBusy, setPurchaseAttachmentBusy] = useState(false);
  const [reversalModal, setReversalModal] = useState<{
    open: boolean;
    type: 'receipt' | 'return' | 'payment' | 'allocation';
    id: string;
    title: string;
  }>({ open: false, type: 'receipt', id: '', title: '' });
  const [reversalReason, setReversalReason] = useState('');
  const [reversalBusy, setReversalBusy] = useState(false);

  // Dedicated paginated tab state for purchase detail
  const [rcptList, setRcptList] = useState<any[]>([]);
  const [rcptPage, setRcptPage] = useState(1);
  const [rcptTotalPages, setRcptTotalPages] = useState(1);
  const [rcptTotal, setRcptTotal] = useState(0);
  const [rcptLoading, setRcptLoading] = useState(false);
  const [rcptError, setRcptError] = useState('');

  const [allocList, setAllocList] = useState<any[]>([]);
  const [allocPage, setAllocPage] = useState(1);
  const [allocTotalPages, setAllocTotalPages] = useState(1);
  const [allocTotal, setAllocTotal] = useState(0);
  const [allocLoading, setAllocLoading] = useState(false);
  const [allocError, setAllocError] = useState('');

  const [retList, setRetList] = useState<any[]>([]);
  const [retPage, setRetPage] = useState(1);
  const [retTotalPages, setRetTotalPages] = useState(1);
  const [retTotal, setRetTotal] = useState(0);
  const [retLoading, setRetLoading] = useState(false);
  const [retError, setRetError] = useState('');

  const [cnList, setCnList] = useState<any[]>([]);
  const [cnPage, setCnPage] = useState(1);
  const [cnTotalPages, setCnTotalPages] = useState(1);
  const [cnTotal, setCnTotal] = useState(0);
  const [cnLoading, setCnLoading] = useState(false);
  const [cnError, setCnError] = useState('');

  const loadReceipts = () => {
    if (!id || !purchase || !isLive) return;
    setRcptLoading(true);
    setRcptError('');
    fetchPurchaseReceiptsApi(id, { page: rcptPage, limit: 10 })
      .then((res: any) => {
        setRcptList(res.receipts || res.records || []);
        setRcptTotalPages(res.totalPages || 1);
        setRcptTotal(res.total || 0);
      })
      .catch((err: any) => setRcptError(err.message || 'Failed to load stock receipts.'))
      .finally(() => setRcptLoading(false));
  };

  const loadAllocations = () => {
    if (!id || !purchase || !isLive) return;
    setAllocLoading(true);
    setAllocError('');
    fetchPurchaseAllocationsApi(id, { page: allocPage, limit: 10 })
      .then((res: any) => {
        setAllocList(res.allocations || res.records || []);
        setAllocTotalPages(res.totalPages || 1);
        setAllocTotal(res.total || 0);
      })
      .catch((err: any) => setAllocError(err.message || 'Failed to load payment allocations.'))
      .finally(() => setAllocLoading(false));
  };

  const loadReturns = () => {
    if (!id || !purchase || !isLive) return;
    setRetLoading(true);
    setRetError('');
    fetchPurchaseReturnsApi(id, { page: retPage, limit: 10 })
      .then((res: any) => {
        setRetList(res.returns || res.records || []);
        setRetTotalPages(res.totalPages || 1);
        setRetTotal(res.total || 0);
      })
      .catch((err: any) => setRetError(err.message || 'Failed to load returns.'))
      .finally(() => setRetLoading(false));
  };

  const loadCreditNotes = () => {
    if (!id || !purchase || !isLive) return;
    setCnLoading(true);
    setCnError('');
    fetchPurchaseCreditNotesApi(id, { page: cnPage, limit: 10 })
      .then((res: any) => {
        setCnList(res.creditNotes || res.records || []);
        setCnTotalPages(res.totalPages || 1);
        setCnTotal(res.total || 0);
      })
      .catch((err: any) => setCnError(err.message || 'Failed to load credit notes.'))
      .finally(() => setCnLoading(false));
  };

  useEffect(() => {
    if (purchase && id && isLive) {
      if (detailTab === 'Receipts') loadReceipts();
      else if (detailTab === 'Payments') loadAllocations();
      else if (detailTab === 'Returns') loadReturns();
      else if (detailTab === 'Credit notes') loadCreditNotes();
    }
  }, [purchase, id, isLive, detailTab]);

  useEffect(() => {
    if (purchase && id && isLive && detailTab === 'Receipts') loadReceipts();
  }, [rcptPage]);

  useEffect(() => {
    if (purchase && id && isLive && detailTab === 'Payments') loadAllocations();
  }, [allocPage]);

  useEffect(() => {
    if (purchase && id && isLive && detailTab === 'Returns') loadReturns();
  }, [retPage]);

  useEffect(() => {
    if (purchase && id && isLive && detailTab === 'Credit notes') loadCreditNotes();
  }, [cnPage]);

  // Summary counters
  const [summary, setSummary] = useState<any>(null);
  const [summaryError, setSummaryError] = useState('');
  const [summaryReload, setSummaryReload] = useState(0);
  const [purchasePageData, setPurchasePageData] = useState<{ records: Purchase[]; total: number; totalPages: number } | null>(null);
  const [purchaseListLoading, setPurchaseListLoading] = useState(false);

  const record = purchase
    ? (detailData?.purchase ? mapPurchaseFromApi(detailData.purchase) : state.purchases.find((b) => b.id === id))
    : quotation
      ? (detailData?.quotation ? detailData.quotation : state.bills.find((b) => b.id === id && b.kind === 'Quotation'))
      : (detailData?.invoice ? detailData.invoice : state.bills.find((b) => b.id === id && b.kind !== 'Quotation'));

  const invoicePaidAmount = !purchase && !quotation && record
    ? detailData?.raw?.allocatedReceiptPaise != null
      ? detailData.raw.allocatedReceiptPaise / 100
      : Number((record as any).paid ?? paid(state, record.id))
    : 0;
  const invoiceBalanceAmount = !purchase && !quotation && record
    ? detailData?.raw?.duePaise != null
      ? detailData.raw.duePaise / 100
      : balance(state, record)
    : 0;
  const invoicePaymentRows = !purchase && !quotation && record
    ? isLive
      ? (detailData?.receipts || []).map((receipt: any) => ({
          receipt,
          id: receipt._id || receipt.id || receipt.receiptNumber,
          date: receipt.date,
          account: Array.from(new Set((receipt.components || []).map((component: any) => component.account + ' / ' + component.method))).join(' + ') || '—',
          purpose: receipt.isReversed ? 'Customer receipt · Reversed' : 'Customer receipt',
          amount: ((receipt.allocations || [])
            .filter((allocation: any) => allocation.targetType === 'Invoice' && allocation.targetId === record.id)
            .reduce((sum: number, allocation: any) => sum + (allocation.amountPaise || 0), 0) || receipt.totalAmountPaise || 0) / 100,
        }))
      : state.payments.filter(payment => payment.reference === record.id)
    : [];

  const refreshDetail = () => {
    if (id && isLive) {
      const requestId = ++detailRequestRef.current;
      setDetailLoading(true);
      setDetailError('');
      setDetailData(null);
      if (purchase) {
        fetchPurchaseDetailApi(id).then((res) => {
          if (requestId !== detailRequestRef.current) return;
          if (res?.purchase) {
            setDetailData(res);
            if (res.receipts?.length && !rcptList.length) setRcptList(res.receipts);
            if (res.allocations?.length && !allocList.length) setAllocList(res.allocations);
            if (res.returns?.length && !retList.length) setRetList(res.returns);
            if (res.creditNotes?.length && !cnList.length) setCnList(res.creditNotes);
          }
        }).catch((error) => {
          if (requestId === detailRequestRef.current) setDetailError(error instanceof Error ? error.message : 'Could not load purchase.');
        }).finally(() => { if (requestId === detailRequestRef.current) setDetailLoading(false); });
      } else if (quotation) {
        fetchQuotationDetailApi(id).then((res) => {
          if (requestId !== detailRequestRef.current) return;
          if (res?.quotation) {
            setDetailData({ quotation: mapQuotationFromApi(res.quotation), raw: res.quotation });
          }
        }).catch((error) => {
          if (requestId === detailRequestRef.current) setDetailError(error instanceof Error ? error.message : 'Could not load quotation.');
        }).finally(() => { if (requestId === detailRequestRef.current) setDetailLoading(false); });
      } else {
        fetchInvoiceDetailApi(id, 'workspace').then((res) => {
          if (requestId !== detailRequestRef.current) return;
          if (res?.invoice) {
            setDetailData({ invoice: mapInvoiceFromApi(res.invoice), raw: res.invoice, receipts: res.receipts });
          }
        }).catch((error) => {
          if (requestId === detailRequestRef.current) setDetailError(error instanceof Error ? error.message : 'Could not load invoice.');
        }).finally(() => { if (requestId === detailRequestRef.current) setDetailLoading(false); });
      }
    }
  };

  useEffect(() => {
    refreshDetail();
    return () => { detailRequestRef.current += 1; };
  }, [id, purchase, quotation, isLive]);

  useEffect(() => {
    if (purchase && !id && isLive) {
      setSummaryError('');
      fetch('/api/purchases/summary')
        .then(async (r) => {
          const data = await r.json();
          if (!r.ok) throw new Error(data.error || 'Could not load purchase summary.');
          return data;
        })
        .then((data) => {
          setSummary(data.summary || data);
        })
        .catch((error) => setSummaryError(error instanceof Error ? error.message : 'Could not load purchase summary.'));
    }
  }, [purchase, id, isLive, summaryReload]);

  useEffect(() => {
    if (!purchase && !quotation && !id && isLive) {
      let active = true;
      const params = new URLSearchParams({view: 'invoices'});
      if (debouncedQ) params.set('search', debouncedQ);
      if (status !== 'All') params.set('status', status);
      if (invoicePaymentFilter !== 'All') params.set('paymentStatus', invoicePaymentFilter);
      if (categoryFilter !== 'All categories') params.set('businessCategory', categoryFilter === 'New goods' ? 'NewGoods' : categoryFilter === 'Used goods' ? 'UsedGoods' : 'Service');
      if (invoiceTaxFilter !== 'All') params.set('taxMode', invoiceTaxFilter);
      if (invoiceDateFrom) params.set('dateFrom', invoiceDateFrom);
      if (invoiceDateTo) params.set('dateTo', invoiceDateTo);
      fetch(`/api/sales/summary?${params.toString()}`)
        .then(async response => {
          if (!response.ok) throw new Error('Could not load sales summary.');
          return response.json();
        })
        .then(data => { if (active) setSalesSummary(data.summary || data); })
        .catch(() => { });
      return () => { active = false; };
    }
  }, [purchase, quotation, id, isLive, debouncedQ, status, invoicePaymentFilter, categoryFilter, invoiceTaxFilter, invoiceDateFrom, invoiceDateTo]);

  useEffect(() => {
    if (!purchase || id || !isLive) return;
    let active = true;
    setPurchaseListLoading(true);
    fetchPurchasesPage({
      page: purchasePage,
      limit: 20,
      search: debouncedQ || undefined,
      documentStatus: docStatusFilter === 'All' ? undefined : docStatusFilter,
      billStatus: billStatusFilter === 'All' ? undefined : billStatusFilter,
      receiptStatus: receiptStatusFilter === 'All' ? undefined : receiptStatusFilter,
      paymentStatus: paymentStatusFilter === 'All' ? undefined : paymentStatusFilter,
      dateFrom: date || undefined,
      dateTo: date || undefined,
    }).then(data => { if (active) setPurchasePageData(data); })
      .catch(() => { if (active) notify('Could not load purchases.'); })
      .finally(() => { if (active) setPurchaseListLoading(false); });
    return () => { active = false; };
  }, [purchase, id, isLive, purchasePage, debouncedQ, docStatusFilter, billStatusFilter, receiptStatusFilter, paymentStatusFilter, date, fetchPurchasesPage, notify]);

  useEffect(() => { setPurchasePage(1); }, [q, docStatusFilter, billStatusFilter, receiptStatusFilter, paymentStatusFilter, date]);

  useEffect(() => {
    if (!quotation || purchase || id || !isLive) return;
    let active = true;
    setQuotationListLoading(true);
    fetchQuotationsPage({
      view: 'list',
      page: quotationPage,
      limit: 20,
      search: debouncedQ || undefined,
      status: status === 'All' ? undefined : status,
      dateFrom: date || undefined,
      dateTo: date || undefined,
    }).then(data => { if (active) setQuotationPageData(data); })
      .catch(() => { if (active) notify('Could not load quotations.'); })
      .finally(() => { if (active) setQuotationListLoading(false); });
    return () => { active = false; };
  }, [quotation, purchase, id, isLive, quotationPage, debouncedQ, status, date, fetchQuotationsPage, notify]);

  useEffect(() => { setQuotationPage(1); }, [q, status, date]);

  useEffect(() => {
    if (quotation || purchase || id || !isLive) return;
    const requestId = ++invoiceListRequestRef.current;
    setInvoiceListLoading(true);
    fetchInvoicesPage({
      view: 'list',
      page: invoicePage,
      cursor: invoiceCursors.current.get(invoicePage),
      limit: 20,
      search: debouncedQ || undefined,
      status: ['Draft', 'Issued', 'Cancelled'].includes(status) ? status : undefined,
      hasDue: invoicePaymentFilter === 'Unpaid' ? true : undefined,
      paymentStatus: invoicePaymentFilter === 'All' ? undefined : invoicePaymentFilter,
      businessCategory: categoryFilter === 'All categories' ? undefined : categoryFilter === 'New goods' ? 'NewGoods' : categoryFilter === 'Used goods' ? 'UsedGoods' : 'Service',
      taxMode: invoiceTaxFilter === 'All' ? undefined : invoiceTaxFilter,
      dateFrom: invoiceDateFrom || undefined,
      dateTo: invoiceDateTo || undefined,
    }).then((data) => {
      if (requestId !== invoiceListRequestRef.current) return;
      if (data.nextCursor) invoiceCursors.current.set(invoicePage + 1, data.nextCursor);
      else invoiceCursors.current.delete(invoicePage + 1);
      setInvoicePageData(data);
    })
      .catch(() => { if (requestId === invoiceListRequestRef.current) notify('Could not load invoices.'); })
      .finally(() => { if (requestId === invoiceListRequestRef.current) setInvoiceListLoading(false); });
  }, [quotation, purchase, id, isLive, invoicePage, debouncedQ, status, invoicePaymentFilter, categoryFilter, invoiceTaxFilter, invoiceDateFrom, invoiceDateTo, fetchInvoicesPage, notify]);

  useEffect(() => {
    invoiceCursors.current.clear();
    setInvoicePage(1);
  }, [q, status, invoicePaymentFilter, categoryFilter, invoiceTaxFilter, invoiceDateFrom, invoiceDateTo, fetchInvoicesPage]);

  const list = (
    purchase
      ? (isLive ? (purchasePageData?.records || []) : state.purchases)
      : quotation
        ? (isLive ? (quotationPageData?.records || []) : state.bills.filter((b) => b.kind === 'Quotation'))
        : (isLive ? (invoicePageData?.records || []) : state.bills.filter((b) => b.kind !== 'Quotation'))
  ).filter((b) => {
    if (isLive) return true;
    const p = purchase
      ? state.suppliers.find((c) => c.id === (b as Purchase).supplierId)
      : state.customers.find((c) => c.id === (b as Bill).customerId);
    const matchSearch = (b.id + (p?.name || '')).toLowerCase().includes(q.toLowerCase());
    const matchDate = !date || b.date === date;
    const matchCat = purchase || quotation || categoryFilter === 'All categories' || (b as Bill).category === categoryFilter;

    if (purchase) {
      const pur = b as Purchase;
      const matchDoc = docStatusFilter === 'All' || pur.documentStatus === docStatusFilter;
      const matchBill = billStatusFilter === 'All' || pur.billStatus === billStatusFilter;
      const matchRec = receiptStatusFilter === 'All' || pur.receiptStatus === receiptStatusFilter;
      const matchPay = paymentStatusFilter === 'All' || pur.paymentStatus === paymentStatusFilter;
      return matchSearch && matchDate && matchDoc && matchBill && matchRec && matchPay;
    }

    const matchStatus =
      status === 'All' ||
      b.status === status ||
      (status === 'Unpaid' && balance(state, b) > 0) ||
      (status === 'Paid' && balance(state, b) === 0);

    return matchSearch && matchDate && matchCat && matchStatus;
  });

  const path = purchase ? '/purchases' : quotation ? '/quotations' : '/sales';
  const purchaseExportUrl = (format: string) => {
    const query = new URLSearchParams({ format });
    if (q.trim()) query.set('search', q.trim());
    if (docStatusFilter !== 'All') query.set('documentStatus', docStatusFilter);
    if (billStatusFilter !== 'All') query.set('billStatus', billStatusFilter);
    if (receiptStatusFilter !== 'All') query.set('receiptStatus', receiptStatusFilter);
    if (paymentStatusFilter !== 'All') query.set('paymentStatus', paymentStatusFilter);
    if (date) { query.set('dateFrom', date); query.set('dateTo', date); }
    return `/api/purchases/export?${query.toString()}`;
  };

  const quotationExportUrl = (format: string) => {
    const query = new URLSearchParams({ format });
    if (q.trim()) query.set('search', q.trim());
    if (status !== 'All') query.set('status', status);
    if (date) { query.set('dateFrom', date); query.set('dateTo', date); }
    return `/api/sales/quotations/export?${query.toString()}`;
  };

  const invoiceExportUrl = (format: string) => {
    const query = new URLSearchParams({ format });
    if (q.trim()) query.set('search', q.trim());
    if (['Draft', 'Issued', 'Cancelled'].includes(status)) query.set('status', status);
    if (invoicePaymentFilter === 'Unpaid') query.set('hasDue', 'true');
    if (invoicePaymentFilter !== 'All') query.set('paymentStatus', invoicePaymentFilter);
    if (categoryFilter !== 'All categories') query.set('businessCategory', categoryFilter === 'New goods' ? 'NewGoods' : categoryFilter === 'Used goods' ? 'UsedGoods' : 'Service');
    if (invoiceTaxFilter !== 'All') query.set('taxMode', invoiceTaxFilter);
    if (invoiceDateFrom) query.set('dateFrom', invoiceDateFrom);
    if (invoiceDateTo) query.set('dateTo', invoiceDateTo);
    return `/api/sales/invoices/export?${query.toString()}`;
  };

  async function downloadDocumentList(format: string, url: string) {
    if (isLive) {window.open(url, '_blank'); return;}
    const headers = ['Document', 'Date', 'Customer / Supplier', 'Total', 'Status'];
    const rows = list.map(record => [
      record.id, record.date,
      purchase ? state.suppliers.find(supplier => supplier.id === (record as Purchase).supplierId)?.name || '' :
        state.customers.find(customer => customer.id === (record as Bill).customerId)?.name || '',
      roundedTotal(record), record.status,
    ]);
    if (format === 'csv') {csvDownload('demo-documents.csv', [headers, ...rows]); return;}
    const exports = await import('@/lib/exports');
    const bytes = format === 'xlsx' ? await exports.workbookBytes('DEMO documents', headers, rows, 'Sample data') :
      await exports.reportPdfBytes('DEMO documents', headers, rows, 'Sample data');
    exports.downloadBytes('demo-documents.' + format, bytes, format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf');
  }

  const prepareFilteredInvoiceBatch = async () => {
    if (!isLive) {setBatchPrintBills(list as Bill[]); return;}
    if (batchPreparing) return;
    setBatchPreparing(true);
    try {
      const query = new URLSearchParams({ page: '1', limit: '100' });
      if (q.trim()) query.set('search', q.trim());
      query.set('status', ['Draft', 'Issued', 'Cancelled'].includes(status) ? status : 'Issued');
      if (invoicePaymentFilter !== 'All') query.set('paymentStatus', invoicePaymentFilter);
      if (categoryFilter !== 'All categories') query.set('businessCategory', categoryFilter === 'New goods' ? 'NewGoods' : categoryFilter === 'Used goods' ? 'UsedGoods' : 'Service');
      if (invoiceTaxFilter !== 'All') query.set('taxMode', invoiceTaxFilter);
      if (invoiceDateFrom) query.set('dateFrom', invoiceDateFrom);
      if (invoiceDateTo) query.set('dateTo', invoiceDateTo);
      const response = await fetch(`/api/sales/invoices?${query.toString()}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not prepare invoice PDFs.');
      if ((data.total || 0) > 100) throw new Error('More than 100 invoices match. Narrow the period or customer search before creating the ZIP.');
      const bills = (data.items || []).map(mapInvoiceFromApi);
      if (!bills.length) throw new Error('No invoices match the selected filters.');
      setBatchPrintBills(bills);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not prepare invoice PDFs.');
    } finally {
      setBatchPreparing(false);
    }
  };

  if (id && isLive && (detailLoading || (!detailData && !detailError))) {
    const documentName = purchase ? 'purchase' : quotation ? 'quotation' : 'invoice';
    return <LoadingSkeleton label={`Loading ${documentName}…`} />;
  }
  if (id && isLive && detailError) {
    const missing = /not found/i.test(detailError);
    return (
      <Empty
        title={missing ? 'Document not found' : 'Could not load document'}
        text={missing ? 'This document does not exist or is unavailable to this company.' : detailError}
        action={<div className="form-actions"><Btn secondary onClick={refreshDetail}>Retry</Btn><Link href={path}>Back to list</Link></div>}
      />
    );
  }
  if (id && !record) {
    return (
      <Empty
        title="Document not found"
        text="This document does not exist or has been removed."
        action={<Link href={path}>Back to list</Link>}
      />
    );
  }

  const customer = record
    ? purchase
      ? state.suppliers.find((c) => c.id === (record as Purchase).supplierId)
      : state.customers.find((c) => c.id === (record as Bill).customerId)
    : null;

  async function downloadInvoicePdf(bill: Bill) {
    const printable = bill.customerPrintBill || bill;
    const template = printable.templateSnapshot ||
      state.templates.find(candidate => candidate.id === (printable.templateId || state.defaultTemplateId)) ||
      state.templates[0];
    if (!template) return notify('Select a saved invoice template first.');
    const element = invoicePreviewRef.current?.querySelector<HTMLElement>('.invoice-paper');
    if (!element) return notify('Wait for the invoice preview to load, then try again.');

    setDownloadingPdf(true);
    try {
      const {invoicePreviewPdfBytes, downloadBytes} = await import('@/lib/exports');
      const bytes = await invoicePreviewPdfBytes(element, template, printable.invoiceAdjustmentSummary);
      const invoiceNumber = detailData?.raw?.invoiceNumber || bill.id;
      downloadBytes(invoiceNumber + '.pdf', bytes, 'application/pdf');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not download the invoice PDF.');
    } finally {
      setDownloadingPdf(false);
    }
  }

  async function handleExecuteReversal(e: React.FormEvent) {
    e.preventDefault();
    if (!reversalReason.trim()) return notify('Reason for reversal is required.');
    setReversalBusy(true);
    try {
      let res: { success: boolean; error?: string } = { success: false };
      if (reversalModal.type === 'receipt') {
        res = await reversePurchaseReceiptApi(reversalModal.id, reversalReason.trim());
      } else if (reversalModal.type === 'return') {
        res = await reverseSupplierReturnApi(reversalModal.id, reversalReason.trim());
      } else if (reversalModal.type === 'payment') {
        res = await reverseSupplierPaymentApi(reversalModal.id, reversalReason.trim());
      } else if (reversalModal.type === 'allocation') {
        res = await reverseSupplierAllocationApi(reversalModal.id, reversalReason.trim());
      }

      if (res.success) {
        notify('Reversal recorded successfully.');
        setReversalModal({ open: false, type: 'receipt', id: '', title: '' });
        setReversalReason('');
        refreshDetail();
      } else {
        notify(res.error || 'Failed to execute reversal.');
      }
    } finally {
      setReversalBusy(false);
    }
  }

  return (
    <div className={purchase ? 'purchase-workspace' : !quotation && record ? 'sales-invoice-detail' : undefined}>
      {record && (
        <Link className="back-link" href={path}>
          <ArrowLeft size={14} />
          All {purchase ? 'purchases' : quotation ? 'quotations' : 'invoices'}
        </Link>
      )}

      <PageHead
        title={record?.id || (purchase ? 'Purchases' : quotation ? 'Quotations' : 'Sales & invoices')}
        description={
          record
            ? `${customer?.name || 'Unknown'} · ${dateLabel(record.date)}`
            : purchase
              ? 'Purchase orders, stock receipts, supplier bills, and settlements.'
              : quotation
                ? 'Create clear estimates for products, PC builds and services.'
                : 'Every sale and service invoice, with payment status at a glance.'
        }
        actions={
          record ? (
            <>
              {!purchase && (
                <Btn secondary onClick={() => setPrint(true)}>
                  <Printer size={16} />
                  Print / PDF
                </Btn>
              )}
              {!purchase && !quotation && record.status !== 'Draft' && (
                <Btn className="sales-invoice-download"
                  disabled={downloadingPdf || (isLive && !detailData?.invoice?.invoiceAdjustmentSummary?.recordsLoaded)}
                  onClick={() => void downloadInvoicePdf(record as Bill)}>
                  <Download size={16} />
                  {downloadingPdf ? 'Preparing PDF…' : 'Download PDF'}
                </Btn>
              )}
              {!purchase && !quotation && record.status !== 'Draft' && record.status !== 'Cancelled' && (record as Bill).returnStatus !== 'Fully returned' && (() => {
                const snapshot = detailData?.raw?.customerSnapshot;
                const phone = snapshot?.phone || customer?.phone || '';
                const invoiceNumber = detailData?.raw?.invoiceNumber || (record as any).invoiceNumber || record.id;
                const totalValue = detailData?.raw?.totalPaise != null ? effectiveInvoiceTotalPaise(detailData.raw) / 100 : roundedTotal(record);
                const dueValue = detailData?.raw?.duePaise != null ? detailData.raw.duePaise / 100 : balance(state, record);
                const url = whatsappUrl(phone, invoiceWhatsAppMessage({
                  customerName: snapshot?.name || customer?.name || 'Customer',
                  shopName: state.settings.name || (isLive ? '' : 'iTech Computers'),
                  invoiceNumber,
                  total: money(totalValue),
                  due: dueValue > 0 ? money(dueValue) : '',
                }));
                return url ? (
                  <a className="btn secondary" href={url} target="_blank" rel="noopener noreferrer" title="Download the PDF separately, then review and send this message in WhatsApp">
                    <MessageCircle size={16} /> Send on WhatsApp
                  </a>
                ) : (
                  <span title="Add a valid Indian mobile number to the customer profile">
                    <Btn secondary disabled><MessageCircle size={16} /> WhatsApp unavailable</Btn>
                  </span>
                );
              })()}
              {quotation && record.status !== 'Converted' && record.status !== 'Cancelled' && (
                <>
                  {record.status === 'Draft' && <Btn
                    secondary
                    disabled={quotationSharing}
                    onClick={async () => {
                      if (!id || quotationSharing) return;
                      const version = detailData?.raw?.version ?? record.version ?? 1;
                      const fingerprint = `${id}:${version}`;
                      if (quotationShareAttempt.current?.fingerprint !== fingerprint) {
                        quotationShareAttempt.current = { fingerprint, key: `quote-share-${id}-${version}-${Date.now()}` };
                      }
                      setQuotationSharing(true);
                      try {
                        const result = await shareQuotationApi(id, version, quotationShareAttempt.current.key);
                        if (!result.success) return notify(result.error || 'Could not mark quotation as shared.');
                        quotationShareAttempt.current = null;
                        notify('Quotation marked as shared. No message was sent automatically.');
                        refreshDetail();
                      } finally {
                        setQuotationSharing(false);
                      }
                    }}
                  >
                    {quotationSharing ? 'Updating…' : 'Mark shared'}
                  </Btn>}
                  {record.status === 'Draft' && <Link className="btn secondary" href={`/quotations/new?edit=${id}`}>
                    Edit quotation
                  </Link>}
                  <Btn
                    disabled={actionBusy}
                    onClick={async () => {
                      if (!id || actionBusy) return;
                      if (!isLive) {
                        router.push(`/sales/new?from=${id}`);
                        return;
                      }
                      setActionBusy(true);
                      try {
                        const version = detailData?.raw?.version ?? record.version ?? 1;
                        const result = await convertQuotationApi(id, version, businessDate());
                        if (!result.success || !result.draft) {
                          notify(result.error || 'Could not convert quotation.');
                          return;
                        }
                        const draftId = result.draft._id || result.draft.id;
                        if (!draftId) {
                          notify('Quotation converted, but the new invoice draft could not be opened. Refresh quotations and try again.');
                          return;
                        }
                        notify('Invoice draft created. Review prices and select stock before issuing.');
                        router.push(`/sales/new?edit=${encodeURIComponent(draftId)}&fromQuotation=${encodeURIComponent(id)}`);
                      } finally {
                        setActionBusy(false);
                      }
                    }}
                  >
                    {actionBusy ? 'Converting…' : 'Convert to editable invoice'}
                  </Btn>
                  <Btn secondary onClick={() => setQuoteCancelOpen(true)}>
                    Cancel quotation
                  </Btn>
                </>
              )}
              {quotation && record.status === 'Cancelled' && (
                <Btn secondary onClick={() => setQuoteReopenOpen(true)}>
                  Reopen quotation
                </Btn>
              )}
              {purchase && isLive && (
                <LivePurchaseLifecycle record={record as Purchase} onRefresh={refreshDetail} />
              )}
              {!purchase && !quotation && record.status === 'Draft' && (
                <>
                  <Link className="btn secondary" href={`/sales/new?edit=${id}`}>
                    Edit draft
                  </Link>
                  <Btn secondary onClick={() => setInvCancelOpen(true)}>
                    Discard draft
                  </Btn>
                  <Btn
                    onClick={() => {
                      const totalP = Math.round(((detailData?.raw?.grandTotalPaise != null ? detailData.raw.grandTotalPaise / 100 : roundedTotal(record))) * 100);
                      setIssueTargetDraft({
                        id: record.id,
                        version: detailData?.raw?.version ?? 1,
                        totalPaise: totalP,
                        customerId: (record as Bill).customerId || (detailData?.raw?.customerId ?? ''),
                      });
                      setIssueModalOpen(true);
                    }}
                  >
                    Issue invoice
                  </Btn>
                </>
              )}
              {!purchase && !quotation && record.status === 'Issued' && (
                <>
                  {(detailData?.raw?.duePaise != null ? detailData.raw.duePaise > 0 : balance(state, record) > 0) && (
                    <Btn
                      onClick={() => {
                        if (isLive) {
                          setReceiptTargetInvoice({
                            id: detailData?.raw?._id || record.id,
                            customerId: detailData?.raw?.customerId || (record as Bill).customerId || '',
                            dueAmount: detailData?.raw?.duePaise != null ? detailData.raw.duePaise / 100 : balance(state, record),
                          });
                          setReceiptModalOpen(true);
                        } else {
                          setPayment(true);
                        }
                      }}
                    >
                      Receive payment
                    </Btn>
                  )}
                  {(record as Bill).returnStatus !== 'Fully returned' && (
                    <Link className="btn secondary" href={`/returns?reference=${id}`}>
                      Record return
                    </Link>
                  )}
                </>
              )}
              {!purchase && !quotation && isLive && detailData?.raw && (detailData.raw.status === 'Issued' || detailData.raw.isCancelled) && (
                <InvoiceCorrections invoice={detailData.raw} onSaved={refreshDetail} />
              )}
              {purchase && !quotation && Number((record as any).dueAmount || 0) > 0 && <>
                <SupplierDeadline purchaseId={record.id} onSaved={refreshDetail} />
                <Btn onClick={() => setPayment(true)}>Pay supplier</Btn>
              </>}
              {purchase && !quotation && (record as Purchase).receiptStatus !== 'NotReceived' && (
                <Link className="btn secondary" href={`/suppliers/${(record as Purchase).supplierId}?tab=Returns&purchase=${record.id}`}>Return products</Link>
              )}
            </>
          ) : (
            <>
              {purchase ? (
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <Btn secondary onClick={() => void downloadDocumentList('csv', purchaseExportUrl('csv'))}>
                    <Download size={14} />
                    CSV
                  </Btn>
                  <Btn secondary onClick={() => void downloadDocumentList('xlsx', purchaseExportUrl('xlsx'))}>
                    <Download size={14} />
                    XLSX
                  </Btn>
                  <Btn secondary onClick={() => void downloadDocumentList('pdf', purchaseExportUrl('pdf'))}>
                    <Download size={14} />
                    PDF
                  </Btn>
                </div>
              ) : quotation ? (
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <Btn secondary onClick={() => void downloadDocumentList('csv', quotationExportUrl('csv'))}>
                    <Download size={14} />
                    CSV
                  </Btn>
                  <Btn secondary onClick={() => void downloadDocumentList('xlsx', quotationExportUrl('xlsx'))}>
                    <Download size={14} />
                    XLSX
                  </Btn>
                  <Btn secondary onClick={() => void downloadDocumentList('pdf', quotationExportUrl('pdf'))}>
                    <Download size={14} />
                    PDF
                  </Btn>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <Btn secondary onClick={() => void downloadDocumentList('csv', invoiceExportUrl('csv'))}>
                    <Download size={14} />
                    CSV
                  </Btn>
                  <Btn secondary onClick={() => void downloadDocumentList('xlsx', invoiceExportUrl('xlsx'))}>
                    <Download size={14} />
                    XLSX
                  </Btn>
                  <Btn secondary onClick={() => void downloadDocumentList('pdf', invoiceExportUrl('pdf'))}>
                    <Download size={14} />
                    PDF
                  </Btn>
                  <span title="Download all invoices as a ZIP archive of PDFs">
                    <Btn secondary disabled={batchPreparing} onClick={prepareFilteredInvoiceBatch}>
                      <Archive size={14} />
                      {batchPreparing ? 'Preparing…' : 'Batch PDFs ZIP'}
                    </Btn>
                  </span>
                </div>
              )}
              {!quotation && !purchase && (
                <Link className="btn secondary" href="/sales/new?kind=Service">
                  Service invoice
                </Link>
              )}
              {quotation && (
                <Link className="btn secondary" href="/quotations/new?mode=pc-build">
                  <Plus size={16} />
                  Pre-built PC quotation
                </Link>
              )}
              <Link href={path + '/new'} className="btn">
                <Plus size={16} />
                New {purchase ? 'purchase' : quotation ? 'quotation' : 'invoice'}
              </Link>
            </>
          )
        }
      />

      {/* Summary Cards */}
      {!record && (
        purchase ? (
          <>
            {summaryError && (
              <div className="notice" role="alert" style={{ marginBottom: '1rem' }}>
                {summaryError} <Btn secondary onClick={() => setSummaryReload((value) => value + 1)}>Retry</Btn>
              </div>
            )}
            <div className="summary-dashboard purchase-operations-summary" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
              <Card title="Amount to pay">
                <div className="body-pad">
                  <h2 style={{ color: 'var(--error, #e53935)' }}>
                    {isLive ? (summary ? money(summary.unpaidDuePaise / 100) : '…') : money(state.purchases.reduce((n, p) => n + balance(state, p), 0))}
                  </h2>
                  <p>Total remaining on supplier bills</p>
                  {isLive && summary && summary.availableAdvancePaise > 0 && <small>{money(summary.availableAdvancePaise / 100)} supplier credit available</small>}
                </div>
              </Card>
              <Card title="Overdue">
                <div className="body-pad">
                  <h2>{isLive ? (summary ? money((summary.overdueDuePaise || 0) / 100) : '…') : '—'}</h2>
                  <p>{isLive && summary ? `${summary.overdueCount || 0} supplier bill(s) past due` : 'Supplier bills past their due date'}</p>
                </div>
              </Card>
              <Card title="Paid this month">
                <div className="body-pad">
                  <h2>{isLive ? (summary ? money((summary.paymentsThisMonthPaise || 0) / 100) : '…') : '—'}</h2>
                  <p>{isLive && summary ? `${summary.paymentsThisMonthCount || 0} supplier payment(s)` : 'Payments made to suppliers'}</p>
                </div>
              </Card>
              <Card title="Stock still expected">
                <div className="body-pad">
                  <h2>{isLive ? (summary ? (summary.awaitingReceiptCount || 0) + (summary.partlyReceivedCount || 0) : '…') : state.purchases.filter((p) => p.receiptStatus === 'NotReceived' || p.receiptStatus === 'PartlyReceived').length}</h2>
                  <p>{isLive && summary ? `${summary.awaitingReceiptCount || 0} not received · ${summary.partlyReceivedCount || 0} partly received` : 'Purchases with units still pending'}</p>
                </div>
              </Card>
            </div>
          </>
        ) : quotation ? (
          <div className="summary-dashboard" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
            <Card title="Draft quotations">
              <div className="body-pad" role="button" tabIndex={0} onClick={() => setStatus('Draft')}>
                <h2>{salesSummary?.quotations?.draftCount ?? list.filter((q) => q.status === 'Draft').length}</h2>
                <p>Pending review</p>
              </div>
            </Card>
            <Card title="Shared quotations">
              <div className="body-pad" role="button" tabIndex={0} onClick={() => setStatus('Shared')}>
                <h2>{salesSummary?.quotations?.sentCount ?? list.filter((q) => q.status === 'Shared').length}</h2>
                <p>Sent to customers</p>
              </div>
            </Card>
            <Card title="Converted to invoice">
              <div className="body-pad" role="button" tabIndex={0} onClick={() => setStatus('Converted')}>
                <h2>{salesSummary?.quotations?.convertedCount ?? list.filter((q) => q.status === 'Converted').length}</h2>
                <p>Accepted and billed</p>
              </div>
            </Card>
            <Card title="Expired">
              <div className="body-pad" role="button" tabIndex={0} onClick={() => setStatus('Expired')}>
                <h2>{salesSummary?.quotations?.expiredCount ?? list.filter((q) => q.status === 'Expired').length}</h2>
                <p>Past valid-until date</p>
              </div>
            </Card>
            <Card title="Total quoted">
              <div className="body-pad">
                <h2>{money(salesSummary?.quotations?.totalQuotedPaise != null ? salesSummary.quotations.totalQuotedPaise / 100 : list.reduce((n, b) => n + (isLive && typeof (b as any).total === 'number' ? (b as any).total : roundedTotal(b)), 0))}</h2>
                <p>Pipeline estimate total</p>
              </div>
            </Card>
          </div>
        ) : (
          <div className="summary-dashboard" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
            <Card title="Draft invoices">
              <div className="body-pad" role="button" tabIndex={0} onClick={() => setStatus('Draft')}>
                <h2>{salesSummary?.invoices?.draftCount ?? list.filter((b) => b.status === 'Draft').length}</h2>
                <p>Unissued drafts</p>
              </div>
            </Card>
            <Card title="Issued invoices">
              <div className="body-pad">
                <h2>{salesSummary?.invoices?.issuedCount ?? list.filter((b) => b.status === 'Issued').length}</h2>
                <p>Active issued bills</p>
              </div>
            </Card>
            <Card title="Gross invoiced">
              <div className="body-pad">
                <h2>{money(salesSummary?.invoices?.grossTotalPaise != null ? salesSummary.invoices.grossTotalPaise / 100 : list.reduce((n, b) => n + (isLive && typeof (b as any).total === 'number' ? (b as any).total : roundedTotal(b)), 0))}</h2>
                <p>Original billed value before reversals</p>
              </div>
            </Card>
            <Card title="Payments applied">
              <div className="body-pad">
                <h2 style={{ color: 'var(--success, #2e7d32)' }}>
                  {money(salesSummary?.invoices?.paidPaise != null ? salesSummary.invoices.paidPaise / 100 : list.reduce((n, b) => n + paid(state, b.id), 0))}
                </h2>
                <p>Receipts and customer balance used</p>
              </div>
            </Card>
            <Card title="Outstanding dues">
              <div className="body-pad" role="button" tabIndex={0} onClick={() => setInvoicePaymentFilter('Unpaid')}>
                <h2 style={{ color: 'var(--error, #e53935)' }}>
                  {money(salesSummary?.invoices?.duePaise != null ? salesSummary.invoices.duePaise / 100 : list.reduce((n, b) => n + balance(state, b), 0))}
                </h2>
                <p>Pending customer collections</p>
              </div>
            </Card>
            <Card title="Available advances">
              <div className="body-pad">
                <h2>{money(salesSummary?.advances?.availablePaise != null ? salesSummary.advances.availablePaise / 100 : 0)}</h2>
                <p>Customer prepaid deposits</p>
              </div>
            </Card>
          </div>
        )
      )}

      {record ? (
        <>
          <div className="document-status-strip screen-only">
            <span>
              <Badge>{!purchase && !quotation && record.status !== 'Cancelled' ? (record as Bill).returnStatus || record.status : record.status}</Badge>
            </span>
            {purchase && (
              <>
                <span title="Order lifecycle state">Doc: <Badge>{(record as Purchase).documentStatus || 'Confirmed'}</Badge></span>
                <span title="Payable status">Bill: <Badge>{(record as Purchase).billStatus || 'Posted'}</Badge></span>
                <span title="Physical stock received">Stock: <Badge>{(record as Purchase).receiptStatus || 'Received'}</Badge></span>
              </>
            )}
            <span>
              {purchase ? 'Original bill' : 'Total'} <b>{money(!purchase && !quotation && isLive ? Number((record as any).effectiveTotal ?? roundedTotal(record)) : roundedTotal(record))}</b>
              {!purchase && !quotation && isLive && Boolean((record as any).adjustmentTotal) && <small>Original {money(roundedTotal(record))}</small>}
            </span>
            {!quotation && (
              <>
                <span>
                  {purchase ? 'Paid' : 'Money received'} <b>{money(purchase ? Number((record as any).paid || 0) : invoicePaidAmount)}</b>
                </span>
                {purchase && Number((record as any).creditedAmount || 0) > 0 && <span>Return / supplier credit <b>{money(Number((record as any).creditedAmount || 0))}</b></span>}
                <span>
                  Balance <b>{money(purchase ? Number((record as any).dueAmount || 0) : invoiceBalanceAmount)}</b>
                </span>
                <Badge>
                  {!purchase && (record as Bill).paymentStatus
                    ? (record as any).settlementLabel || ((record as Bill).paymentStatus === 'PartlyPaid' ? 'Partly paid' : (record as Bill).paymentStatus === 'Paid' && invoicePaidAmount === 0 && Number((record as any).appliedCredit || 0) > 0 ? 'Settled by credit' : (record as Bill).paymentStatus)
                    : (purchase ? Number((record as any).dueAmount || 0) : invoiceBalanceAmount) === 0
                    ? purchase && Number((record as any).creditedAmount || 0) > 0 && Number((record as any).paid || 0) < roundedTotal(record)
                      ? 'Settled with supplier credit'
                      : 'Paid'
                    : (purchase ? Number((record as any).paid || 0) : invoicePaidAmount) > 0
                      ? 'Partly paid'
                      : 'Unpaid'}
                </Badge>
              </>
            )}
          </div>

          {purchase ? (
            <div className="stack spaced">
              <div className="tabs">
                {(['Overview', 'Receipts', 'Payments', 'Returns', 'Credit notes'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={detailTab === t ? 'active' : ''}
                    onClick={() => setDetailTab(t)}
                  >
                    {t === 'Receipts' ? `Stock received (${detailData?.historyCounts?.receiptCount || 0})`
                      : t === 'Payments' ? `Payments (${detailData?.historyCounts?.allocationCount || 0})`
                      : t === 'Returns' ? `Product returns (${detailData?.historyCounts?.returnCount || 0})`
                      : t === 'Credit notes' ? `Bill reductions (${detailData?.historyCounts?.creditNoteCount || 0})`
                      : t}
                  </button>
                ))}
              </div>

              {detailTab === 'Overview' && (
                <Card title="Purchase items">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Item</th>
                          <th>Type</th>
                          <th>Ordered</th>
                          <th>Received</th><th>Returned to supplier</th>
                          <th>Rate</th>
                          <th>Serials</th>
                          <th>Total</th><th>Paid / advance applied</th><th>Credit applied</th><th>Due</th>
                        </tr>
                      </thead>
                      <tbody>
                        {record.lines.map((l: any, i: number) => (
                          <tr key={l.clientLineKey || i}>
                            <td>{l.name}</td>
                            <td><Badge>{l.lineType || 'Product'}</Badge></td>
                            <td>{l.quantityOrdered ?? l.qty}</td>
                            <td>{l.quantityReceived ?? (record.status === 'Received' ? l.qty : 0)}</td>
                            <td>{l.quantityReturned ?? 0}</td><td>{money(l.rate)}</td>
                            <td>{l.serials?.join(', ') || (l.isSerialTracked ? 'See receipt lots for serial numbers' : 'Quantity tracked — no serial selection')}</td>
                            <td>{money(l.total ?? lineTotal(l, record.inclusive).total)}</td><td>{money(l.paid ?? 0)}</td><td>{money(l.credited ?? 0)}</td><td>{money(l.due ?? 0)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="body-pad spaced">
                    <p>{record.notes || 'No printed notes.'}</p>
                    <p>Supplier reference: {(record as Purchase).reference || '—'}</p>
                    <p>Payment deadline: {dateLabel((record as Purchase).promisedPaymentDate || record.due)}</p>
                    <div className="notice">
                      <strong>Supplier bill file</strong>
                      {(record as Purchase).attachmentFileId ? (
                        <p><a className="btn secondary" href={`/api/files/${(record as Purchase).attachmentFileId}`} target="_blank" rel="noopener noreferrer">Download attached bill</a></p>
                      ) : (
                        <div className="stack">
                          <p>No supplier PDF or photo was attached to this purchase.</p>
                          <label className="btn secondary" style={{ width: 'fit-content' }}>
                            {purchaseAttachmentBusy ? 'Uploading…' : 'Attach supplier bill'}
                            <input
                              type="file"
                              hidden
                              disabled={purchaseAttachmentBusy}
                              accept="application/pdf,image/png,image/jpeg"
                              onChange={async (event) => {
                                const file = event.target.files?.[0];
                                event.target.value = '';
                                if (!file || purchaseAttachmentBusy) return;
                                setPurchaseAttachmentBusy(true);
                                try {
                                  const uploaded = await uploadFile(file);
                                  const response = await fetch(`/api/purchases/${record.id}/attachment`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({
                                      attachmentFileId: uploaded.id,
                                      expectedVersion: record.version,
                                      idempotencyKey: `purchase-attachment-${record.id}-${uploaded.id}`,
                                    }),
                                  });
                                  const data = await response.json().catch(() => ({}));
                                  if (!response.ok) throw new Error(data.error || 'Could not link the supplier bill file.');
                                  notify('Supplier bill file attached.');
                                  await refreshDetail();
                                } catch (error) {
                                  notify(error instanceof Error ? error.message : 'Could not attach the supplier bill file.');
                                } finally {
                                  setPurchaseAttachmentBusy(false);
                                }
                              }}
                            />
                          </label>
                        </div>
                      )}
                      <small>Attachments are private and opened through the company-authorized file endpoint.</small>
                    </div>
                  </div>
                </Card>
              )}

              {detailTab === 'Receipts' && (
                <Card title="Linked Stock Receipts">
                  <div className="body-pad notice" style={{ margin: 12 }}>
                    <strong>Undo receipt is for correcting a mistaken stock entry.</strong> It removes this receipt's untouched
                    stock but does not cancel the supplier bill or reduce the amount payable. To physically send goods back to
                    the supplier, use <b>Record supplier return</b> in the Returns tab.
                  </div>
                  {rcptError ? (
                    <div className="body-pad stack">
                      <p className="error">{rcptError}</p>
                      <Btn secondary onClick={loadReceipts}>Retry</Btn>
                    </div>
                  ) : (
                    <>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Receipt Number</th>
                              <th>Date</th>
                              <th>Received Lines</th>
                              <th>Status</th>
                              <th>Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(rcptList.length ? rcptList : (detailData?.receipts || [])).map((rcpt: any) => (
                              <tr key={rcpt._id || rcpt.id}>
                                <td><strong>{rcpt.receiptNumber}</strong></td>
                                <td>{dateLabel(rcpt.date || rcpt.receiptDate)}</td>
                                <td>
                                  {(rcpt.lines || []).map((l: any, idx: number) => (
                                    <div key={idx}>
                                      {l.productName || l.lineId}: {l.quantityReceived} unit(s)
                                    </div>
                                  ))}
                                </td>
                                <td>
                                  <Badge>{rcpt.isReversed ? 'Reversed' : 'Completed'}</Badge>
                                </td>
                                <td>
                                  {!rcpt.isReversed && (
                                    rcpt.canReverse ? (
                                      <Btn
                                        secondary
                                        onClick={() =>
                                          setReversalModal({
                                            open: true,
                                            type: 'receipt',
                                            id: rcpt._id || rcpt.id,
                                            title: `Undo Stock Receipt ${rcpt.receiptNumber}`,
                                          })
                                        }
                                      >
                                        <RotateCcw size={14} /> Undo receipt error
                                      </Btn>
                                    ) : (
                                      <small className="muted" title={rcpt.reverseBlockReason}>
                                        {rcpt.reverseBlockReason || 'Cannot reverse'}
                                      </small>
                                    )
                                  )}
                                </td>
                              </tr>
                            ))}
                            {!(rcptList.length || detailData?.receipts?.length) && (
                              <tr>
                                <td colSpan={5} className="muted body-pad">
                                  {rcptLoading ? 'Loading stock receipts…' : 'No stock receipt records linked to this purchase yet.'}
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      {rcptTotalPages > 1 && (
                        <div className="table-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>Page {rcptPage} of {rcptTotalPages} ({rcptTotal} receipts)</span>
                          <div style={{ display: 'flex', gap: '0.5rem' }}>
                            <Btn secondary disabled={rcptPage <= 1 || rcptLoading} onClick={() => setRcptPage((p) => p - 1)}>Previous</Btn>
                            <Btn secondary disabled={rcptPage >= rcptTotalPages || rcptLoading} onClick={() => setRcptPage((p) => p + 1)}>Next</Btn>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </Card>
              )}

              {detailTab === 'Payments' && (
                <Card title="Payments applied to this bill">
                  {allocError ? (
                    <div className="body-pad stack">
                      <p className="error">{allocError}</p>
                      <Btn secondary onClick={loadAllocations}>Retry</Btn>
                    </div>
                  ) : (
                    <>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Date</th>
                              <th>Payment / source</th>
                              <th>Paid from</th>
                              <th>Amount applied</th>
                              <th>Status</th>
                              <th>Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(allocList.length ? allocList : (detailData?.allocations || [])).map((alloc: any) => (
                              <tr key={alloc._id || alloc.id}>
                                <td>{dateLabel(alloc.date || alloc.effectiveDate || record.date)}</td>
                                <td><strong>{alloc.sourceLabel || alloc.allocationNumber || alloc._id || alloc.id}</strong><small>{alloc.sourceReference || alloc.sourceMethod || ''}</small></td>
                                <td>{alloc.sourceAccount || 'Supplier balance'}<small>{alloc.sourceMethod || ''}</small></td>
                                <td>{money((alloc.amountPaise || 0) / 100)}</td>
                                <td><Badge>{alloc.isReversed ? 'Reversed' : 'Active'}</Badge></td>
                                <td>
                                  {!alloc.isReversed && (
                                    alloc.canReverse ? (
                                      <Btn
                                        secondary
                                        onClick={() =>
                                          setReversalModal({
                                            open: true,
                                            type: 'allocation',
                                            id: alloc._id || alloc.id,
                                            title: 'Reverse Payment Allocation',
                                          })
                                        }
                                      >
                                        <RotateCcw size={14} /> Reverse allocation
                                      </Btn>
                                    ) : (
                                      <small className="muted">{alloc.reverseBlockReason || 'Locked'}</small>
                                    )
                                  )}
                                </td>
                              </tr>
                            ))}
                            {!(allocList.length || detailData?.allocations?.length) && (
                              <tr>
                                <td colSpan={6} className="muted body-pad">
                                  {allocLoading ? 'Loading payments…' : 'No payment or supplier balance has been applied to this bill.'}
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      {allocTotalPages > 1 && (
                        <div className="table-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>Page {allocPage} of {allocTotalPages} ({allocTotal} allocations)</span>
                          <div style={{ display: 'flex', gap: '0.5rem' }}>
                            <Btn secondary disabled={allocPage <= 1 || allocLoading} onClick={() => setAllocPage((p) => p - 1)}>Previous</Btn>
                            <Btn secondary disabled={allocPage >= allocTotalPages || allocLoading} onClick={() => setAllocPage((p) => p + 1)}>Next</Btn>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </Card>
              )}

              {detailTab === 'Returns' && (
                <Card title="Products returned to supplier">
                  <div className="body-pad" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
                    <p className="muted" style={{ margin: 0 }}>Returning products removes stock. Confirm the supplier bill reduction afterward to reduce the amount payable.</p>
                    <Link className="btn secondary" href={`/suppliers/${(record as Purchase).supplierId}?tab=Returns&purchase=${id}`}>Return products</Link>
                  </div>
                  {retError ? (
                    <div className="body-pad stack">
                      <p className="error">{retError}</p>
                      <Btn secondary onClick={loadReturns}>Retry</Btn>
                    </div>
                  ) : (
                    <>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Return ID</th>
                              <th>Date</th>
                              <th>Reason</th>
                              <th>Items</th>
                              <th>Expected reduction</th>
                              <th>Bill status</th>
                              <th>Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(retList.length ? retList : (detailData?.returns || [])).map((ret: any) => (
                              <tr key={ret._id || ret.id}>
                                <td>{ret.returnNumber || ret._id || ret.id}</td>
                                <td>{dateLabel(ret.date)}</td>
                                <td>{ret.reason}</td>
                                <td>
                                  {ret.productName || detailData?.purchase?.lines?.find((line: any) => line.lineId === ret.purchaseLineId)?.productSnapshot?.name || ret.productId || 'Product'}: {ret.quantity || 0} unit(s)
                                  {ret.serials?.length > 0 && <div className="muted">Serials: {ret.serials.join(', ')}</div>}
                                </td>
                                <td>{money(((ret.totalReturnCreditPaise ?? ret.estimatedCreditPaise) || 0) / 100)}</td>
                                <td><Badge>{ret.isReversed ? 'Return cancelled' : ret.status === 'PendingCreditAcceptance' ? 'Waiting for supplier confirmation' : ret.status === 'CreditAccepted' ? 'Bill reduced' : ret.status || 'Recorded'}</Badge></td>
                                <td>
                                  {!ret.isReversed && ret.status === 'PendingCreditAcceptance' && <Link className="btn secondary" href={`/suppliers/${(record as Purchase).supplierId}?tab=Returns`}>Confirm bill reduction</Link>}
                                  {!ret.isReversed && (
                                    ret.canReverse ? (
                                      <Btn
                                        secondary
                                        onClick={() =>
                                          setReversalModal({
                                            open: true,
                                            type: 'return',
                                            id: ret._id || ret.id,
                                            title: `Reverse Return ${ret.returnNumber || ret.id}`,
                                          })
                                        }
                                      >
                                        <RotateCcw size={14} /> Reverse return
                                      </Btn>
                                    ) : (
                                      <small className="muted">{ret.reverseBlockReason || 'Cannot reverse'}</small>
                                    )
                                  )}
                                </td>
                              </tr>
                            ))}
                            {!(retList.length || detailData?.returns?.length) && (
                              <tr>
                                  <td colSpan={7} className="muted body-pad">
                                  {retLoading ? 'Loading returns…' : 'No returns linked to this purchase.'}
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      {retTotalPages > 1 && (
                        <div className="table-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>Page {retPage} of {retTotalPages} ({retTotal} returns)</span>
                          <div style={{ display: 'flex', gap: '0.5rem' }}>
                            <Btn secondary disabled={retPage <= 1 || retLoading} onClick={() => setRetPage((p) => p - 1)}>Previous</Btn>
                            <Btn secondary disabled={retPage >= retTotalPages || retLoading} onClick={() => setRetPage((p) => p + 1)}>Next</Btn>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </Card>
              )}
              {detailTab === 'Credit notes' && (
                <Card title="Confirmed bill reductions">
                  {cnError ? (
                    <div className="body-pad stack">
                      <p className="error">{cnError}</p>
                      <Btn secondary onClick={loadCreditNotes}>Retry</Btn>
                    </div>
                  ) : (
                    <>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Reference</th>
                              <th>Date</th>
                              <th>Return</th>
                              <th>Amount</th>
                              <th>Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(cnList.length ? cnList : (detailData?.creditNotes || [])).map((note: any) => (
                              <tr key={note._id || note.id}>
                                <td>{note.creditNoteNumber || note.supplierCreditNoteNumber || note._id}</td>
                                <td>{dateLabel(note.date)}</td>
                                <td>{note.returnNumber || note.returnId || 'Standalone'}</td>
                                <td>{money((note.acceptedCreditPaise ?? note.totalCreditPaise ?? note.amountPaise ?? 0) / 100)}</td>
                                <td><Badge>{note.isReversed ? 'Reversed' : 'Accepted'}</Badge></td>
                              </tr>
                            ))}
                            {!(cnList.length || detailData?.creditNotes?.length) && (
                              <tr>
                                <td colSpan={5} className="muted body-pad">
                                  {cnLoading ? 'Loading bill reductions…' : 'No supplier bill reduction has been confirmed for this purchase.'}
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      {cnTotalPages > 1 && (
                        <div className="table-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>Page {cnPage} of {cnTotalPages} ({cnTotal} credit notes)</span>
                          <div style={{ display: 'flex', gap: '0.5rem' }}>
                            <Btn secondary disabled={cnPage <= 1 || cnLoading} onClick={() => setCnPage((p) => p - 1)}>Previous</Btn>
                            <Btn secondary disabled={cnPage >= cnTotalPages || cnLoading} onClick={() => setCnPage((p) => p + 1)}>Next</Btn>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </Card>
              )}
            </div>
          ) : (
            <div ref={invoicePreviewRef}>
              <InvoicePaper bill={record as Bill} />
            </div>
          )}

          <div className="detail-grid spaced screen-only">
            {!purchase && <Card title={quotation ? 'Quotation actions' : 'Payment history'}>
              {quotation ? (
                <div className="body-pad actions">
                  <Link className="btn secondary" href={`/quotations/new?from=${record.id}`}>
                    Duplicate quotation
                  </Link>
                  <Link
                    className="btn secondary"
                    href={`/communication?customer=${(record as Bill).customerId}`}
                  >
                    Preview message
                  </Link>
                  {!['Converted', 'Cancelled'].includes(record.status) && (
                    <Btn secondary onClick={() => setCancel(true)}>
                      Cancel quotation
                    </Btn>
                  )}
                </div>
              ) : (
                <>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Account</th>
                          <th>Purpose</th>
                          <th>Amount</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {invoicePaymentRows.map((p: any) => (
                            <tr key={p.id}>
                              <td>{p.date}</td>
                              <td>{p.account}</td>
                              <td>{p.purpose}</td>
                              <td>{money(p.amount)}</td>
                              <td>{isLive && p.receipt && <ReceiptAccountEditor receipt={p.receipt} onSaved={refreshDetail} />}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                  {!invoicePaymentRows.length && (
                    <Empty
                      title="No payments recorded"
                      text="Record the payment when money is actually received or paid."
                    />
                  )}
                </>
              )}
            </Card>}

            <Card title="Related actions">
              <div className="body-pad stack">
                {quotation && (detailData?.raw?.sourceEnquiryId || (record as Bill).enquiryId) && <Link className="btn secondary" href={'/enquiries?enquiry=' + (detailData?.raw?.sourceEnquiryId || (record as Bill).enquiryId)}>View source enquiry <ArrowUpRight size={15} /></Link>}
                {!purchase && !quotation && (
                  <>
                    {(detailData?.raw?.serviceJobId || (record as Bill).jobId) && <Link className="btn secondary" href={'/services/' + (detailData?.raw?.serviceJobId || (record as Bill).jobId)}>View source service job <ArrowUpRight size={15} /></Link>}
                    <h3>Supplier payment reference</h3>
                    <SupplyReference bill={record as Bill} state={state} />
                  </>
                )}
                {!purchase && !quotation && (
                  <Link className="text-link" href="/warranty">
                    Add coverage, photos or manage warranty
                  </Link>
                )}
                <Link
                  className="text-link"
                  href={`${purchase ? '/suppliers' : '/customers'}/${customer?.id}`}
                >
                  Open {purchase ? 'supplier' : 'customer'} profile <ArrowUpRight size={15} />
                </Link>
                {!quotation && (
                  <Link className="text-link" href={purchase ? `/suppliers/${(record as Purchase).supplierId}?tab=Returns&purchase=${record.id}` : `/returns?reference=${record.id}`}>
                    Record {purchase ? 'supplier' : 'customer'} return <ArrowUpRight size={15} />
                  </Link>
                )}
              </div>
            </Card>
          </div>
        </>
      ) : (
        <Card className={purchase ? 'purchase-list-card' : ''}>
          <div className="toolbar" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
            <SearchBox value={q} onChange={setQ} placeholder="Search document or customer…" />

            {purchase ? (
              <>
                <select
                  aria-label="Document status"
                  value={docStatusFilter}
                  onChange={(e) => setDocStatusFilter(e.target.value)}
                >
                  <option value="All">All purchases</option>
                  <option value="Draft">Draft purchases</option>
                  <option value="Confirmed">Confirmed purchases</option>
                  <option value="Cancelled">Cancelled</option>
                </select>

                <select
                  aria-label="Bill status"
                  value={billStatusFilter}
                  onChange={(e) => setBillStatusFilter(e.target.value)}
                >
                  <option value="All">Any supplier bill status</option>
                  <option value="NotPosted">Bill not recorded</option>
                  <option value="Posted">Bill recorded</option>
                </select>

                <select
                  aria-label="Receipt status"
                  value={receiptStatusFilter}
                  onChange={(e) => setReceiptStatusFilter(e.target.value)}
                >
                  <option value="All">Any stock status</option>
                  <option value="NotReceived">Stock not received</option>
                  <option value="PartlyReceived">Stock partly received</option>
                  <option value="Received">Stock received</option>
                  <option value="ClosedPartlyReceived">Receipt closed early</option>
                </select>

                <select
                  aria-label="Payment status"
                  value={paymentStatusFilter}
                  onChange={(e) => setPaymentStatusFilter(e.target.value)}
                >
                  <option value="All">Any payment status</option>
                  <option value="Unpaid">Payment due</option>
                  <option value="PartlyPaid">Partly paid</option>
                  <option value="Paid">Paid</option>
                </select>
              </>
            ) : (
              <select
                aria-label="Document status"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                <option value="All">All statuses</option>
                {(quotation
                  ? ['Draft', 'Shared', 'Converted', 'Expired', 'Cancelled']
                  : ['Draft', 'Issued', 'Cancelled']
                ).map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            )}

            {!purchase && !quotation && (
              <>
                <select aria-label="Payment status filter" value={invoicePaymentFilter} onChange={(e) => setInvoicePaymentFilter(e.target.value)}>
                  <option value="All">All payments</option>
                  <option value="Unpaid">Unpaid</option>
                  <option value="PartlyPaid">Partly paid</option>
                  <option value="Paid">Paid</option>
                </select>
                <select aria-label="Business category filter" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
                  <option>All categories</option>
                  <option>New goods</option>
                  <option>Used goods</option>
                  <option>Service</option>
                </select>
                <select aria-label="GST supply filter" value={invoiceTaxFilter} onChange={(e) => setInvoiceTaxFilter(e.target.value)}>
                  <option value="All">All GST supplies</option>
                  <option value="Intra-state">Within state · CGST + SGST</option>
                  <option value="Inter-state">Interstate · IGST</option>
                </select>
                <div className="filter-presets" aria-label="Invoice period presets">
                  {[
                    ['1D', 0], ['7D', 6], ['30D', 29],
                  ].map(([label, days]) => (
                    <button key={String(label)} type="button" className="period-chip" onClick={() => {
                      const end = new Date(`${businessDate()}T12:00:00Z`);
                      const start = new Date(end);
                      start.setUTCDate(start.getUTCDate() - Number(days));
                      setInvoiceDateFrom(start.toISOString().slice(0, 10));
                      setInvoiceDateTo(businessDate());
                    }}>{label}</button>
                  ))}
                  <button type="button" className="period-chip" onClick={() => {
                    setInvoiceDateFrom(businessDate().slice(0, 8) + '01');
                    setInvoiceDateTo(businessDate());
                  }}>This month</button>
                </div>
                <input aria-label="Invoice date from" type="date" value={invoiceDateFrom} max={invoiceDateTo || undefined} onChange={(e) => setInvoiceDateFrom(e.target.value)} />
                <input aria-label="Invoice date to" type="date" value={invoiceDateTo} min={invoiceDateFrom || undefined} onChange={(e) => setInvoiceDateTo(e.target.value)} />
                {(invoiceDateFrom || invoiceDateTo) && <button type="button" className="link-button" onClick={() => { setInvoiceDateFrom(''); setInvoiceDateTo(''); }}>Clear period</button>}
              </>
            )}

            {(purchase || quotation) && <input aria-label="Document date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />}
            {(purchase || quotation) && date && (
              <button type="button" className="link-button" onClick={() => setDate('')}>
                Clear date
              </button>
            )}
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Document</th>
                  <th>{purchase ? 'Supplier' : 'Customer'}</th>
                  <th>Date</th>
                  <th>{purchase ? 'Original bill' : 'Total'}</th>
                  {!quotation && <th>{purchase ? 'Remaining' : 'Balance due'}</th>}
                  <th>{purchase ? 'Progress' : 'Status'}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((b) => (
                  <tr key={b.id} data-record-href={path + '/' + b.id}>
                    <td>
                      <Link className="record-link" href={path + '/' + b.id}>
                        {purchase
                          ? ((b as Purchase).purchaseNumber || b.id)
                          : quotation
                            ? ((b as any).quotationNumber || b.id)
                            : ((b as any).invoiceNumber || b.id)}
                      </Link>
                      <small>
                        {purchase
                          ? ((b as Purchase).reference ? `Supplier bill: ${(b as Purchase).reference}` : 'Supplier bill not recorded')
                          : (b as Bill).kind + ' · ' + (b as Bill).category}
                      </small>
                    </td>
                    <td>
                      {purchase
                        ? (b as any).supplierSnapshot?.name || state.suppliers.find((c) => c.id === (b as Purchase).supplierId)?.name
                        : (b as any).customerSnapshot?.name || (b as any).customerName || state.customers.find((c) => c.id === (b as Bill).customerId)?.name || 'Walk-in customer'}
                    </td>
                    <td>{dateLabel(b.date)}</td>
                    <td className="amount">
                      {money(purchase && isLive ? (b as Purchase).total || 0 : isLive && !quotation && (b as any).effectiveTotal != null ? (b as any).effectiveTotal : isLive && (b as any).total != null ? (b as any).total : roundedTotal(b))}
                      {!purchase && !quotation && !!(b as Bill).returnedAmount && <small>Returned {money((b as Bill).returnedAmount!)}</small>}
                    </td>
                    {!quotation && <td>{money(purchase && isLive ? (b as Purchase).dueAmount || 0 : isLive && (b as any).dueAmount != null ? (b as any).dueAmount : balance(state, b))}</td>}
                    <td>
                      {purchase ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', alignItems: 'flex-start' }}>
                          <Badge>{
                            (b as Purchase).documentStatus === 'Draft' ? 'Draft' :
                            (b as Purchase).documentStatus === 'Cancelled' ? 'Cancelled' :
                            (b as Purchase).billStatus === 'NotPosted' ? 'Bill not recorded' :
                            (b as Purchase).receiptStatus === 'NotReceived' ? 'Waiting for stock' :
                            (b as Purchase).receiptStatus === 'PartlyReceived' ? 'Stock partly received' :
                            ((b as Purchase).billStatus === 'FullyCredited') ? 'Settled by supplier credit' :
                            ((b as Purchase).billStatus === 'Credited') ? 'Bill reduced by supplier credit' :
                            ((b as Purchase).paymentStatus || ((b as Purchase).dueAmount === 0 || balance(state, b) === 0 ? 'Paid' : ((b as any).paidAmount || paid(state, b.id)) > 0 ? 'PartlyPaid' : 'Unpaid')) === 'PartlyPaid' ? 'Partly paid' :
                            ((b as Purchase).paymentStatus || ((b as Purchase).dueAmount === 0 || balance(state, b) === 0 ? 'Paid' : 'Unpaid')) === 'Paid' ? 'Paid' : 'Payment due'
                          }</Badge>
                          {(b as Purchase).receiptStatus === 'Received' && <small>Stock received</small>}
                        </div>
                      ) : (
                        <Badge>
                          {quotation
                            ? b.status
                            : b.status === 'Draft'
                              ? 'Draft'
                              : b.status === 'Cancelled' ? 'Cancelled'
                              : (b as Bill).returnStatus || (isLive && b.paymentStatus ? ((b as any).settlementLabel || (b.paymentStatus === 'PartlyPaid' ? 'Partly paid' : b.paymentStatus))
                              : (isLive && (b as any).dueAmount != null ? (b as any).dueAmount === 0 : balance(state, b) === 0)
                                ? 'Paid'
                                : (isLive && (b as any).paidAmount != null ? (b as any).paidAmount > 0 : paid(state, b.id) > 0)
                                  ? 'Partly paid'
                                  : 'Unpaid')}
                        </Badge>
                      )}
                    </td>
                    <td>
                      <Link className="text-link" href={path + '/' + b.id}>
                        View <ArrowUpRight size={15} />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {!list.length && (
            (purchase && purchaseListLoading) || (quotation && quotationListLoading) || (!purchase && !quotation && invoiceListLoading)
              ? <LoadingSkeleton compact label="Loading live records…" />
              : <Empty title="No matching records" text="No records match the selected filters." />
          )}
          <div className="table-footer">
            {purchase && isLive && purchasePageData ? (
              <>
                <span>{purchasePageData.total} matching records · Page {purchasePage} of {purchasePageData.totalPages}</span>
                <div className="actions">
                  <Btn secondary disabled={purchasePage <= 1 || purchaseListLoading} onClick={() => setPurchasePage(p => p - 1)}>Previous</Btn>
                  <Btn secondary disabled={purchasePage >= purchasePageData.totalPages || purchaseListLoading} onClick={() => setPurchasePage(p => p + 1)}>Next</Btn>
                </div>
              </>
            ) : quotation && isLive && quotationPageData ? (
              <>
                <span>{quotationPageData.total} matching quotations · Page {quotationPage} of {quotationPageData.totalPages}</span>
                <div className="actions">
                  <Btn secondary disabled={quotationPage <= 1 || quotationListLoading} onClick={() => setQuotationPage(p => p - 1)}>Previous</Btn>
                  <Btn secondary disabled={quotationPage >= quotationPageData.totalPages || quotationListLoading} onClick={() => setQuotationPage(p => p + 1)}>Next</Btn>
                </div>
              </>
            ) : !purchase && !quotation && isLive && invoicePageData ? (
              <>
                <span>{invoicePageData.total} matching invoices · Page {invoicePage} of {invoicePageData.totalPages}</span>
                <div className="actions">
                  <Btn secondary disabled={invoicePage <= 1 || invoiceListLoading} onClick={() => setInvoicePage(p => p - 1)}>Previous</Btn>
                  <Btn secondary disabled={invoicePage >= invoicePageData.totalPages || invoiceListLoading} onClick={() => setInvoicePage(p => p + 1)}>Next</Btn>
                </div>
              </>
            ) : (
              <span>{list.length} records · All matching records shown</span>
            )}
          </div>
        </Card>
      )}

      {/* Reversal Reason Modal */}
      {reversalModal.open && (
        <Modal title={reversalModal.title} onClose={() => setReversalModal((m) => ({ ...m, open: false }))}>
          <form onSubmit={handleExecuteReversal}>
            <div className="form-body">
              <p>
                {reversalModal.type === 'receipt'
                  ? 'This only undoes an incorrect stock receipt. The supplier bill and amount payable remain unchanged. It is allowed only while every received unit is untouched. Use a supplier return for goods physically sent back.'
                  : reversalModal.type === 'return'
                    ? 'This cancels the recorded supplier return and restores its stock. It is blocked after the linked supplier credit has downstream use.'
                    : 'Reversal restores the prior accounting state. A clear reason is required for the audit log.'}
              </p>
              <Field label="Reason for reversal *">
                <input
                  required
                  autoFocus
                  placeholder="e.g. Wrong items scanned, data entry error..."
                  value={reversalReason}
                  onChange={(e) => setReversalReason(e.target.value)}
                />
              </Field>
            </div>
            <div className="form-actions">
              <Btn secondary onClick={() => setReversalModal((m) => ({ ...m, open: false }))}>
                Cancel
              </Btn>
              <Btn danger type="submit" disabled={reversalBusy}>
                {reversalBusy ? 'Reversing…' : 'Confirm reversal'}
              </Btn>
            </div>
          </form>
        </Modal>
      )}

      {print && record && !purchase && (
        <PrintDialog bills={[record as Bill]} onClose={() => setPrint(false)} />
      )}
      {batchPrintBills.length > 0 && (
        <PrintDialog bills={batchPrintBills} onClose={() => setBatchPrintBills([])} />
      )}

      {payment && record && (
        purchase ? (
          <SupplierSettlement
            supplierId={(record as Purchase).supplierId}
            defaultPurchaseId={(record as Purchase).id}
            onClose={() => {
              setPayment(false);
              refreshDetail();
            }}
          />
        ) : (
          <PaymentDialog record={record} onClose={() => setPayment(false)} />
        )
      )}

      {cancel && record && (
        <Modal title="Cancel quotation?" onClose={() => setCancel(false)}>
          <div className="form-body">
            <p>
              The quotation will remain in history as cancelled. No stock or payments are affected.
            </p>
          </div>
          <div className="form-actions">
            <Btn secondary onClick={() => setCancel(false)}>
              Keep quotation
            </Btn>
            <Btn
              danger
              onClick={() => {
                setState((s) => ({
                  ...s,
                  bills: s.bills.map((b) => (b.id === id ? { ...b, status: 'Cancelled' } : b)),
                }));
                setCancel(false);
                notify('Quotation cancelled.');
              }}
            >
              Cancel quotation
            </Btn>
          </div>
        </Modal>
      )}

      {/* Live Sales Phase 4 Lifecycle Modals */}
      {issueModalOpen && issueTargetDraft && (
        <IssueInvoiceModal
          isOpen={issueModalOpen}
          draft={issueTargetDraft}
          onClose={() => {
            setIssueModalOpen(false);
            setIssueTargetDraft(null);
          }}
          onIssued={(issuedInvoice: any) => {
            setIssueModalOpen(false);
            setIssueTargetDraft(null);
            refreshDetail();
          }}
        />
      )}

      {receiptModalOpen && receiptTargetInvoice && (
        <CustomerReceiptModal
          isOpen={receiptModalOpen}
          invoice={receiptTargetInvoice}
          onClose={() => {
            setReceiptModalOpen(false);
            setReceiptTargetInvoice(null);
          }}
          onSuccess={() => {
            setReceiptModalOpen(false);
            setReceiptTargetInvoice(null);
            notify('Payment received and settled.');
            refreshDetail();
          }}
        />
      )}

      {quoteCancelOpen && record && (
        <QuotationCancelModal
          isOpen={quoteCancelOpen}
          quotationId={record.id}
          version={detailData?.raw?.version || 1}
          onClose={() => setQuoteCancelOpen(false)}
          onSuccess={() => {
            setQuoteCancelOpen(false);
            notify('Quotation cancelled.');
            refreshDetail();
          }}
        />
      )}

      {quoteReopenOpen && record && (
        <QuotationReopenModal
          isOpen={quoteReopenOpen}
          quotationId={record.id}
          version={detailData?.raw?.version || 1}
          onClose={() => setQuoteReopenOpen(false)}
          onSuccess={() => {
            setQuoteReopenOpen(false);
            notify('Quotation reopened to Draft.');
            refreshDetail();
          }}
        />
      )}

      {invCancelOpen && record && (
        <InvoiceCancelModal
          isOpen={invCancelOpen}
          invoiceId={record.id}
          version={detailData?.raw?.version || 1}
          onClose={() => setInvCancelOpen(false)}
          onSuccess={() => {
            setInvCancelOpen(false);
            notify('Invoice draft discarded.');
            router.push('/sales');
          }}
        />
      )}
    </div>
  );
}
