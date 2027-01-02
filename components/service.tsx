'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import {businessDate} from '@/lib/business-date';
import {LoadingSkeleton} from './loading-skeleton';
import {useState, useEffect, useCallback, useRef} from 'react';
import Link from '@/components/workspace-navigation';
import {useRouter, useSearchParams} from '@/components/workspace-navigation';
import {Plus, Pencil, ArrowLeft, ArrowUpRight, FileText, RotateCcw, UserPlus} from 'lucide-react';
import {Job, uid, money, dateLabel, available, balance} from '@/lib/domain';
import {consumePart} from '@/lib/operations';
import {uploadFile} from '@/lib/upload';
import {useStore} from './store';
import {PageHead, Card, Btn, Field, Modal, SearchBox, Badge, Empty} from './ui';
import {PaymentDialog} from './payments';
import {CustomerReceiptModal} from './sales-modals';
import {CustomerSelector} from './customer-selector';
import ServicePhotos from './service-photos';
import {mapInvoiceFromApi} from '@/lib/mappers';
import {PersonForm} from './person-form';

const ACCESSORY_OPTIONS = [
  'Power adapter',
  'Power cable',
  'Laptop bag',
  'Mouse',
  'Keyboard',
  'Battery',
  'RAM',
  'HDD',
  'SSD',
  'DVD drive',
] as const;

function splitAccessories(value: unknown) {
  const entries = String(value || '').split(/[,\n]/).map((entry) => entry.trim()).filter(Boolean);
  const selected = ACCESSORY_OPTIONS.filter((option) =>
    entries.some((entry) => entry.toLowerCase() === option.toLowerCase()),
  );
  const notes = entries.filter((entry) =>
    !ACCESSORY_OPTIONS.some((option) => option.toLowerCase() === entry.toLowerCase()),
  ).join(', ');
  return {selected, notes};
}

export const jobStatuses = [
  'Received',
  'Diagnosing',
  'EstimatePending',
  'EstimateApproved',
  'WorkInProgress',
  'WaitingForParts',
  'ReadyForDelivery',
  'Delivered',
  'Unrepaired',
  'Cancelled',
];

export function normalizeStatus(s?: string) {
  if (!s) return '';
  const lower = s.toLowerCase().replace(/[\s_-]/g, '');
  if (lower === 'readyforcollection' || lower === 'readyfordelivery') return 'ReadyForDelivery';
  if (lower === 'diagnosis' || lower === 'diagnosing') return 'Diagnosing';
  if (lower === 'awaitingapproval' || lower === 'estimatepending') return 'EstimatePending';
  if (lower === 'estimateapproved' || lower === 'approved') return 'EstimateApproved';
  if (lower === 'estimaterejected' || lower === 'rejected') return 'EstimateRejected';
  if (lower === 'workinprogress' || lower === 'inprogress') return 'WorkInProgress';
  if (lower === 'waitingforparts') return 'WaitingForParts';
  if (lower === 'delivered' || lower === 'completed') return 'Delivered';
  if (lower === 'unrepaired') return 'Unrepaired';
  if (lower === 'cancelled') return 'Cancelled';
  if (lower === 'received') return 'Received';
  return s;
}

export function statusLabel(status?: string) {
  const labels: Record<string, string> = {
    Received: 'Received',
    Diagnosing: 'Diagnosing',
    EstimatePending: 'Estimate pending',
    EstimateApproved: 'Estimate approved',
    EstimateRejected: 'Estimate rejected',
    WorkInProgress: 'Work in progress',
    WaitingForParts: 'Waiting for parts',
    ReadyForDelivery: 'Ready for delivery',
    Delivered: 'Delivered',
    Unrepaired: 'Unrepaired',
    Cancelled: 'Cancelled',
  };
  return labels[normalizeStatus(status)] || status || 'Unknown';
}

export function JobForm({
  existing,
  onClose,
  onSuccess,
}: {
  existing?: any;
  onClose: () => void;
  onSuccess?: () => void;
}) {
  const {state, notify, isLive} = useStore();
  const router = useRouter();

  const [customerId, setCustomerId] = useState(existing?.customerId || '');
  const [deviceType, setDeviceType] = useState(existing?.device?.type || existing?.deviceType || 'Laptop');
  const [brand, setBrand] = useState(existing?.device?.brand || existing?.brand || '');
  const [model, setModel] = useState(
    existing?.device?.model || existing?.model || (typeof existing?.device === 'string' ? existing.device : '')
  );
  const [serial, setSerial] = useState(existing?.device?.serialNumber || existing?.serial || '');
  const [problem, setProblem] = useState(existing?.reportedProblem || existing?.problem || '');
  const [condition, setCondition] = useState(existing?.device?.conditionNotes || existing?.condition || '');
  const initialAccessories = splitAccessories(
    existing?.device?.accessories ||
      (Array.isArray(existing?.accessories) ? existing.accessories.join(', ') : existing?.accessories || ''),
  );
  const [selectedAccessories, setSelectedAccessories] = useState<string[]>(initialAccessories.selected);
  const [accessoryNotes, setAccessoryNotes] = useState(initialAccessories.notes);
  const [estimate, setEstimate] = useState(
    existing?.estimate?.estimatedCostPaise !== undefined
      ? (existing.estimate.estimatedCostPaise / 100).toString()
      : existing?.estimate !== undefined
      ? existing.estimate.toString()
      : '0'
  );
  const [status, setStatus] = useState(existing?.status || 'Received');
  const [notes, setNotes] = useState(existing?.diagnosticNotes || existing?.work || '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [photoIds, setPhotoIds] = useState<string[]>(existing?.device?.photos || []);
  const [uploading, setUploading] = useState(false);
  const [customerModal, setCustomerModal] = useState(false);
  const [intakeKey] = useState(() => uid('INTAKE'));

  const accessories = [...selectedAccessories, accessoryNotes.trim()].filter(Boolean).join(', ');
  const finished = Boolean(existing && ['Delivered', 'Cancelled', 'Unrepaired'].includes(normalizeStatus(existing.status)));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (finished) {notify('This service job is finished and cannot be edited.'); return;}
    if (uploading) { notify('Wait for photo uploads to finish.'); return; }
    if (!customerId) {
      notify('Select a customer.');
      return;
    }
    if (!brand.trim() || !model.trim()) {
      notify('Enter device brand and model.');
      return;
    }
    if (!problem.trim()) {
      notify('Describe the reported problem.');
      return;
    }
    const estimatedCostPaise = Math.round(Number(estimate || '0') * 100);
    if (!Number.isSafeInteger(estimatedCostPaise) || estimatedCostPaise < 0) {notify('Enter a valid non-negative estimate.'); return;}

    if (!isLive) {
      if (existing) {
        state.jobs = state.jobs.map(x =>
          x.id === (existing._id || existing.id)
            ? {
                ...x,
                brand: brand.trim(), model: model.trim(), serial: serial.trim(), deviceType, condition: condition.trim(), device: `${brand} ${model}`.trim(),
                status,
                problem,
                reportedProblem: problem,
                work: notes,
                diagnosticNotes: notes,
                accessories: accessories ? accessories.split(',').map((a) => a.trim()).filter(Boolean) : [],
                estimate: parseFloat(estimate || '0'),
              }
            : x
        );
        notify('Service job updated.');
      } else {
        const newJobId = `JOB-${Math.floor(100 + Math.random() * 900)}`;
        const newJob: any = {
          id: newJobId,
          customerId,
          date: businessDate(),brand: brand.trim(), model: model.trim(), deviceType, device: `${brand} ${model}`.trim(),
          serial: serial.trim(),
          problem: problem.trim(),
          reportedProblem: problem.trim(),
          accessories: accessories.split(',').map((a: string) => a.trim()).filter(Boolean),
          condition: condition.trim(),
          estimate: parseFloat(estimate || '0'),
          final: 0,
          status: 'Received',
          outcome: 'Pending',
          work: '',
          delivery: '',
          parts: [],
          photos: photoIds,
        };
        state.jobs = [newJob, ...state.jobs];
        notify('Service job intake saved.');
      }
      if (onSuccess) onSuccess();
      onClose();
      return;
    }

    setIsSubmitting(true);
    try {
      if (existing) {
        // Update existing job
        const res = await fetch(`/api/services/${existing._id || existing.id}`, {
          method: 'PATCH',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            status,
            diagnosticNotes: notes,
            notes,
            accessories,
            deviceType,
            model: model.trim(),
            serialNumber: serial.trim(),
            conditionNotes: condition.trim(),
            reportedProblem: problem.trim(),
            estimatedCostPaise,
            ...(brand.trim() ? {brand: brand.trim()} : {}),
            expectedVersion: existing.version ?? 1,
            photos: photoIds,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to update job.');
        notify('Service job updated successfully.');
      } else {
        // Create new job
        const idempotencyKey = intakeKey;
        const res = await fetch('/api/services', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            customerId,
            device: {
              type: deviceType,
              brand: brand.trim(),
              model: model.trim(),
              serialNumber: serial.trim(),
              accessories,
              conditionNotes: condition.trim(),
              photos: photoIds,
            },
            reportedProblem: problem.trim(),
            initialEstimatePaise: estimatedCostPaise,
            idempotencyKey,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to create job.');
        notify('Service job created successfully.');
        if (onSuccess) onSuccess();
        onClose();
        router.push(`/services/${data._id}`);
        return;
      }

      if (onSuccess) onSuccess();
      onClose();
    } catch (err: any) {
      notify(err.message || 'Error saving service job.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal title={existing ? 'Update Service Job' : 'New Service Intake'} onClose={onClose} wide>
      <form onSubmit={handleSubmit}>
        {existing && <p className="body-pad">Edit device details and the current estimate before the job is finished. Changes are saved in its history. {existing.invoiceId ? 'An issued invoice keeps its original details and amount; use Correct invoice to change the bill.' : 'The estimate does not record a payment.'}</p>}
        <input type="hidden" data-unsaved-value name="service-photos" value={JSON.stringify(photoIds)} readOnly />
        <div className="form-body">
          <div className="form-grid">
            <Field label="Customer *">
              <div className="inline-field-action">
                <CustomerSelector value={customerId} onChange={setCustomerId} disabled={Boolean(existing)}
                  selected={existing?.customerSnapshot ? {id: existing.customerId, ...existing.customerSnapshot} : undefined} />
                {!existing && (
                  <Btn secondary onClick={() => setCustomerModal(true)}>
                    <UserPlus size={15} /> New customer
                  </Btn>
                )}
              </div>
            </Field>

            <Field label="Device Category">
              <select value={deviceType} onChange={e => setDeviceType(e.target.value)}>
                <option value="Laptop">Laptop</option>
                <option value="Desktop">Desktop / Tower</option>
                <option value="Printer">Printer</option>
                <option value="Monitor">Monitor</option>
                <option value="UPS">UPS / Inverter</option>
                <option value="Component">Internal Component</option>
                <option value="Other">Other Device</option>
              </select>
            </Field>

            <Field label={existing ? 'Brand' : 'Brand *'}>
              <input
                required maxLength={50}
                value={brand}
                onChange={e => setBrand(e.target.value)}
                placeholder="e.g. Dell, HP, Lenovo"
              />
            </Field>

            <Field label="Model *">
              <input
                required maxLength={50}
                value={model}
                onChange={e => setModel(e.target.value)}
                placeholder="e.g. Latitude 3420, Inspiron 15"
              />
            </Field>

            <Field label="Device Serial / Service Tag">
              <input
                value={serial}
                onChange={e => setSerial(e.target.value)}
                placeholder="Printed serial or tag"
              />
            </Field>

            <div className="service-number-note">
              <strong>Shop service S.No.</strong>
              <span>{existing?.jobNumber || 'Generated automatically after saving this intake'}</span>
              <small>Write this number on the physical service label. Keep the manufacturer serial in the field above.</small>
            </div>

            <Field label={existing ? 'Current Estimate (₹)' : 'Initial Estimate (₹)'}>
              <input
                type="number"
                min="0"
                step="0.01"
                value={estimate}
                onChange={e => setEstimate(e.target.value)}
              />
            </Field>

            <div className="full">
              <Field label="Reported Problem *">
                <textarea
                  required
                  rows={2}
                  value={problem}
                  onChange={e => setProblem(e.target.value)}
                  placeholder="e.g. No display, liquid spill, slow booting, fan noise…"
                />
              </Field>
            </div>

            <div className="full">
              <Field label="Physical Condition at Intake">
                <textarea
                  rows={2}
                  value={condition}
                  onChange={e => setCondition(e.target.value)}
                  placeholder="Scratches on lid, dent on hinge, missing rubber feet…"
                />
              </Field>
            </div>

            <div className="full">
              <Field label="Accessories Received">
                <div className="accessory-picker">
                  {ACCESSORY_OPTIONS.map((option) => (
                    <label key={option}>
                      <input
                        type="checkbox"
                        checked={selectedAccessories.includes(option)}
                        onChange={(event) => setSelectedAccessories((current) =>
                          event.target.checked
                            ? [...current, option]
                            : current.filter((item) => item !== option),
                        )}
                      />
                      <span>{option}</span>
                    </label>
                  ))}
                </div>
                <input
                  value={accessoryNotes}
                  onChange={(event) => setAccessoryNotes(event.target.value)}
                  maxLength={160}
                  placeholder="Other accessory or identifying details (optional)"
                />
              </Field>
            </div>

            <div className="full">
              <Field label="Device / work photos (optional, up to 5)">
                <input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={!isLive || uploading || isSubmitting}
                  onChange={async e => {
                    const files = Array.from(e.target.files || []); e.target.value = '';
                    if (photoIds.length + files.length > 5) { notify('Attach at most five photos.'); return; }
                    if (files.some(f => f.size > 5 * 1024 * 1024 || !['image/png','image/jpeg','image/webp'].includes(f.type))) { notify('Use PNG, JPEG or WebP images up to 5 MB each.'); return; }
                    setUploading(true);
                    try { for (const file of files) {
                      const data = await uploadFile(file);
                      setPhotoIds(ids => [...ids, data.id || data._id]);
                    }} catch (error) { notify(error instanceof Error ? error.message : 'Upload failed.'); }
                    finally { setUploading(false); }
                  }}/>
              </Field>
              <p className="muted">Add intake, damage, repair or handover evidence. Save the job to attach uploaded photos.</p>
              {uploading && <p role="status">Uploading photos…</p>}
              <ServicePhotos fileIds={photoIds} />
            </div>

            {existing && (
              <>
                <Field label="Work Status">
                  <select value={status} onChange={e => setStatus(e.target.value)}>
                    {jobStatuses.map(s => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </Field>

                <div className="full">
                  <Field label="Technician Diagnostic & Work Notes">
                    <textarea
                      rows={3}
                      value={notes}
                      onChange={e => setNotes(e.target.value)}
                      placeholder="Details of inspection, parts tested, repair completed…"
                    />
                  </Field>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="form-actions">
          <Btn secondary onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Btn>
          <Btn type="submit" disabled={isSubmitting || finished}>
            {isSubmitting ? 'Saving…' : existing ? 'Update Service Job' : 'Create Service Job'}
          </Btn>
        </div>
      </form>
      {customerModal && (
        <PersonForm
          onClose={() => setCustomerModal(false)}
          onSuccess={(person) => {
            if (person?.id) setCustomerId(person.id);
            setCustomerModal(false);
          }}
        />
      )}
    </Modal>
  );
}

export function IssuePartModal({
  job,
  onClose,
  onSuccess,
}: {
  job: any;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const {notify, isLive, state, fetchProductsPage, companySession} = useStore();
  const [products, setProducts] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [stockError, setStockError] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<any | null>(null);
  const [lots, setLots] = useState<any[]>([]);
  const [lotId, setLotId] = useState('');
  const [loadingLots, setLoadingLots] = useState(false);
  const [quantity, setQuantity] = useState(1);
  const [rate, setRate] = useState('');
  const [serials, setSerials] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isLive) {
      setProducts(state.products.filter(p => p.status !== 'Archived' &&
        [p.name, p.brand, p.model].join(' ').toLowerCase().includes(search.toLowerCase())).slice(0, 15));
      return;
    }
    let active = true;
    setSearching(true);
    const timer = setTimeout(() => {
      fetchProductsPage({limit: 15, q: search.trim() || undefined, status: 'Active'})
        .then(result => {if (active) setProducts(result.records);})
        .catch(() => {if (active) setStockError('Could not search products.');})
        .finally(() => {if (active) setSearching(false);});
    }, search ? 250 : 0);
    return () => {active = false; clearTimeout(timer);};
  }, [isLive, search, state.products, fetchProductsPage, companySession?.tenantId]);

  useEffect(() => {
    if (!isLive || !selectedProductId) return;
    let active = true;
    setLoadingLots(true);
    fetch('/api/sales/stock-options?view=lots&productId=' + encodeURIComponent(selectedProductId), {cache: 'no-store'})
      .then(async r => {const body = await r.json(); if (!r.ok) throw Error(body.error || 'Could not load stock.'); return body;})
      .then(body => {if (active) {setLots(body.lots || []); if (body.lots?.length === 1) setLotId(body.lots[0]._id);}})
      .catch(error => {if (active) setStockError(error.message);})
      .finally(() => {if (active) setLoadingLots(false);});
    return () => {active = false;};
  }, [isLive, selectedProductId, companySession?.tenantId]);
  const choices = selectedProduct ? [selectedProduct, ...products.filter(p => p.id !== selectedProduct.id)] : products;
  function handleProductSelect(pId: string) {
    const prod = choices.find(p => p.id === pId);
    setSelectedProductId(pId); setSelectedProduct(prod || null);
    setLotId(''); setLots([]); setSerials(''); setStockError('');
    setRate(prod ? String(prod.price ?? 0) : '');
  }

  const handleIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProductId || !selectedProduct) {
      notify('Select a stocked product.');
      return;
    }

    if (isLive) {
      const lot = lots.find(item => item._id === lotId);
      if (loadingLots || !lot || quantity > lot.quantitySellable) {
        notify('Choose a stock lot with enough available units.'); return;
      }
    }
    const rateNum = parseFloat(rate);
    if (isNaN(rateNum) || rateNum < 0) {
      notify('Enter a valid billing rate.');
      return;
    }

    const serialList = serials
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean);

    if (selectedProduct.isSerialTracked && serialList.length !== quantity) {
      notify(`Enter exactly ${quantity} serial number(s), one per line.`);
      return;
    }

    if (!isLive) {
      const partObj = {
        partId: `PRT-${Date.now()}`,
        productId: selectedProductId,
        productName: selectedProduct.name,
        quantity: Number(quantity),
        billingRatePaise: Math.round(rateNum * 100),
        serials: serialList,
        invoiced: false,
        reversed: false,
      };
      if (!job.parts) job.parts = [];
      job.parts.push(partObj);
      notify('Part issued to service job (preview).');
      onSuccess();
      onClose();
      return;
    }

    setIsSubmitting(true);
    try {
      const idempotencyKey = `issue-${job._id}-${Date.now()}-${uid('IDEM')}`;
      const res = await fetch(`/api/services/${job._id || job.id}/parts`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          productId: selectedProductId,
          lotId,
          quantity: Number(quantity),
          serials: serialList,
          billingRatePaise: Math.round(rateNum * 100),
          taxBasisPoints: Math.round((selectedProduct.tax ?? 18) * 100),
          expectedVersion: job.version ?? 1,
          idempotencyKey,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to issue part.');

      notify('Part issued to service job. Inventory updated.');
      onSuccess();
      onClose();
    } catch (err: any) {
      notify(err.message || 'Error issuing part.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal title="Issue Stocked Part to Service Job" onClose={onClose}>
      <form onSubmit={handleIssue}>
        <div className="form-body stack">
          <p>
            Issuing a part deducts it from sellable stock and transfers it into the job's consumed bucket. Serial
            numbers are marked as consumed in service.
          </p>

          <Field label="Stocked Part">
            <input type="search" aria-label="Search stocked products" placeholder="Search product, brand or model…" value={search} onChange={e => setSearch(e.target.value)} />
            <select required value={selectedProductId} onChange={e => handleProductSelect(e.target.value)}>
              <option value="">Select a product</option>
              {choices.map(p => (
                <option key={p.id} value={p.id}>{p.name} · {money(p.price || 0)} · {p.availableStock ?? p.stock ?? 0} available</option>
              ))}
            </select>
            {searching && <small role="status">Searching products…</small>}
          </Field>
          {isLive && selectedProductId && <Field label="Stock lot">
            <select required value={lotId} onChange={e => {setLotId(e.target.value); setSerials('');}} disabled={loadingLots}>
              <option value="">{loadingLots ? 'Loading stock…' : 'Select available stock'}</option>
              {lots.map(lot => <option key={lot._id} value={lot._id}>{lot.lotNumber || lot.batchNumber || lot._id} · {lot.quantitySellable} available</option>)}
            </select>
            {!loadingLots && !lots.length && <small>No sellable stock for this product.</small>}
          </Field>}
          {stockError && <p className="error" role="alert">{stockError}</p>}

          <div className="grid-2">
            <Field label="Quantity">
              <input
                required
                type="number"
                min="1"
                max="100"
                value={quantity}
                onChange={e => setQuantity(Math.max(1, parseInt(e.target.value) || 1))}
              />
            </Field>

            <Field label="Customer Billing Rate (₹)">
              <input
                required
                type="number"
                min="0"
                step="0.01"
                value={rate}
                onChange={e => setRate(e.target.value)}
              />
            </Field>
          </div>

          {selectedProduct?.isSerialTracked && (
            <Field label="Serial Numbers (one per line)">
              <textarea
                required
                rows={3}
                value={serials}
                onChange={e => setSerials(e.target.value)}
                placeholder="Scan or type serial numbers…"
              />
            </Field>
          )}
        </div>

        <div className="form-actions">
          <Btn secondary onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Btn>
          <Btn type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Issuing…' : 'Issue Part'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

export function ReversePartModal({
  job,
  part,
  onClose,
  onSuccess,
}: {
  job: any;
  part: any;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const {notify, isLive} = useStore();
  const [condition, setCondition] = useState<'Sellable' | 'Defective'>('Sellable');
  const [reason, setReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);


  const handleReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) {
      notify('State reason for reversing this part.');
      return;
    }

    if (!isLive) {
      part.reversed = true;
      part.conditionAtReversal = condition;
      part.reversalReason = reason;
      notify('Part reversed (preview).');
      onSuccess();
      onClose();
      return;
    }

    setIsSubmitting(true);
    try {
      const idempotencyKey = `rev-prt-${part.partId}-${Date.now()}`;
      const res = await fetch(
        `/api/services/${job._id || job.id}/parts/${part.partId}/reverse`,
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            condition,
            reason: reason.trim(),
            expectedVersion: job.version ?? 1,
            idempotencyKey,
          }),
        }
      );

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to reverse part.');

      notify(
        `Part reversed successfully. Returned to ${condition.toLowerCase()} inventory.`
      );
      onSuccess();
      onClose();
    } catch (err: any) {
      notify(err.message || 'Error reversing part.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal title="Reverse Consumed Part" onClose={onClose}>
      <form onSubmit={handleReverse}>
        <div className="form-body stack">
          <p>
            Reversing <strong>{part.productName}</strong> ({part.quantity} unit) removes it from this service job and
            restores it to inventory.
          </p>

          <Field label="Return Condition">
            <select
              value={condition}
              onChange={e => setCondition(e.target.value as 'Sellable' | 'Defective')}
            >
              <option value="Sellable">Sellable Stock (Unused / working part)</option>
              <option value="Defective">Defective Quarantine (Faulty / damaged part)</option>
            </select>
          </Field>

          <Field label="Reversal Reason">
            <textarea
              required
              rows={2}
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="e.g. Wrong part specified, customer declined repair, defective replacement…"
            />
          </Field>
        </div>

        <div className="form-actions">
          <Btn secondary onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Btn>
          <Btn type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Reversing…' : 'Confirm Reversal'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

export default function Services({id}: {id?: string}) {
  const {state, run, isLive} = useStore();
  const router = useRouter();
  const searchParams = useSearchParams();

  const isDetailView = Boolean(id && id !== 'new');

  const [q, setQ] = useState(() => searchParams?.get('search') || searchParams?.get('q') || '');
  const [status, setStatus] = useState(() => searchParams?.get('status') || 'Active jobs');
  const [edit, setEdit] = useState(id === 'new');
  const [partModal, setPartModal] = useState(false);
  const [reversingPart, setReversingPart] = useState<any | null>(null);
  const [payment, setPayment] = useState(false);

  // Live state
  const [liveJob, setLiveJob] = useState<any | null>(null);
  const [liveInvoice, setLiveInvoice] = useState<any | null>(null);
  const [liveList, setLiveList] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(isLive);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const fetchLive = useCallback(async (url: string, detail: boolean) => {
    const requestId = ++requestRef.current;
    setIsLoading(true);
    setLoadError(null);
    if (detail) setLiveJob(null);
    else setLiveList([]);
    try {
      const res = await fetch(url, {cache: 'no-store'});
      if (detail && res.status === 404) return;
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to load service records. Please retry.');
      if (requestId !== requestRef.current) return;
      if (detail) setLiveJob(data);
      else if (Array.isArray(data.jobs)) setLiveList(data.jobs);
      else throw new Error('The service list response was incomplete. Please retry.');
    } catch (error: any) {
      if (requestId !== requestRef.current) return;
      setLoadError(error instanceof Error ? error.message : 'Unable to load service records.');
    } finally {
      if (requestId === requestRef.current) setIsLoading(false);
    }
  }, []);

  const fetchJob = useCallback((jobId: string) => fetchLive(`/api/services/${encodeURIComponent(jobId)}`, true), [fetchLive]);
  const fetchList = useCallback(() => {
    const params = new URLSearchParams({limit: '100'});
    if (status !== 'All jobs') params.set('status', status);
    if (q.trim()) params.set('search', q.trim());
    return fetchLive(`/api/services?${params}`, false);
  }, [status, q, fetchLive]);

  useEffect(() => {
    if (!isLive) return;
    if (isDetailView) void fetchJob(id!);
    else { setLiveJob(null); void fetchList(); }
    return () => { requestRef.current += 1; };
  }, [isLive, isDetailView, id, fetchJob, fetchList]);

  // Only resolve j when in detail view
  const j = isDetailView
    ? (isLive ? (liveJob && (liveJob._id === id || liveJob.id === id || liveJob.jobNumber === id) ? liveJob : null) : state.jobs.find(x => x.id === id || (x as any)._id === id))
    : null;
  const customer = j?.customerSnapshot || (j ? state.customers.find(c => c.id === j.customerId) : null);
  const invoice = isLive
    ? liveInvoice
    : (j ? state.bills.find(b => b.jobId === (j._id || j.id) && b.kind === 'Service') : null);

  const reloadLiveInvoice = useCallback(async (invoiceId: string) => {
    const response = await fetch(`/api/sales/invoices/${encodeURIComponent(invoiceId)}?view=invoice`, {cache: 'no-store'});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Unable to load the linked service invoice.');
    setLiveInvoice(mapInvoiceFromApi(data.invoice || data));
  }, []);

  useEffect(() => {
    if (!isLive || !liveJob?.invoiceId) {
      setLiveInvoice(null);
      return;
    }
    let active = true;
    fetch(`/api/sales/invoices/${encodeURIComponent(liveJob.invoiceId)}?view=invoice`, {cache: 'no-store'})
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Unable to load the linked service invoice.');
        if (active) setLiveInvoice(mapInvoiceFromApi(data.invoice || data));
      })
      .catch(error => { if (active) setLoadError(error instanceof Error ? error.message : 'Unable to load the linked service invoice.'); });
    return () => { active = false; };
  }, [isLive, liveJob?.invoiceId]);

  // Filter list for table view
  const rawList = isLive ? liveList : state.jobs;
  const displayList = rawList.filter(item => {
    const s = normalizeStatus(item.status);
    if (status === 'Active jobs') {
      if (s === 'Delivered' || s === 'Cancelled') return false;
    } else if (status !== 'All jobs') {
      if (s !== normalizeStatus(status) && item.status !== status) return false;
    }

    if (q.trim()) {
      const term = q.toLowerCase().trim();
      const num = (item.jobNumber || item.id || '').toLowerCase();
      const dev = `${item.device?.brand || ''} ${item.device?.model || item.device || ''} ${item.device?.serialNumber || item.serial || ''}`.toLowerCase();
      const cust = (item.customerSnapshot?.name || state.customers.find(c => c.id === item.customerId)?.name || '').toLowerCase();
      const prob = (item.reportedProblem || item.problem || '').toLowerCase();
      if (!num.includes(term) && !dev.includes(term) && !cust.includes(term) && !prob.includes(term)) {
        return false;
      }
    }
    return true;
  });

  if (isLive && loadError) {
    return <Empty title="Unable to load service records" text={loadError}
      action={<Btn onClick={() => isDetailView ? fetchJob(id!) : fetchList()}>Retry</Btn>} />;
  }

  if (isDetailView && !j && !isLoading) {
    return (
      <>
        <Link className="back-link" href="/services">
          <ArrowLeft size={14} /> All service jobs
        </Link>
        <Empty
          title="Service job not found"
          text={`No service job found with ID "${id}".`}
          action={
            <Link className="btn secondary" href="/services">
              Back to all service jobs
            </Link>
          }
        />
      </>
    );
  }

  if (isDetailView && !j && isLoading) {
    return (
      <LoadingSkeleton label="Loading service job details…" />
    );
  }

  return (
    <>
      {isDetailView && j && (
        <Link className="back-link" href="/services">
          <ArrowLeft size={14} /> All service jobs
        </Link>
      )}

      <PageHead
        title={
          isDetailView && j
            ? `${j.jobNumber || j.id} · ${j.device?.brand ? `${j.device.brand} ` : ''}${j.device?.model || j.device || ''}`
            : 'Service Jobs'
        }
        description={
          isDetailView && j
            ? `${customer?.name || 'Customer'} · Received ${j.date || j.createdAt?.slice(0, 10) || businessDate()}`
            : 'From intake to delivery. Manage diagnostic estimates, parts consumption and warranty history.'
        }
        actions={
          isDetailView && j ? (
            <>
              <Link
                className="btn secondary"
                href={`/communication?customer=${j.customerId}&job=${j._id || j.id}`}
              >
                Preview WhatsApp
              </Link>
              {!['Delivered', 'Cancelled', 'Unrepaired'].includes(normalizeStatus(j.status)) && <Btn onClick={() => setEdit(true)}>
                <Pencil size={16} /> Update Job
              </Btn>}
            </>
          ) : (
            <Link href="/services/new" className="btn">
              <Plus size={16} /> New Service Intake
            </Link>
          )
        }
      />

      {isDetailView && j ? (
        <>
          <div className="service-progress">
            {jobStatuses.map((s, i) => {
              const currentNormalized = normalizeStatus(j.status);
              const currentIndex = jobStatuses.indexOf(currentNormalized);
              const isDone = currentIndex >= 0 && currentIndex >= i;
              return (
                <div key={s} className={isDone ? 'done' : ''}>
                  <span>{i + 1}</span>
                  <small>{statusLabel(s)}</small>
                </div>
              );
            })}
          </div>

          <div className="detail-grid">
            <div className="stack">
              <Card title="Device & Intake Record">
                <dl className="detail-list">
                  <div>
                    <dt>Shop service S.No.</dt>
                    <dd><strong>{j.jobNumber || j.id}</strong></dd>
                  </div>
                  <div>
                    <dt>Device</dt>
                    <dd>
                      {j.device?.brand} {j.device?.model || j.device}
                    </dd>
                  </div>
                  <div>
                    <dt>Category</dt>
                    <dd>{j.device?.type || 'Laptop'}</dd>
                  </div>
                  <div>
                    <dt>Serial / Tag</dt>
                    <dd>{j.device?.serialNumber || j.serial || 'Not recorded'}</dd>
                  </div>
                  <div>
                    <dt>Customer</dt>
                    <dd>{customer?.name}</dd>
                  </div>
                  <div>
                    <dt>Phone</dt>
                    <dd>{customer?.phone || 'Not recorded'}</dd>
                  </div>
                  <div>
                    <dt>Reported Problem</dt>
                    <dd>{j.reportedProblem || j.problem}</dd>
                  </div>
                  <div>
                    <dt>Intake Condition</dt>
                    <dd>{j.device?.conditionNotes || j.condition || 'Normal wear'}</dd>
                  </div>
                  <div>
                    <dt>Accessories</dt>
                    <dd>
                      {j.device?.accessories ||
                        (Array.isArray(j.accessories) ? j.accessories.join(', ') : 'None')}
                    </dd>
                  </div>
                  <div>
                    <dt>Custody Status</dt>
                    <dd>{j.status === 'Delivered' ? 'Handed over' : 'In shop custody'}</dd>
                  </div>
                </dl>
              </Card>

              <Card title="Service photos" sub="Intake, repair and handover evidence">
                <div className="body-pad"><ServicePhotos key={j._id || j.id} fileIds={j.device?.photos || j.photos || []} /></div>
              </Card>

              <Card title="Diagnostic & Repair Outcome">
                <div className="body-pad">
                  <Badge>{statusLabel(j.status)}</Badge>
                  <p className="spaced" style={{marginTop: '0.75rem'}}>
                    {j.diagnosticNotes || j.work || 'No diagnostic notes added yet.'}
                  </p>
                </div>
              </Card>

              <Card
                title="Parts Consumed"
                sub="Stocked parts reduce inventory and link warranty upon invoice issue."
                actions={
                  <Btn
                    secondary
                    disabled={j.status === 'Delivered' || j.status === 'Cancelled'}
                    onClick={() => setPartModal(true)}
                  >
                    <Plus size={15} /> Issue Part
                  </Btn>
                }
              >
                {j.parts && j.parts.length ? (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Part Name</th>
                          <th>Qty</th>
                          <th>Billing Rate</th>
                          <th>Status</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {j.parts.map((p: any) => (
                          <tr
                            key={p.partId}
                            style={p.reversed ? {opacity: 0.5, textDecoration: 'line-through'} : undefined}
                          >
                            <td>
                              <strong>{p.productName}</strong>
                              {p.serials && p.serials.length > 0 && (
                                <div>
                                  <small>S/N: {p.serials.join(', ')}</small>
                                </div>
                              )}
                            </td>
                            <td>{p.quantity || p.qty}</td>
                            <td>
                              {money(
                                p.billingRatePaise !== undefined
                                  ? p.billingRatePaise / 100
                                  : p.unitCostPaise !== undefined
                                  ? p.unitCostPaise / 100
                                  : 0
                              )}
                            </td>
                            <td>
                              {p.reversed ? (
                                <Badge>Reversed ({p.conditionAtReversal || 'Returned'})</Badge>
                              ) : p.invoiced ? (
                                <Badge>Billed on Invoice</Badge>
                              ) : (
                                <Badge>Issued to Job</Badge>
                              )}
                            </td>
                            <td>
                              {!p.reversed && !p.invoiced && (
                                <Btn
                                  secondary
                                  onClick={() => setReversingPart(p)}
                                  style={{padding: '0.2rem 0.5rem', fontSize: '0.75rem'}}
                                >
                                  <RotateCcw size={12} style={{marginRight: '0.25rem'}} /> Reverse
                                </Btn>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty
                    title="No stocked parts used"
                    text="Labour-only repairs can be completed without consuming parts."
                  />
                )}
              </Card>
            </div>

            <div className="stack">
              <Card title="Estimate & Invoicing">
                <dl className="detail-list">
                  <div>
                    <dt>Estimated Cost</dt>
                    <dd>
                      {money(
                        j.estimate?.estimatedCostPaise !== undefined
                          ? j.estimate.estimatedCostPaise / 100
                          : j.estimate || 0
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Estimate Status</dt>
                    <dd>
                      <Badge>{j.estimate?.status || 'Pending'}</Badge>
                    </dd>
                  </div>
                  <div>
                    <dt>Invoice</dt>
                    <dd>
                      {invoice ? (
                        <Link className="record-link" href={'/sales/' + invoice.id}>
                          {invoice.id}
                        </Link>
                      ) : (
                        'Not created'
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Payment</dt>
                    <dd>
                      <Badge>
                        {invoice
                          ? balance(state, invoice) === 0
                            ? 'Paid'
                            : 'Unpaid'
                          : 'Not billed'}
                      </Badge>
                    </dd>
                  </div>
                </dl>
                <div className="body-pad stack">
                  {invoice ? (
                    <>
                      {balance(state, invoice) > 0 && (
                        <Btn onClick={() => setPayment(true)}>Receive payment</Btn>
                      )}
                      <Link className="btn secondary" href={'/sales/' + invoice.id}>
                        View service invoice
                      </Link>
                    </>
                  ) : (
                    <Link
                      className="btn"
                      href={`/sales/new?job=${j._id || j.id}&customer=${j.customerId}`}
                    >
                      <FileText size={15} /> Create Service Invoice
                    </Link>
                  )}
                  <Link
                    className="btn secondary"
                    href={`/quotations/new?job=${j._id || j.id}&customer=${j.customerId}`}
                  >
                    Create Service Estimate
                  </Link>
                </div>
              </Card>

              <Card title="Customer Profile">
                <div className="body-pad">
                  <p>View repair history, purchases and outstanding dues.</p>
                  <Link className="text-link spaced" href={'/customers/' + j.customerId}>
                    Open customer profile <ArrowUpRight size={14} />
                  </Link>
                </div>
              </Card>
            </div>
          </div>
        </>
      ) : (
        <Card>
          <div className="toolbar">
            <SearchBox
              value={q}
              onChange={setQ}
              placeholder="Search job number, device or customer…"
            />
            <select
              aria-label="Service job filter"
              value={status}
              onChange={e => setStatus(e.target.value)}
            >
              <option value="Active jobs">Active jobs</option>
              <option value="All jobs">All jobs</option>
              {jobStatuses.map(s => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Job / Device</th>
                  <th>Customer</th>
                  <th>Reported Problem</th>
                  <th>Estimate</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {displayList.map((jobItem: any) => (
                  <tr key={jobItem._id || jobItem.id} data-record-href={'/services/' + (jobItem._id || jobItem.id)}>
                    <td>
                      <Link
                        className="record-link"
                        href={'/services/' + (jobItem._id || jobItem.id)}
                      >
                        {jobItem.jobNumber || jobItem.id}
                      </Link>
                      <small>
                        {jobItem.device?.brand ? `${jobItem.device.brand} ` : ''}
                        {jobItem.device?.model || jobItem.device || 'Device'}
                      </small>
                    </td>
                    <td>
                      {jobItem.customerSnapshot?.name ||
                        state.customers.find(c => c.id === jobItem.customerId)?.name ||
                        'Customer'}
                      <small>{jobItem.date || jobItem.createdAt?.slice(0, 10) || businessDate()}</small>
                    </td>
                    <td className="wrap-cell">
                      {jobItem.reportedProblem || jobItem.problem}
                    </td>
                    <td>
                      {money(
                        jobItem.estimate?.estimatedCostPaise !== undefined
                          ? jobItem.estimate.estimatedCostPaise / 100
                          : jobItem.estimate || 0
                      )}
                    </td>
                    <td>
                      <Badge>{jobItem.status}</Badge>
                    </td>
                    <td>
                      <Link
                        className="text-link"
                        href={'/services/' + (jobItem._id || jobItem.id)}
                      >
                        Open <ArrowUpRight size={15} />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {isLoading && !displayList.length && (
            <LoadingSkeleton compact label="Loading service jobs…" />
          )}
          {!displayList.length && !isLoading && <Empty title="No service jobs found" />}
          <div className="table-footer">{displayList.length} service jobs</div>
        </Card>
      )}

      {edit && (
        <JobForm
          existing={isDetailView ? j : undefined}
          onClose={() => {
            setEdit(false);
            if (id === 'new') router.push('/services');
          }}
          onSuccess={() => {
            if (isDetailView && id) fetchJob(id);
            else fetchList();
          }}
        />
      )}

      {partModal && j && (
        <IssuePartModal
          job={j}
          onClose={() => setPartModal(false)}
          onSuccess={() => fetchJob(j._id || j.id)}
        />
      )}

      {reversingPart && j && (
        <ReversePartModal
          job={j}
          part={reversingPart}
          onClose={() => setReversingPart(null)}
          onSuccess={() => fetchJob(j._id || j.id)}
        />
      )}

      {payment && invoice && (isLive ? (
        <CustomerReceiptModal
          isOpen={payment}
          invoice={{id: invoice.id, customerId: invoice.customerId, dueAmount: (invoice as any).dueAmount || 0}}
          onClose={() => setPayment(false)}
          onSuccess={() => {
            setPayment(false);
            if (liveJob?.invoiceId) void reloadLiveInvoice(liveJob.invoiceId);
          }}
        />
      ) : <PaymentDialog record={invoice} onClose={() => setPayment(false)} />)}
    </>
  );
}
