'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';


import {useState} from 'react';
import {Btn, Field, Modal, download} from './ui';

type Lot = {productId: string; qty: number; costPaise: number; receivedDate: string; serials: string[]};
type Payable = {supplierId: string; reference: string; date: string; amountPaise: number; notes: string};
export type OpeningPreviewRow =
  | {rowNumber: number; name: string; lot: Lot}
  | {rowNumber: number; name: string; payable: Payable}
  | {rowNumber: number; error: string};
type Props = {
  kind: 'stock' | 'payables';
  cutoff: string;
  onClose: () => void;
  onAdd: (rows: OpeningPreviewRow[]) => string | undefined;
};

export default function OpeningSpreadsheet({kind, cutoff, onClose, onAdd}: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<OpeningPreviewRow[]>([]);
  const [previewCutoff, setPreviewCutoff] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const endpoint = '/api/master/opening/spreadsheet?kind=' + kind;
  const label = kind === 'stock' ? 'opening stock' : 'opening payables';
  const ready = rows.filter(row => !('error' in row));
  const invalid = rows.length - ready.length;

  async function request(template: boolean) {
    if (busy || (!file && !template)) return;
    setBusy(true);
    setError('');
    if (!template) setRows([]);
    try {
      const body = new FormData();
      if (file) body.set('file', file);
      body.set('cutoff', cutoff);
      const response = await fetch(endpoint, template ? {} : {method: 'POST', body});
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || 'Could not process the Excel file.');
      }
      if (template) download(`opening-${kind}.xlsx`, await response.blob());
      else {
        const data = await response.json();
        setRows(data.rows);
        setPreviewCutoff(cutoff);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not process the Excel file.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Import ${label}`} onClose={onClose} wide>
      <div className="form-body stack">
        <p>Preview your file and fix any errors before adding rows. Existing opening balances stay unchanged. Use Save draft in Opening Setup to keep the added rows.</p>
        {kind === 'stock' && <p><strong>Upload the opening-stock file here.</strong> It needs an “Opening stock” sheet with Product ID, Quantity, Unit cost before GST (₹), Received date and Serial numbers. Product-list files go in Import product list.</p>}
        <div className="actions">
          <Btn secondary disabled={busy} onClick={() => void request(true)}>Download template</Btn>
        </div>
        <Field label="Excel file">
          <input type="file" accept=".xlsx" disabled={busy} onChange={event => {
            setFile(event.target.files?.[0] || null);
            setRows([]);
            setError('');
          }}/>
        </Field>
        {error && <div className="notice" role="alert">{error}</div>}
        {!!rows.length && <p role="status">{ready.length} ready · {invalid} to fix. {invalid ? 'Correct the file and preview again.' : 'Review the rows before adding.'}</p>}
        {!!rows.length && <div className="table-wrap">
          <table>
            <thead><tr><th>Row</th><th>Item</th><th>Preview</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.rowNumber}>
              <td>{row.rowNumber}</td>
              <td>{'name' in row ? row.name : 'Needs review'}</td>
              <td>{'error' in row ? row.error : 'lot' in row ? `${row.lot.qty} units` : `₹${(row.payable.amountPaise / 100).toFixed(2)} due`}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </div>
      <div className="form-actions">
        <Btn secondary disabled={!file || busy} onClick={() => void request(false)}>{busy ? 'Working…' : 'Preview rows'}</Btn>
        <Btn disabled={busy || !!invalid || !ready.length || previewCutoff !== cutoff} onClick={() => {
          const issue = onAdd(ready);
          if (issue) setError(issue);
          else onClose();
        }}>Add {ready.length || ''} ready {ready.length === 1 ? 'row' : 'rows'}</Btn>
      </div>
    </Modal>
  );
}
