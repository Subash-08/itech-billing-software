'use client';

import Link from 'next/link';
import {useEffect, useState, type FormEvent} from 'react';
import {Download, FileSpreadsheet, Upload} from 'lucide-react';
import {
  catalogueClearToken,
  catalogueFields,
  type CatalogueDraft as Draft,
  type CatalogueDraftSummary as DraftSummary,
  type CatalogueField,
  type CatalogueMode as Mode,
  type CatalogueRow as DraftRow,
  type CatalogueValues as Values,
} from '@/lib/catalogue-import-fields';
import {Btn, download, Field, Modal} from './ui';
import './inventory-excel.css';

const catalogue = '/api/inventory/catalogue';
const collection = catalogue + '/import';

export type InventoryExcelFilters = {
  query: string;
  category: string;
  stock: string;
  productId?: string;
  selectedIds: string[];
};

const rowLimit = 25;
const statusLabels = {
  Ready: 'Ready',
  NeedsDetails: 'Needs details',
  Conflict: 'Conflict',
  Applied: 'Applied',
};

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {cache: 'no-store', ...init});
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw new Error(result?.error || 'The Excel action could not be completed. Please retry.');
  }
  return result as T;
}

async function getWorkbook(url: string, filename: string) {
  const response = await fetch(url, {cache: 'no-store'});
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.error || 'The Excel file could not be prepared. Please retry.');
  }
  if (!response.headers.get('Content-Type')?.includes('spreadsheetml')) {
    throw new Error('The workbook was unavailable. Check your session and try again.');
  }
  download(filename, await response.blob());
}

function currentFilters(filters: InventoryExcelFilters) {
  const params = new URLSearchParams({status: 'Active'});
  if (filters.query.trim()) params.set('q', filters.query.trim());
  if (filters.category !== 'All') params.set('category', filters.category);
  if (filters.stock !== 'All stock') params.set('stock', filters.stock === 'Used products' ? 'Used' : filters.stock);
  return params;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

export function InventoryExportDialog({filters, profitUnlocked, onClose, onCsv}: {
  filters: InventoryExcelFilters;
  profitUnlocked: boolean;
  onClose: () => void;
  onCsv: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [scope, setScope] = useState<'matching' | 'selected' | 'all'>(
    filters.selectedIds.length ? 'selected' : 'matching',
  );

  async function exportFile(kind: 'catalogue' | 'report') {
    const params = scope === 'matching' && !filters.productId
      ? currentFilters(filters)
      : new URLSearchParams({status: filters.productId ? 'All' : 'Active'});
    if (filters.productId) params.append('productId', filters.productId);
    if (scope === 'selected' && !filters.productId) {
      filters.selectedIds.forEach(id => params.append('productId', id));
    }
    if (kind === 'catalogue') params.set('mode', 'update');
    setError('');
    setBusy(true);
    try {
      await getWorkbook(
        (kind === 'report' ? '/api/inventory/workbook' : catalogue + '/template') + '?' + params,
        kind === 'report' ? 'inventory-supplier-report.xlsx' : 'inventory-catalogue.xlsx',
      );
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={filters.productId ? 'Export this product' : 'Export inventory'} onClose={onClose}>
    <div className="form-body inventory-excel-stack">
      {!filters.productId && <Field label="Include products">
        <select value={scope} disabled={busy} onChange={event => setScope(event.target.value as typeof scope)}>
          <option value="matching">Matching Inventory filters</option>
          {filters.selectedIds.length > 0 && <option value="selected">Selected products ({filters.selectedIds.length})</option>}
          <option value="all">All active products</option>
        </select>
      </Field>}
      <div className="inventory-excel-option">
        <div><strong>Catalogue for editing</strong><p>Download product IDs and editable fields. Upload changes through Import Excel.</p></div>
        <Btn secondary disabled={busy} onClick={() => void exportFile('catalogue')}><Download size={16} /> Download Excel</Btn>
      </div>
      <div className="inventory-excel-option">
        <div><strong>Inventory &amp; Supplier Report</strong><p>View stock, purchase sources, bills, payments and balances.</p>
          {!profitUnlocked && <p className="muted">Unlock profit to export costs and supplier balances.</p>}
        </div>
        <Btn secondary disabled={busy || !profitUnlocked} onClick={() => void exportFile('report')}><Download size={16} /> Download report</Btn>
      </div>
      <div className="inventory-excel-option">
        <div><strong>Inventory CSV</strong><p>{filters.productId ? 'Download a summary for this product.' : 'Download the current Inventory page.'}</p></div>
        <Btn secondary disabled={busy} onClick={onCsv}>Download CSV</Btn>
      </div>
      {busy && <p role="status">Preparing Excel workbook…</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  </Modal>;
}

export function InventoryImportDialog({openingFinalized, onClose, onApplied}: {
  openingFinalized: boolean;
  onClose: () => void;
  onApplied: () => void;
}) {
  const [mode, setMode] = useState<Mode>('add');
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selection, setSelection] = useState<number[]>([]);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [loadingDrafts, setLoadingDrafts] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [edit, setEdit] = useState<DraftRow | null>(null);
  const [editValues, setEditValues] = useState<Values>({});

  useEffect(() => {
    let active = true;
    json<{drafts: DraftSummary[]}>(collection)
      .then(result => { if (active) setDrafts(result.drafts); })
      .catch(error => { if (active) setError(errorText(error)); })
      .finally(() => { if (active) setLoadingDrafts(false); });
    return () => { active = false; };
  }, []);

  async function perform(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  function openDraft(next: Draft) {
    setDraft(next);
    setEdit(null);
    setPage(1);
    setSelection([]);
  }

  function saveDraft(next: Draft) {
    setDraft(next);
    setEdit(null);
    setSelection(current => current.filter(number =>
      next.rows.some(row => row.rowNumber === number && row.status === 'Ready'),
    ));
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = new FormData(event.currentTarget);
    const file = body.get('file');
    if (!(file instanceof File) || !file.size || !file.name.toLowerCase().endsWith('.xlsx')) {
      setError('Choose an Excel .xlsx file.');
      return;
    }
    body.set('mode', mode);
    void perform(async () => {
      openDraft(await json<Draft>(collection, {method: 'POST', body}));
    });
  }

  async function returnToDrafts() {
    setDraft(null);
    setEdit(null);
    setMessage('');
    await perform(async () => setDrafts((await json<{drafts: DraftSummary[]}>(collection)).drafts));
  }

  const ready = draft?.rows.filter(row => row.status === 'Ready') || [];
  const applied = draft?.rows.filter(row => row.status === 'Applied').length || 0;
  const pending = (draft?.rows.length || 0) - ready.length - applied;
  const pageCount = Math.max(1, Math.ceil((draft?.rows.length || 0) / rowLimit));
  const shown = draft?.rows.slice((page - 1) * rowLimit, page * rowLimit) || [];

  return <Modal wide title={draft ? 'Review Excel import' : 'Import inventory Excel'} onClose={() => { if (!busy) onClose(); }}>
    <div className="form-body inventory-excel-stack">
      {!draft ? <>
        <form className="inventory-excel-stack" onSubmit={upload}>
          <Field label="What do you want to do?">
            <select value={mode} onChange={event => setMode(event.target.value as Mode)} disabled={busy}>
              <option value="add">Add products</option>
              <option value="update">Update existing products</option>
            </select>
          </Field>
          <div className="inventory-excel-option">
            <div><strong>{mode === 'add' ? 'Start with the product template' : 'Edit the catalogue workbook'}</strong>
              <p>{mode === 'add' ? 'Add catalogue details for new products. Stock is recorded separately.' : 'Keep the Product ID and revision columns. Leave a cell empty to keep its current value.'}</p>
            </div>
            <Btn secondary disabled={busy} onClick={() => void perform(() =>
              getWorkbook(catalogue + '/template?mode=' + mode, mode === 'add' ? 'product-template.xlsx' : 'inventory-catalogue.xlsx'),
            )}><Download size={16} /> {mode === 'add' ? 'Download template' : 'Export catalogue'}</Btn>
          </div>
          <Field label="Excel file"><input name="file" type="file" accept=".xlsx" required disabled={busy} /></Field>
          <div className="actions"><Btn type="submit" disabled={busy}><Upload size={16} /> Save and preview</Btn></div>
        </form>
        <div className="inventory-excel-option">
          <div><strong>Import opening stock</strong>
            <p>{openingFinalized
              ? 'Opening balances are finalized. Open a product and use Adjust stock for a count correction, or record a new purchase.'
              : 'Publish the products first, then add their opening quantities and serials in Settings.'}</p>
          </div>
          {!openingFinalized && <Link className="btn secondary" href="/settings?tab=opening#opening-stock" onClick={onClose}>Open opening setup</Link>}
        </div>
        <section aria-label="Saved import drafts">
          <h3>Saved imports</h3>
          {loadingDrafts && <p role="status">Loading saved imports…</p>}
          {!loadingDrafts && !drafts.length && <p className="muted">No saved imports yet.</p>}
          {drafts.map(item => <button key={item.id} type="button" className="inventory-excel-draft" disabled={busy}
            onClick={() => void perform(async () => openDraft(await json<Draft>(collection + '/' + encodeURIComponent(item.id))))}>
            <FileSpreadsheet size={18} aria-hidden="true" />
            <span><strong>{item.mode === 'add' ? 'Add products' : 'Update products'}</strong>
              <small>{new Date(item.updatedAt).toLocaleString('en-IN')} · {item.appliedCount} of {item.rowCount} applied</small>
            </span>
          </button>)}
        </section>
      </> : <>
        <div className="inventory-excel-review">
          <Btn secondary disabled={busy} onClick={() => void returnToDrafts()}>Saved imports</Btn>
          <span role="status">{ready.length} ready · {pending} to review · {applied} applied</span>
          <Btn secondary disabled={busy} onClick={() => void perform(async () =>
            openDraft(await json<Draft>(collection + '/' + encodeURIComponent(draft.id))),
          )}>Refresh draft</Btn>
        </div>
        {edit ? <DraftRowEditor row={edit} mode={draft.mode} values={editValues} busy={busy}
          onChange={(field, value) => setEditValues(prev => ({...prev, [field]: value}))}
          onCancel={() => setEdit(null)}
          onSave={() => void perform(async () => {
            const next = await json<Draft>(collection + '/' + encodeURIComponent(draft.id), {
              method: 'PATCH', headers: {'Content-Type': 'application/json'},
              body: JSON.stringify({updatedAt: draft.updatedAt, rows: [{rowNumber: edit.rowNumber, values: editValues}]}),
            });
            saveDraft(next);
            setMessage('Row saved and checked.');
          })} />
        : <>
          {!!ready.length && <div className="actions"><Btn secondary disabled={busy} onClick={() =>
            setSelection(selection.length === ready.length ? [] : ready.map(row => row.rowNumber))
          }>{selection.length === ready.length ? 'Clear selection' : 'Select ready rows'}</Btn></div>}
          <div className="table-wrap">
            <table className="inventory-excel-table">
              <thead><tr><th scope="col">Apply</th><th scope="col">Row</th><th scope="col">Product / changes</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
              <tbody>
                {shown.map(row => <tr key={row.rowNumber}>
                  <td>{row.status === 'Ready' && <input type="checkbox" checked={selection.includes(row.rowNumber)} disabled={busy}
                    aria-label={'Select row ' + row.rowNumber} onChange={event => setSelection(current => event.target.checked
                      ? [...current, row.rowNumber]
                      : current.filter(number => number !== row.rowNumber),
                    )} />}</td>
                  <td>{row.rowNumber}</td>
                  <td className="inventory-excel-row-details">
                    <strong>{row.values.name || row.values.id || row.productId || 'Product details needed'}</strong>
                    {row.errors.map((error, index) => <p key={index} className="error-text">{error}</p>)}
                    {row.warnings.map((warning, index) => <p key={index} className="muted">{warning}</p>)}
                    {!!row.changes.length && <details><summary>{row.changes.length} changed fields</summary><ul>
                      {row.changes.map(change => <li key={change.field}>
                        {catalogueFields[change.field]}: {change.previous || '—'} → {change.value || '—'}
                      </li>)}
                    </ul></details>}
                  </td>
                  <td><span className="inventory-excel-status" data-status={row.status}>{statusLabels[row.status]}</span></td>
                  <td>{row.status !== 'Applied' && <Btn secondary disabled={busy} onClick={() => {
                    setEdit(row);
                    setEditValues({});
                  }}>Edit row</Btn>}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
          {pageCount > 1 && <div className="inventory-excel-review">
            <span>Page {page} of {pageCount}</span>
            <div className="actions">
              <Btn secondary disabled={busy || page === 1} onClick={() => setPage(page - 1)}>Previous</Btn>
              <Btn secondary disabled={busy || page === pageCount} onClick={() => setPage(page + 1)}>Next</Btn>
            </div>
          </div>}
          <div className="actions">
            <Btn disabled={busy || !selection.length} onClick={() => void perform(async () => {
              const next = await json<Draft>(collection + '/' + encodeURIComponent(draft.id) + '/apply', {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({updatedAt: draft.updatedAt, rowNumbers: selection}),
              });
              const count = next.rows.filter(row => row.status === 'Applied').length - applied;
              saveDraft(next);
              if (count) onApplied();
              setMessage(count
                ? count + (count === 1 ? ' row applied.' : ' rows applied.')
                : 'No rows applied. Review the row status for details.');
            })}>
              {draft.mode === 'add' ? 'Publish selected products' : 'Apply selected updates'}
              {selection.length ? ' (' + selection.length + ')' : ''}
            </Btn>
          </div>
        </>}
      </>}
      {busy && <p role="status">Working on your import…</p>}
      {message && <p role="status">{message}</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  </Modal>;
}

const choicesByField: Partial<Record<CatalogueField, string[]>> = {
  condition: ['New', 'Used'],
  priceEntryMode: ['Inclusive', 'Exclusive'],
  isSerialTracked: ['Quantity', 'Serial'],
};

function DraftRowEditor({row, mode, values, busy, onChange, onSave, onCancel}: {
  row: DraftRow;
  mode: Mode;
  values: Values;
  busy: boolean;
  onChange: (key: CatalogueField | 'quantity', value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return <section aria-label={'Edit row ' + row.rowNumber} className="inventory-excel-stack">
    <div><h3>Edit row {row.rowNumber}</h3>
      {mode === 'update' && <p className="muted">Blank cells keep the current product value. Enter {catalogueClearToken} to clear model, description or preferred supplier.</p>}
    </div>
    {row.errors.length > 0 && <ul className="error-text">{row.errors.map((error, index) => <li key={index}>{error}</li>)}</ul>}
    <form className="inventory-excel-stack" onSubmit={event => { event.preventDefault(); onSave(); }}>
      <div className="form-grid">
        {(Object.keys(catalogueFields) as CatalogueField[]).filter(key => key !== 'revision' && (mode === 'update' || key !== 'id')).map(key => {
          const value = values[key] ?? row.values[key] ?? '';
          const options = choicesByField[key];
          const label = catalogueFields[key];
          return <Field key={key} label={label}>
            {options ? <select value={value} disabled={busy} onChange={event => onChange(key, event.target.value)}>
              <option value="">Select {label.toLowerCase()}</option>
              {!!value && !options.includes(value) && <option value={value}>{value}</option>}
              {options.map(option => <option key={option}>{option}</option>)}
            </select> : <input value={value} disabled={busy || key === 'id'} onChange={event => onChange(key, event.target.value)} />}
          </Field>;
        })}
        {row.values.quantity && <Field label="Stock quantity" hint="Remove the quantity change to continue with catalogue edits.">
          <input value={values.quantity ?? row.values.quantity} disabled={busy} onChange={event => onChange('quantity', event.target.value)} />
        </Field>}
      </div>
      <div className="actions">
        <Btn type="submit" disabled={busy}>Save and check row</Btn>
        <Btn secondary disabled={busy} onClick={onCancel}>Cancel edit</Btn>
      </div>
    </form>
  </section>;
}
