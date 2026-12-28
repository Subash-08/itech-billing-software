'use client';
import {useState} from 'react';
import {Archive} from 'lucide-react';
import {useStore} from './store';
import {Customer, Supplier} from '@/lib/domain';
import {Modal, Field, Btn} from './ui';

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

