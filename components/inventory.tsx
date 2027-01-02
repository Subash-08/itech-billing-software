'use client';
import {workspaceFetch as fetch} from '@/lib/workspace-fetch';

import {CustomerSelector} from './customer-selector';
import {inventorySpreadsheetImportEnabled} from '@/lib/inventory-import-feature';
import {businessDate} from '@/lib/business-date';
import {isLocked} from '@/lib/closing';
import dynamic from 'next/dynamic';
import {useRouter} from '@/components/workspace-navigation';
import {requestDiscardChanges, markChangesSaved} from './unsaved-changes';
import {purchaseLineBalances} from '@/lib/settlement';
import {lineTotal} from '@/lib/domain';
import {ReactNode, useState, useEffect} from 'react';
import Link from '@/components/workspace-navigation';
import {Plus, Pencil, ArrowUpRight, ArrowLeft, Package, Download, Boxes, PackageCheck, TriangleAlert, Upload} from 'lucide-react';
import {Product, available, reserved, uid, money, activeReservation, dateLabel} from '@/lib/domain';
import {useStore} from './store';
import {PageHead, Card, Btn, Modal, Field, SearchBox, Badge, Empty, csvDownload} from './ui';
import {LoadingSkeleton} from './loading-skeleton';
import {mapProductFromApi} from '@/lib/mappers';
import PricingHelper from './pricing-helper';

const InventoryImportDialog = dynamic(() => import('./inventory-excel').then(module => module.InventoryImportDialog));
const InventoryExportDialog = dynamic(() => import('./inventory-excel').then(module => module.InventoryExportDialog));
const maxSelectedForWorkbook = 200;

export const categories = [
  'Laptops',
  'Monitors',
  'Mouse',
  'Keyboards',
  'PC parts',
  'Storage',
  'Prebuilt PCs',
  'Printers',
  'Accessories',
];

function ProductFrame({
  children,
  title,
  onClose,
  page,
}: {
  children: ReactNode;
  title: string;
  onClose: () => void;
  page?: boolean;
}) {
  return page ? (
    <>
      <PageHead title={title} description="Create the product once, then receive stock through Purchases." />
      <Card>{children}</Card>
    </>
  ) : (
    <Modal title={title} onClose={onClose} wide>
      {children}
    </Modal>
  );
}

export function ProductForm({product, onClose, page = false}: {product?: Product; onClose: () => void; page?: boolean}) {
  const {state, setState, notify, isLive, saveProductApi} = useStore();
  const [customCategory, setCustomCategory] = useState(false);
  const [f, setF] = useState<Product>(
    product || {
      id: uid('PRD'),
      name: '',
      description: '',
      category: '',
      brand: '',
      condition: 'New',
      model: '',
      hsn: '84713010',
      cost: 0,
      price: 0,
      tax: 18,
      stock: 0,
      low: 2,
      serials: [],
      isSerialTracked: true,
      warranty: 12,
      supplier: state.suppliers[0]?.id || '',
    }
  );
  const [priceInclusive, setPriceInclusive] = useState(true);
  const [costInclusive, setCostInclusive] = useState(true);
  const priceCalc = lineTotal({qty: 1, rate: f.price, tax: f.tax, discount: 0}, priceInclusive);
  const costCalc = lineTotal({qty: 1, rate: f.cost, tax: f.tax, discount: 0}, costInclusive);
  const [serialText, setSerialText] = useState(product?.serials.join('\n') || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);


  function set(k: string, v: unknown) {
    setF((x) => ({...x, [k]: v}));
  }

  return (
    <ProductFrame page={page} title={product ? 'Edit product' : 'New product'} onClose={onClose}>
      <form data-unsaved-scope="product-form"
        onSubmit={async (e) => {
          e.preventDefault();
          const serials = serialText
            .split(/[\n,]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          if (!product && f.isSerialTracked && f.stock !== serials.length) {
            setError('Enter one serial number per opening unit, or start with zero stock.');
            return;
          }
          if (
            new Set(serials).size !== serials.length ||
            serials.some((n) => state.products.some((p) => p.id !== f.id && p.serials.includes(n)))
          ) {
            setError('Serial numbers must be unique.');
            return;
          }
          if (!product && f.stock && isLocked(state, businessDate())) {
            setError('Today is closed. Opening stock cannot be changed.');
            return;
          }
          setSaving(true);
          if (isLive) {
            const ok = await saveProductApi(
              {
                name: f.name,
                description: f.description || '',
                category: f.category,
                brand: f.brand,
                model: f.model,
                condition: f.condition,
                hsn: f.hsn,
                cost: costCalc.total,
                price: priceCalc.total,
                priceEntryMode: priceInclusive ? 'Inclusive' : 'Exclusive',
                tax: f.tax,
                warranty: f.warranty,
                low: f.low,
                supplier: f.supplier || undefined,
                isSerialTracked: !!f.isSerialTracked,
              },
              product?.id
            );
            setSaving(false);
            if (ok) {if (page) markChangesSaved('[data-unsaved-scope="product-form"]'); onClose();}
            return;
          }
          const valued = {...f, price: priceCalc.total, cost: costCalc.total};
          const value = product ? {...valued, stock: product.stock, serials: product.serials} : {...valued, serials};
          setState((s) => ({
            ...s,
            products: product ? s.products.map((p) => (p.id === product.id ? value : p)) : [...s.products, value],
            movements:
              !product && f.stock
                ? [{id: uid('MOV'), date: businessDate(), productId: f.id, qty: f.stock, reason: 'Opening stock', reference: f.id}, ...s.movements]
                : s.movements,
          }));
          notify('Product saved.');
          if (page) markChangesSaved('[data-unsaved-scope="product-form"]');
          setSaving(false);
          onClose();
        }}
      >
        <div className="form-body">
          <div className="form-grid">
            <Field label="Product name">
              <input required value={f.name} onChange={(e) => set('name', e.target.value)} />
            </Field>
            <div className="full">
              <Field label="Product description / specifications">
                <textarea
                  maxLength={1000}
                  value={f.description || ''}
                  onChange={(e) => set('description', e.target.value)}
                  placeholder="Details to show below the product name on quotations and invoices"
                />
              </Field>
            </div>
            <div className="field">
            <Field label="Category">
              <select required value={customCategory ? '__new_category__' : f.category} onChange={e => {
                setCustomCategory(e.target.value === '__new_category__');
                set('category', e.target.value === '__new_category__' ? '' : e.target.value);
              }}>
                <option value="">Select a category</option>
                {Array.from(new Set([...categories, ...state.products.map(p => p.category), product?.category || ''])).filter(Boolean).map(category => (
                  <option key={category} value={category}>{category}</option>
                ))}
                <option value="__new_category__">Add new category…</option>
              </select>
            </Field>
            {customCategory && <Field label="New category name">
              <input required maxLength={80} value={f.category} placeholder="Enter category name" onChange={e => set('category', e.target.value)}/>
            </Field>}
            </div>
            <Field label="Brand">
              <input required value={f.brand} onChange={(e) => set('brand', e.target.value)} />
            </Field>
            <Field label="Model / specifications">
              <input required value={f.model} onChange={(e) => set('model', e.target.value)} />
            </Field>
            <Field label="Condition">
              <select value={f.condition} onChange={(e) => set('condition', e.target.value)}>
                <option>New</option>
                <option>Used</option>
              </select>
            </Field>
            <Field
              label="Inventory tracking"
              hint="Choose serial tracking when every physical unit has its own manufacturer or shop serial number."
            >
              <select
                value={f.isSerialTracked ? 'serial' : 'quantity'}
                onChange={(e) => set('isSerialTracked', e.target.value === 'serial')}
              >
                <option value="quantity">Quantity tracked — no serial per unit</option>
                <option value="serial">Serial tracked — serial required per unit</option>
              </select>
            </Field>
            <div className="notice">
              {f.isSerialTracked
                ? 'Save the product first with zero stock. Enter one serial number per unit when receiving a purchase, adding opening stock or recording a stock adjustment. Sales and returns identify those same units.'
                : 'Receipts and sales use quantities and stock lots. No serial number is requested.'}
              {product && ' Tracking mode cannot be changed after this product is used in stock or a business document.'}
            </div>
            <Field label="HSN">
              <input required value={f.hsn} onChange={(e) => set('hsn', e.target.value)} />
            </Field>
            <Field label="Purchase cost entry">
              <select value={costInclusive ? 'incl' : 'excl'} onChange={(e) => setCostInclusive(e.target.value === 'incl')}>
                <option value="incl">Inclusive of GST</option>
                <option value="excl">Exclusive of GST</option>
              </select>
            </Field>
            <Field label="Purchase price entered">
              <input type="number" min="0" step="0.01" required value={f.cost} onChange={(e) => set('cost', +e.target.value)} />
            </Field>
            <Field label="Selling price entry">
              <select value={priceInclusive ? 'incl' : 'excl'} onChange={(e) => setPriceInclusive(e.target.value === 'incl')}>
                <option value="incl">Inclusive of GST</option>
                <option value="excl">Exclusive of GST</option>
              </select>
            </Field>
            <Field label="Selling price entered">
              <input type="number" min="0" step="0.01" required value={f.price} onChange={(e) => set('price', +e.target.value)} />
            </Field>
            <Field label="GST rate %">
              <input type="number" min="0" max="100" required value={f.tax} onChange={(e) => set('tax', +e.target.value)} />
            </Field>
            <div className="full">
              <PricingHelper line={{qty: 1, rate: f.price, tax: f.tax, discount: 0}} inclusive={priceInclusive} fixedCost={costCalc.base}
                alwaysVisible
                showLockedHint
                showEstimateSummary={false}
                referenceNote="This is a catalogue estimate. Issued invoice profit uses the exact cost of the stock lot selected for sale."
                onApply={(exclusiveRate, inclusiveRate) => set('price', priceInclusive ? inclusiveRate : exclusiveRate)} />
            </div>
            <div className="full" style={{display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 18}}>
              <div className="summary-box">
                <p>Price without GST</p>
                <h2>{money(priceCalc.base)}</h2>
              </div>
              <div className="summary-box">
                <p>GST ({f.tax}%)</p>
                <h2>{money(priceCalc.tax)}</h2>
              </div>
              <div className="summary-box">
                <p>Customer pays</p>
                <h2>{money(priceCalc.total)}</h2>
              </div>
              <div className="summary-box">
                <p>Profit before GST</p>
                <h2 style={{color: priceCalc.base - costCalc.base < 0 ? 'var(--danger, #c34453)' : 'var(--success, #159b79)'}}>
                  {money(priceCalc.base - costCalc.base)}
                </h2>
              </div>
            </div>
            <div className="full notice">
              Purchase reference: {money(costCalc.base)} + GST {money(costCalc.tax)} = {money(costCalc.total)}. Changing
              inclusive/exclusive reinterprets the amount entered. New purchases use these defaults; issued documents keep their
              saved prices.
            </div>
            <Field label="Warranty in months">
              <input type="number" min="0" max="120" required value={f.warranty} onChange={(e) => set('warranty', +e.target.value)} />
            </Field>
            <Field label="Low stock warning at" hint="Shows a low-stock warning when available quantity reaches this number. Use 0 to warn only when out of stock.">
              <input type="number" min="0" required value={f.low} onChange={(e) => set('low', +e.target.value)} />
            </Field>
            <Field label="Supplier">
              <CustomerSelector kind="supplier" required={false} emptyLabel="No preferred supplier" value={f.supplier} onChange={id => set('supplier', id)} />
            </Field>
            {!product && !isLive && (
              <>
                <Field label="Opening stock quantity">
                  <input type="number" min="0" required value={f.stock} onChange={(e) => set('stock', +e.target.value)} />
                </Field>
                {f.isSerialTracked && (
                  <Field label="Opening serials" hint="Enter exactly one unique serial number per opening unit.">
                    <textarea value={serialText} onChange={(e) => setSerialText(e.target.value)} />
                  </Field>
                )}
              </>
            )}
            {!product && isLive && (
              <p className="notice full">
                New live products start at 0 units in catalogue. Bring units into stock via Opening Balances or a Purchase bill.
              </p>
            )}
          </div>
          {product && (
            <p className="notice spaced">
              Use a purchase, return or stock adjustment to change quantities. Editing product details keeps stock history intact.
            </p>
          )}
          {error && <p className="error">{error}</p>}
        </div>
        <div className="form-actions">
          <Btn secondary onClick={() => page ? requestDiscardChanges(onClose, document.querySelector<HTMLElement>('[data-unsaved-scope="product-form"]')) : onClose()}>
            Cancel
          </Btn>
          <Btn disabled={saving} type="submit">
            {saving ? 'Saving…' : 'Save product'}
          </Btn>
        </div>
      </form>
    </ProductFrame>
  );
}

export default function Inventory({id}: {id?: string}) {
  const router = useRouter();
  const {
    state,
    setState,
    notify,
    isLive,
    role,
    openingStatus,
    refreshMasterData,
    adjustProductStockApi,
    archiveProductApi,
    restoreProductApi,
    fetchProductsPage,
    quarantineStockApi,
    restoreStockApi,
    fetchInventoryLotsApi,
    fetchInventorySerialsApi,
    fetchInventoryMovementsApi,
    fetchPurchasesPage,
    fetchAuditHistoryApi,
  } = useStore();
  const [q, setQ] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  useEffect(() => {const timer = window.setTimeout(() => setDebouncedSearch(q.trim()), 250); return () => window.clearTimeout(timer);}, [q]);
  const [category, setCategory] = useState('All');
  const [stock, setStock] = useState('All stock');
  const [excelDialog, setExcelDialog] = useState<'import' | 'export' | null>(null);
  const [selectedProducts, setSelectedProducts] = useState<string[]>([]);
  const [excelRevision, setExcelRevision] = useState(0);
  const [edit, setEdit] = useState(false);
  const [adjust, setAdjust] = useState(false);
  const [page, setPage] = useState(1);
  const [serverData, setServerData] = useState<{records: any[]; total: number; totalPages: number} | null>(null);
  const [inventorySummary, setInventorySummary] = useState<any>(null);
  const [inventorySummaryError, setInventorySummaryError] = useState('');
  const [detailProduct, setDetailProduct] = useState<Product | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Phase 3.5 Product Detail Tabs State
  const [detailTab, setDetailTab] = useState<'Overview' | 'Stock lots' | 'Serial units' | 'Stock movements' | 'Purchase sources' | 'Audit history'>('Overview');

  // Lots state
  const [lots, setLots] = useState<any[]>([]);
  const [lotPage, setLotPage] = useState(1);
  const [lotTotalPages, setLotTotalPages] = useState(1);
  const [lotTotal, setLotTotal] = useState(0);
  const [lotLoading, setLotLoading] = useState(false);
  const [lotError, setLotError] = useState('');

  // Serials state
  const [liveSerials, setLiveSerials] = useState<any[]>([]);
  const [serialPage, setSerialPage] = useState(1);
  const [serialTotalPages, setSerialTotalPages] = useState(1);
  const [serialTotal, setSerialTotal] = useState(0);
  const [serialLoading, setSerialLoading] = useState(false);
  const [serialError, setSerialError] = useState('');

  // Movements state
  const [liveMovements, setLiveMovements] = useState<any[]>([]);
  const [movPage, setMovPage] = useState(1);
  const [movTotalPages, setMovTotalPages] = useState(1);
  const [movTotal, setMovTotal] = useState(0);
  const [movLoading, setMovLoading] = useState(false);
  const [movError, setMovError] = useState('');

  // Purchase sources state
  const [sources, setSources] = useState<any[]>([]);
  const [sourcePage, setSourcePage] = useState(1);
  const [sourceTotalPages, setSourceTotalPages] = useState(1);
  const [sourceTotal, setSourceTotal] = useState(0);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState('');

  // Audit history state
  const [audits, setAudits] = useState<any[]>([]);
  const [auditPage, setAuditPage] = useState(1);
  const [auditTotalPages, setAuditTotalPages] = useState(1);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');

  // Condition modals state
  const [quarantineModal, setQuarantineModal] = useState<{open: boolean; lot: any | null}>({open: false, lot: null});
  const [restoreModal, setRestoreModal] = useState<{open: boolean; lot: any | null}>({open: false, lot: null});
  const [conditionQty, setConditionQty] = useState(1);
  const [conditionReason, setConditionReason] = useState('');
  const [conditionSerials, setConditionSerials] = useState('');
  const [conditionBusy, setConditionBusy] = useState(false);

  const p = detailProduct || state.products.find((p) => p.id === id);
  const [delta, setDelta] = useState(1);
  const [reason, setReason] = useState('');
  const [serialText, setSerialText] = useState('');
  const [adjusting, setAdjusting] = useState(false);
  const [adjustCostMode, setAdjustCostMode] = useState<'Inclusive' | 'Exclusive'>('Inclusive');
  const [adjustUnitCost, setAdjustUnitCost] = useState<number | ''>('');

  const openStockAdjustment = () => {
    setDelta(1);
    setReason('Missed opening stock / physical count correction');
    setSerialText('');
    setAdjustCostMode('Inclusive');
    setAdjustUnitCost(p?.cost ?? '');
    setAdjust(true);
  };

  const loadLots = () => {
    if (!isLive || !id || id === 'new') return;
    setLotLoading(true);
    setLotError('');
    fetchInventoryLotsApi({productId: id, page: lotPage, limit: 10})
      .then((res: any) => {
        setLots(res.lots || res.records || []);
        setLotTotalPages(res.totalPages || 1);
        setLotTotal(res.total || 0);
      })
      .catch((err: any) => setLotError(err.message || 'Failed to load stock lots.'))
      .finally(() => setLotLoading(false));
  };

  const loadSerials = () => {
    if (!isLive || !id || id === 'new') return;
    setSerialLoading(true);
    setSerialError('');
    fetchInventorySerialsApi({productId: id, page: serialPage, limit: 15})
      .then((res: any) => {
        setLiveSerials(res.serials || res.records || []);
        setSerialTotalPages(res.totalPages || 1);
        setSerialTotal(res.total || 0);
      })
      .catch((err: any) => setSerialError(err.message || 'Failed to load serial units.'))
      .finally(() => setSerialLoading(false));
  };

  const loadMovements = () => {
    if (!isLive || !id || id === 'new') return;
    setMovLoading(true);
    setMovError('');
    fetchInventoryMovementsApi({productId: id, page: movPage, limit: 10})
      .then((res: any) => {
        setLiveMovements(res.movements || res.records || []);
        setMovTotalPages(res.totalPages || 1);
        setMovTotal(res.total || 0);
      })
      .catch((err: any) => setMovError(err.message || 'Failed to load stock movements.'))
      .finally(() => setMovLoading(false));
  };

  const loadSources = () => {
    if (!isLive || !id || id === 'new') return;
    setSourceLoading(true);
    setSourceError('');
    fetchPurchasesPage({productId: id, page: sourcePage, limit: 10})
      .then((res: any) => {
        setSources(res.records || []);
        setSourceTotalPages(res.totalPages || 1);
        setSourceTotal(res.total || 0);
      })
      .catch((err: any) => setSourceError(err.message || 'Failed to load purchase sources.'))
      .finally(() => setSourceLoading(false));
  };

  const loadAudits = () => {
    if (!isLive || !id || id === 'new') return;
    setAuditLoading(true);
    setAuditError('');
    fetchAuditHistoryApi({entityType: 'Product', entityId: id, page: auditPage, limit: 10})
      .then((res: any) => {
        setAudits(res.records || res.history || res.items || []);
        setAuditTotalPages(res.totalPages || 1);
        setAuditTotal(res.total || 0);
      })
      .catch((err: any) => setAuditError(err.message || 'Failed to load audit history.'))
      .finally(() => setAuditLoading(false));
  };

  useEffect(() => {
    if (isLive && id && id !== 'new') {
      loadLots();
    }
  }, [isLive, id, lotPage]);

  useEffect(() => {
    if (isLive && id && id !== 'new') {
      loadSerials();
    }
  }, [isLive, id, serialPage]);

  useEffect(() => {
    if (isLive && id && id !== 'new') {
      loadMovements();
    }
  }, [isLive, id, movPage]);

  useEffect(() => {
    if (isLive && id && id !== 'new' && detailTab === 'Purchase sources') {
      loadSources();
    }
  }, [isLive, id, detailTab, sourcePage]);

  useEffect(() => {
    if (isLive && id && id !== 'new' && detailTab === 'Audit history') {
      loadAudits();
    }
  }, [isLive, id, detailTab, auditPage]);

  useEffect(() => {
    setPage(1);
  }, [q, category, stock]);

  useEffect(() => {
    if (!isLive || id) return;
    let active = true;
    setInventorySummaryError('');
    fetch('/api/master/products/summary', {cache: 'no-store'})
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not load inventory overview.');
        if (active) setInventorySummary(data);
      })
      .catch((error) => {
        if (active) setInventorySummaryError(error instanceof Error ? error.message : 'Could not load inventory overview.');
      });
    return () => { active = false; };
  }, [isLive, id, excelRevision]);

  useEffect(() => {
    if (isLive && !id) {
      let active = true;
      setListLoading(true);setListError('');
      fetchProductsPage({
        page,
        limit: 10,
        q: debouncedSearch || undefined,
        category: category === 'All' ? undefined : category,
        stock: stock === 'Used products' ? 'Used' : stock,
      })
        .then((res) => { if (active) setServerData(res); })
        .catch(() => {if (active) setListError('Could not load inventory. Change a filter or refresh to retry.');})
        .finally(() => {if (active) setListLoading(false);});
      return () => { active = false; };
    }
  }, [isLive, page, debouncedSearch, category, stock, id, fetchProductsPage, excelRevision]);

  useEffect(() => {
    if (!isLive || !id || id === 'new') return;
    let active = true;
    setDetailLoading(true);setDetailProduct(null);
    fetch(`/api/master/products/${encodeURIComponent(id)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('Product not found');
        const data = await res.json(); if (active) setDetailProduct(mapProductFromApi(data));
      })
      .catch(() => {if (active) setDetailProduct(null);})
      .finally(() => {if (active) setDetailLoading(false);});
    return () => {active = false;};
  }, [isLive, id]);

  const list =
    isLive && serverData
      ? serverData.records
      : state.products.filter(
          (p) =>
            (p.name + p.model + p.brand).toLowerCase().includes(q.toLowerCase()) &&
            (category === 'All' || p.category === category) &&
            (stock === 'All stock' || (stock === 'Low stock' ? available(state, p) <= p.low : p.condition === 'Used'))
        );

  if (id === 'new') return <ProductForm page onClose={() => router.push('/inventory')} />;
  if (id && isLive && detailLoading) return <LoadingSkeleton label="Loading product…" variant="detail" />;
  if (id && !p) return <Empty title="Product not found" />;

  const csvRows = p ? [p] : list;
  const availableNow = (product: Product) => product.availableStock ?? available(state, product);
  const exportCsv = () => csvDownload('inventory.csv', [
    ['Product', 'Model', 'Condition', 'On hand', 'Available', 'Price'],
    ...csvRows.map(product => [
      product.name, product.model, product.condition, product.stock, availableNow(product), product.price,
    ]),
  ]);

  return (
    <>
      {p && (
        <Link href="/inventory" className="back-link">
          <ArrowLeft size={14} />
          All inventory
        </Link>
      )}
      <PageHead
        title={p?.name || 'Inventory'}
        description={p ? `${p.id} · ${p.model}` : 'Know what’s in stock, what is available to sell and what needs reordering.'}
        actions={
          <>
            {inventorySpreadsheetImportEnabled && isLive && openingStatus?.isFinalized === false && !p && <Btn secondary onClick={() => setExcelDialog('import')}>
              <Upload size={16} /> Import opening products
            </Btn>}
            <Btn secondary onClick={isLive ? () => setExcelDialog('export') : exportCsv}>
              <Download size={16} />
              {p && isLive ? 'Export this product' : 'Export'}
            </Btn>
            {p && (
              isLive && (p as any).status === 'Archived' ? (
                <Btn
                  secondary
                  onClick={async () => {
                    if (confirm(`Restore product "${p.name}" to active?`)) {
                      await restoreProductApi(p.id);
                    }
                  }}
                >
                  Restore to active
                </Btn>
              ) : (
                <Btn
                  secondary
                  onClick={async () => {
                    if (confirm(`Archive product "${p.name}"?`)) {
                      const ok = await archiveProductApi(p.id);
                      if (ok) router.push('/inventory');
                    }
                  }}
                >
                  Archive
                </Btn>
              )
            )}
            <Btn onClick={() => (p ? setEdit(true) : router.push('/inventory/new'))}>
              {p ? <Pencil size={16} /> : <Plus size={16} />} {p ? 'Edit product' : 'Add product'}
            </Btn>
          </>
        }
      />
      {!p && (
        <div className="notice">
          Add product creates its catalogue details. New purchase records the supplier bill and brings units into stock when received.
          Start new products at zero stock, then receive a purchase.{' '}
          <Link className="text-link" href="/purchases/new">
            New purchase
          </Link>
        </div>
      )}
      {p ? (
        <div className="stack spaced">
          <div className="tabs">
            {(['Overview', 'Stock lots', 'Serial units', 'Stock movements', 'Purchase sources', 'Audit history'] as const).map((t) => (
              <button
                key={t}
                type="button"
                className={detailTab === t ? 'active' : ''}
                onClick={() => setDetailTab(t)}
              >
                {t}
              </button>
            ))}
          </div>

          {detailTab === 'Overview' && (
            <div className="detail-grid">
              <div className="stack">
                <Card title="Stock position">
                  <div className="stock-position">
                    <div>
                      <small>On hand</small>
                      <strong>{p.stock}</strong>
                    </div>
                    <div>
                      <small>Available to sell</small>
                      <strong className="positive">{available(state, p)}</strong>
                    </div>
                    {isLive && (
                      <div>
                        <small>Defective</small>
                        <strong className={lots.reduce((acc, l) => acc + (l.quantityDefective || 0), 0) > 0 ? 'error' : ''}>
                          {lots.reduce((acc, l) => acc + (l.quantityDefective || 0), 0)}
                        </strong>
                      </div>
                    )}
                  </div>
                  <div className="body-pad actions">
                    <Link className="btn" href="/purchases/new">
                      Receive through purchase
                    </Link>
                    <Btn secondary onClick={openStockAdjustment}>
                      Adjust stock
                    </Btn>
                  </div>
                </Card>
                <Card title="Warranty coverage">
                  <p className="body-pad">
                    {p.condition === 'Used' ? 'Shop' : 'Manufacturer'} warranty is recorded automatically when this product is sold.
                  </p>
                  <Link className="card-bottom-link" href="/warranty">
                    View warranty records <ArrowUpRight size={16} />
                  </Link>
                </Card>
              </div>
              <div className="stack">
                <Card title="Product details" sub="Purchase reference is the catalogue default. Actual prices may differ by stock lot.">
                  <dl className="detail-list">
                    {Object.entries({
                      Category: p.category,
                      Brand: p.brand,
                      Condition: p.condition,
                      'Inventory tracking': p.isSerialTracked ? 'Serial tracked' : 'Quantity tracked',
                      HSN: p.hsn,
                      'Selling price incl. GST': money(p.price),
                      'Purchase reference incl. GST': money(p.cost),
                      'Purchase reference before GST': money(lineTotal({qty: 1, rate: p.cost, tax: p.tax, discount: 0}, true).base),
                      GST: p.tax + '%',
                      Warranty: p.warranty + ' months',
                      'Reorder level': p.low,
                      Supplier: state.suppliers.find((s) => s.id === p.supplier)?.name || 'None',
                    }).map(([k, v]) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ))}
                  </dl>
                </Card>
              </div>
            </div>
          )}

          {detailTab === 'Stock lots' && (
            <Card title="Stock lots & condition isolation" sub="Purchase prices use the supplier bill when available. Opening-stock estimates are labelled. Stock valuation and profit costs are unchanged.">
              {lotError ? (
                <div className="body-pad stack">
                  <p className="error">{lotError}</p>
                  <Btn secondary onClick={loadLots}>Retry</Btn>
                </div>
              ) : (
                <>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Lot Number</th>
                          <th>Sellable</th>
                          <th>Defective</th>
                          <th>On Hand</th><th>Removed / written off</th>
                          <th>Stock cost / unit</th><th>Purchase price / unit</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lots.map((lot) => (
                          <tr key={lot._id || lot.id || lot.lotNumber}>
                            <td>
                              <strong>{lot.lotNumber || lot._id}</strong>
                              <small>{lot.sourceReference || '—'}</small>
                              {lot.receivedDate && <small>Received {dateLabel(lot.receivedDate)}</small>}
                              <small>{lot.settlementStatus || lot.lotType || ''}</small>
                            </td>
                            <td className="positive">{lot.quantitySellable ?? lot.quantityRemaining ?? 0}</td>
                            <td style={{color: (lot.quantityDefective || 0) > 0 ? 'var(--error, #e53935)' : undefined}}>
                              {lot.quantityDefective || 0}
                            </td>
                            <td>{(lot.quantitySellable ?? lot.quantityRemaining ?? 0) + (lot.quantityReserved || 0) + (lot.quantityDefective || 0)}</td><td>{lot.quantityRemoved ?? 0}</td>
                            <td>{money((lot.costPaise || 0) / 100)}<small>{lot.costBasis === 'IncludingGST' ? 'Includes non-recoverable GST' : lot.costBasis === 'ExcludingRecoverableGST' ? 'Before recoverable GST' : 'Recorded stock cost'}</small></td>
                            <td className="wrap-cell">{lot.purchasePricing ? <>
                              <strong>{money(lot.purchasePricing.includingGstPaise / 100)} incl. GST{lot.purchasePricing.estimated ? ' (estimate)' : ''}</strong>
                              {lot.purchasePricing.beforeGstPaise != null && <small>Before GST {money(lot.purchasePricing.beforeGstPaise / 100)}</small>}
                              {lot.purchasePricing.taxBasisPoints != null && <small>GST {lot.purchasePricing.taxBasisPoints / 100}%</small>}
                              <small>{lot.purchasePricing.source}</small>
                            </> : <span>Original purchase price unavailable</span>}</td>
                            <td>
                              <div style={{display: 'flex', gap: '0.5rem'}}>
                                {(lot.quantitySellable ?? lot.quantityRemaining ?? 0) > 0 && (
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => {
                                      setConditionQty(1);
                                      setConditionReason('');
                                      setConditionSerials('');
                                      setQuarantineModal({open: true, lot});
                                    }}
                                  >
                                    Mark defective
                                  </button>
                                )}
                                {(lot.quantityDefective || 0) > 0 && (
                                  <button
                                    type="button"
                                    className="link-button"
                                    onClick={() => {
                                      setConditionQty(1);
                                      setConditionReason('');
                                      setConditionSerials('');
                                      setRestoreModal({open: true, lot});
                                    }}
                                  >
                                    Restore
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                        {!lots.length && (
                          <tr>
                            <td colSpan={7} className="muted body-pad">
                              {lotLoading ? 'Loading stock lots…' : 'No specific stock lots recorded for this product yet.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {isLive && lotTotalPages > 1 && (
                    <div className="table-footer" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                      <span>Page {lotPage} of {lotTotalPages} ({lotTotal} lots)</span>
                      <div style={{display: 'flex', gap: '0.5rem'}}>
                        <Btn secondary disabled={lotPage <= 1 || lotLoading} onClick={() => setLotPage((p) => p - 1)}>Previous</Btn>
                        <Btn secondary disabled={lotPage >= lotTotalPages || lotLoading} onClick={() => setLotPage((p) => p + 1)}>Next</Btn>
                      </div>
                    </div>
                  )}
                </>
              )}
            </Card>
          )}

          {detailTab === 'Serial units' && (
            <Card title="Serial numbers">
              {serialError ? (
                <div className="body-pad stack">
                  <p className="error">{serialError}</p>
                  <Btn secondary onClick={loadSerials}>Retry</Btn>
                </div>
              ) : (
                <>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Serial number</th>
                          <th>Lot / Reference</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(isLive ? liveSerials : (p.serials || [])).map((entry: any) => {
                          const serial = typeof entry === 'string' ? entry : entry.serialOriginal;
                          const ref = typeof entry === 'string' ? '' : (entry.lot?.sourceReference || entry.sourceReference || '—');
                          const st = typeof entry === 'string'
                            ? (state.reservations.some((r) => activeReservation(r) && r.serials.includes(serial)) ? 'Unavailable' : 'Available')
                            : entry.status;
                          return (
                            <tr key={entry._id || serial}>
                              <td><strong>{serial}</strong></td>
                              <td><small>{ref}</small></td>
                              <td><Badge>{st}</Badge></td>
                            </tr>
                          );
                        })}
                        {!(isLive ? liveSerials.length : p.serials?.length) && (
                          <tr>
                            <td colSpan={3} className="muted body-pad">
                              {serialLoading
                                ? 'Loading serials…'
                                : p.isSerialTracked
                                  ? 'No serial units have been received for this product yet.'
                                  : 'This product uses quantity tracking, so it has no per-unit serial records.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {isLive && serialTotalPages > 1 && (
                    <div className="table-footer" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                      <span>Page {serialPage} of {serialTotalPages} ({serialTotal} serials)</span>
                      <div style={{display: 'flex', gap: '0.5rem'}}>
                        <Btn secondary disabled={serialPage <= 1 || serialLoading} onClick={() => setSerialPage((p) => p - 1)}>Previous</Btn>
                        <Btn secondary disabled={serialPage >= serialTotalPages || serialLoading} onClick={() => setSerialPage((p) => p + 1)}>Next</Btn>
                      </div>
                    </div>
                  )}
                </>
              )}
            </Card>
          )}

          {detailTab === 'Stock movements' && (
            <Card title="Stock movements">
              {movError ? (
                <div className="body-pad stack">
                  <p className="error">{movError}</p>
                  <Btn secondary onClick={loadMovements}>Retry</Btn>
                </div>
              ) : (
                <>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Reason</th>
                          <th>On Hand Δ</th>
                          <th>Sellable Δ</th>
                          <th>Defective Δ</th>
                          <th>Reference</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(isLive ? liveMovements : state.movements.filter((m) => m.productId === p.id)).map((m: any) => {
                          const onHand = m.onHandDelta !== undefined ? m.onHandDelta : m.qty;
                          const sellable = m.sellableDelta !== undefined ? m.sellableDelta : (m.qty > 0 ? m.qty : 0);
                          const defective = m.defectiveDelta !== undefined ? m.defectiveDelta : 0;
                          return (
                            <tr key={m.id || m._id}>
                              <td>{dateLabel(m.date || m.createdAt)}</td>
                              <td>{m.reason}</td>
                              <td className={onHand > 0 ? 'positive' : onHand < 0 ? 'error' : ''}>
                                {onHand > 0 ? `+${onHand}` : onHand}
                              </td>
                              <td className={sellable > 0 ? 'positive' : sellable < 0 ? 'error' : ''}>
                                {sellable > 0 ? `+${sellable}` : sellable}
                              </td>
                              <td className={defective > 0 ? 'error' : ''}>
                                {defective > 0 ? `+${defective}` : defective}
                              </td>
                              <td>{m.reference || '—'}</td>
                            </tr>
                          );
                        })}
                        {!(isLive ? liveMovements.length : state.movements.filter((m) => m.productId === p.id).length) && (
                          <tr>
                            <td colSpan={6} className="muted body-pad">
                              {movLoading ? 'Loading stock movements…' : 'No stock movements recorded for this product.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {isLive && movTotalPages > 1 && (
                    <div className="table-footer" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                      <span>Page {movPage} of {movTotalPages} ({movTotal} movements)</span>
                      <div style={{display: 'flex', gap: '0.5rem'}}>
                        <Btn secondary disabled={movPage <= 1 || movLoading} onClick={() => setMovPage((p) => p - 1)}>Previous</Btn>
                        <Btn secondary disabled={movPage >= movTotalPages || movLoading} onClick={() => setMovPage((p) => p + 1)}>Next</Btn>
                      </div>
                    </div>
                  )}
                </>
              )}
            </Card>
          )}

          {detailTab === 'Purchase sources' && (
            <Card title="Purchase sources & settlement status">
              {sourceError ? (
                <div className="body-pad stack">
                  <p className="error">{sourceError}</p>
                  <Btn secondary onClick={loadSources}>Retry</Btn>
                </div>
              ) : (
                <>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Purchase</th>
                          <th>Supplier</th>
                          <th>Ordered</th>
                          <th>Received</th>
                          <th>Rate</th>
                          <th>Line Paid</th>
                          <th>Line Due</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(isLive ? sources : state.purchases.filter((b) => b.lines.some((l) => l.productId === p.id))).map((b: any) => {
                          const matchingLines = (b.lines || []).filter((l: any) => l.productId === p.id);
                          const supplierName = b.supplierSnapshot?.name || state.suppliers.find((s) => s.id === b.supplierId)?.name || 'Supplier';
                          return matchingLines.map((l: any, lidx: number) => (
                            <tr key={(b._id || b.id) + '-' + (l.clientLineKey || lidx)}>
                              <td>
                                <Link className="text-link" href={'/purchases/' + (b._id || b.id)}>
                                  {b.purchaseNumber || b.id}
                                </Link>
                                <small>{b.billStatus || b.status} · {dateLabel(b.orderDate || b.date)}</small>
                              </td>
                              <td>
                                <Link href={'/suppliers/' + b.supplierId}>
                                  {supplierName}
                                </Link>
                              </td>
                              <td>{l.quantityOrdered ?? l.qty}</td>
                              <td>{l.quantityReceived ?? (b.status === 'Received' ? l.qty : 0)}</td>
                              <td>{money(l.unitCostPaise ? l.unitCostPaise / 100 : l.rate)}</td>
                              <td>{money((l.paidPaise || 0) / 100)}</td>
                              <td>
                                {(l.duePaise || 0) > 0 ? (
                                  <strong className="error">{money(l.duePaise / 100)}</strong>
                                ) : (
                                  <Badge>Paid</Badge>
                                )}
                              </td>
                            </tr>
                          ));
                        })}
                        {!(isLive ? sources.length : state.purchases.filter((b) => b.lines.some((l) => l.productId === p.id)).length) && (
                          <tr>
                            <td colSpan={7} className="muted body-pad">
                              {sourceLoading ? 'Loading purchase sources…' : 'No purchase sources linked to this product.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {isLive && sourceTotalPages > 1 && (
                    <div className="table-footer" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                      <span>Page {sourcePage} of {sourceTotalPages} ({sourceTotal} purchases)</span>
                      <div style={{display: 'flex', gap: '0.5rem'}}>
                        <Btn secondary disabled={sourcePage <= 1 || sourceLoading} onClick={() => setSourcePage((p) => p - 1)}>Previous</Btn>
                        <Btn secondary disabled={sourcePage >= sourceTotalPages || sourceLoading} onClick={() => setSourcePage((p) => p + 1)}>Next</Btn>
                      </div>
                    </div>
                  )}
                </>
              )}
            </Card>
          )}

          {detailTab === 'Audit history' && (
            <Card title="Product audit history">
              {auditError ? (
                <div className="body-pad stack">
                  <p className="error">{auditError}</p>
                  <Btn secondary onClick={loadAudits}>Retry</Btn>
                </div>
              ) : (
                <>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Date & Time</th>
                          <th>Action</th>
                          <th>User</th>
                          <th>Description</th>
                        </tr>
                      </thead>
                      <tbody>
                        {audits.map((a: any) => (
                          <tr key={a._id || a.id || a.timestamp}>
                            <td>{dateLabel(a.timestamp || a.createdAt)}</td>
                            <td><Badge>{a.action || a.eventType}</Badge></td>
                            <td>{a.actorEmail || a.userId || 'System'}</td>
                            <td>{a.description || a.details || '—'}</td>
                          </tr>
                        ))}
                        {!audits.length && (
                          <tr>
                            <td colSpan={4} className="muted body-pad">
                              {auditLoading ? 'Loading audit history…' : 'No audit entries found for this product.'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {isLive && auditTotalPages > 1 && (
                    <div className="table-footer" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                      <span>Page {auditPage} of {auditTotalPages} ({auditTotal} audit events)</span>
                      <div style={{display: 'flex', gap: '0.5rem'}}>
                        <Btn secondary disabled={auditPage <= 1 || auditLoading} onClick={() => setAuditPage((p) => p - 1)}>Previous</Btn>
                        <Btn secondary disabled={auditPage >= auditTotalPages || auditLoading} onClick={() => setAuditPage((p) => p + 1)}>Next</Btn>
                      </div>
                    </div>
                  )}
                </>
              )}
            </Card>
          )}
        </div>
      ) : (
        <>
          <section className="module-overview" aria-label="Inventory overview">
            <div className="module-overview-head">
              <div><span>Inventory overview</span><h2>Current stock position</h2></div>
              {inventorySummaryError && <span className="error">{inventorySummaryError}</span>}
            </div>
            <div className="module-overview-grid">
              <div className="module-metric neutral"><Boxes size={18}/><span>Products</span><strong>{isLive ? (inventorySummary?.productCount ?? '…') : state.products.length}</strong><small>Active catalogue items</small></div>
              <div className="module-metric info"><Package size={18}/><span>Units on hand</span><strong>{isLive ? (inventorySummary?.unitsOnHand ?? '…') : state.products.reduce((a, product) => a + product.stock, 0)}</strong><small>Sellable, reserved and defective units</small></div>
              <div className="module-metric success"><PackageCheck size={18}/><span>Available to sell</span><strong>{isLive ? (inventorySummary?.availableToSell ?? '…') : state.products.reduce((a, product) => a + available(state, product), 0)}</strong><small>Units ready for a new invoice</small></div>
              <div className="module-metric warning"><TriangleAlert size={18}/><span>Needs restocking</span><strong>{isLive ? (inventorySummary?.lowStockCount ?? '…') : state.products.filter((product) => available(state, product) <= product.low).length}</strong><small>{inventorySummary ? `${inventorySummary.outOfStockCount} out of stock · ${inventorySummary.defectiveUnits} defective` : 'At or below the restock alert level'}</small></div>
            </div>
          </section>
          <Card>
            <div className="toolbar">
              <SearchBox value={q} onChange={setQ} placeholder="Search product, brand or model…" />
              <select aria-label="Product category" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option>All</option>
                {Array.from(new Set([...categories,...state.products.map(p => p.category)])).map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
              <select aria-label="Stock filter" value={stock} onChange={(e) => setStock(e.target.value)}>
                <option>All stock</option>
                <option>Low stock</option>
                <option>Used products</option>
              </select>
              {isLive && selectedProducts.length > 0 && <div className="actions">
                <Btn secondary onClick={() => setExcelDialog('export')}>Export selected ({selectedProducts.length})</Btn>
                <Btn secondary onClick={() => setSelectedProducts([])}>Clear selection</Btn>
              </div>}
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {isLive && <th scope="col">Select</th>}
                    <th>Product</th>
                    <th>Category</th>
                    <th>Condition</th>
                    <th>Price incl. GST</th>
                    <th>On hand</th>
                    <th>Available</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={p.id} data-record-href={'/inventory/' + p.id}>
                      {isLive && <td><input type="checkbox" aria-label={'Select ' + p.name}
                        checked={selectedProducts.includes(p.id)}
                        disabled={selectedProducts.length >= maxSelectedForWorkbook && !selectedProducts.includes(p.id)}
                        title={selectedProducts.length >= maxSelectedForWorkbook ? 'Export up to 200 selected products at a time.' : undefined}
                        onChange={event => {
                          const checked = event.target.checked;
                          setSelectedProducts(current => checked ? [...current, p.id] : current.filter(id => id !== p.id));
                        }} /></td>}
                      <td>
                        <Link className="customer-cell" href={'/inventory/' + p.id}>
                          <div className="product-icon">
                            <Package size={19} />
                          </div>
                          <div>
                            <strong>{p.name}</strong>
                            <small>{p.model}</small>
                          </div>
                        </Link>
                      </td>
                      <td>{p.category}</td>
                      <td>
                        <Badge>{p.condition}</Badge>
                      </td>
                      <td className="amount">{money(p.price)}</td>
                      <td>{p.stock}</td>
                      <td>
                        <Badge>{availableNow(p) <= p.low ? `${availableNow(p)} · Low` : String(availableNow(p))}</Badge>
                      </td>
                      <td>
                        <Link href={'/inventory/' + p.id} aria-label={'View ' + p.name}>
                          <ArrowUpRight size={16} />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {listError && <div role="alert" className="notice">{listError}</div>}{!list.length && (listLoading ? <LoadingSkeleton compact label="Loading inventory…" /> : <Empty />)}
            <div className="table-footer">
              <span>
                {isLive && serverData
                  ? `Showing ${list.length} of ${serverData.total} products`
                  : `${list.length} products · All matching records shown`}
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
          </Card>
        </>
      )}
      {inventorySpreadsheetImportEnabled && !openingStatus?.isFinalized && excelDialog === 'import' && <InventoryImportDialog
        openingFinalized={Boolean(openingStatus?.isFinalized)}
        onClose={() => setExcelDialog(null)}
        onApplied={() => {
          setExcelRevision(revision => revision + 1);
          void refreshMasterData();
        }}
      />}
      {excelDialog === 'export' && <InventoryExportDialog
        filters={{query: q, category, stock, productId: p?.id, selectedIds: selectedProducts}}
        profitUnlocked={role === 'Owner'}
        onClose={() => setExcelDialog(null)}
        onCsv={exportCsv}
      />}
      {edit && <ProductForm product={p} onClose={() => setEdit(false)} />}
      {adjust && p && (
        <Modal title="Stock adjustment" onClose={() => setAdjust(false)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (isLocked(state, businessDate())) {
                notify('Today is closed. Stock changes are read-only.');
                return;
              }
              if (!Number.isInteger(delta) || delta === 0 || p.stock + delta < reserved(state, p.id)) {
                notify('Adjustment cannot remove stock that is already unavailable.');
                return;
              }
              const adjustmentCost = delta > 0
                ? lineTotal({qty: 1, rate: Number(adjustUnitCost), tax: p.tax || 0, discount: 0}, adjustCostMode === 'Inclusive')
                : null;
              if (delta > 0 && (adjustUnitCost === '' || !Number.isFinite(Number(adjustUnitCost)) || Number(adjustUnitCost) < 0)) {
                notify('Enter the actual unit cost for the stock being added.');
                return;
              }
              const serials = serialText
                .split(/[\n,]+/)
                .map((s) => s.trim())
                .filter(Boolean);
              const tracked = !!p.isSerialTracked;
              if (tracked && (serials.length !== Math.abs(delta) || new Set(serials).size !== serials.length)) {
                notify('Enter one unique serial number for each unit adjusted.');
                return;
              }
              setAdjusting(true);
              if (isLive) {
                const ok = await adjustProductStockApi(p.id, delta, serials, reason,
                  adjustmentCost ? {unitCostPaise: Math.round(adjustmentCost.base * 100)} : undefined);
                setAdjusting(false);
                if (ok) setAdjust(false);
                return;
              }
              const held = state.reservations.filter(activeReservation).flatMap((r) => r.serials);
              if (
                tracked &&
                (delta < 0
                  ? serials.some((n) => !p.serials.includes(n) || held.includes(n))
                  : serials.some((n) => state.products.some((x) => x.serials.includes(n))))
              ) {
                notify('Check serial availability. Unavailable serials cannot be removed.');
                setAdjusting(false);
                return;
              }
              setState((s) => ({
                ...s,
                products: s.products.map((x) =>
                  x.id === p.id
                    ? {
                        ...x,
                        stock: x.stock + delta,
                        serials: tracked
                          ? delta > 0
                            ? [...x.serials, ...serials]
                            : x.serials.filter((n) => !serials.includes(n))
                          : x.serials,
                      }
                    : x
                ),
                movements: [
                  {id: uid('MOV'), date: businessDate(), productId: p.id, qty: delta, reason, reference: 'Manual adjustment'},
                  ...s.movements,
                ],
              }));
              notify('Stock adjustment recorded.');
              setAdjusting(false);
              setAdjust(false);
            }}
          >
            <div className="form-body stack">
              <Field label="Quantity change" hint="Positive adds genuinely new stock. Negative records physical removal / write-off of available stock; it does not reduce supplier dues. Use supplier return for goods sent back, or Mark defective for damaged items still in the shop.">
                <input required type="number" value={delta} onChange={(e) => setDelta(+e.target.value)} />
              </Field>
              {delta > 0 && (
                <div className="form-grid">
                  <Field label="Unit cost type" hint="Choose how the amount on your old bill or stock record is written.">
                    <select value={adjustCostMode} onChange={(e) => setAdjustCostMode(e.target.value as 'Inclusive' | 'Exclusive')}>
                      <option value="Inclusive">Includes GST</option>
                      <option value="Exclusive">Before GST</option>
                    </select>
                  </Field>
                  <Field label="Actual unit cost (₹)" hint="This creates stock only. It does not create a supplier due or payment.">
                    <input required type="number" min="0" step="0.01" value={adjustUnitCost}
                      onChange={(e) => setAdjustUnitCost(e.target.value === '' ? '' : +e.target.value)} />
                  </Field>
                  <p className="muted full">
                    Cost used for profit: <b>{money(lineTotal({qty: 1, rate: Number(adjustUnitCost) || 0, tax: p.tax || 0, discount: 0}, adjustCostMode === 'Inclusive').base)}</b> before GST per unit.
                  </p>
                </div>
              )}
              <Field label="Affected serial numbers">
                <textarea
                  value={serialText}
                  onChange={(e) => setSerialText(e.target.value)}
                  placeholder="One per line; leave blank for quantity-tracked items"
                />
              </Field>
              <Field label="Reason">
                <input required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Physical stock count correction…" />
              </Field>
            </div>
            <div className="form-actions">
              <Btn secondary onClick={() => setAdjust(false)}>
                Cancel
              </Btn>
              <Btn disabled={adjusting} type="submit">
                {adjusting ? 'Recording…' : 'Record adjustment'}
              </Btn>
            </div>
          </form>
        </Modal>
      )}

      {quarantineModal.open && quarantineModal.lot && (
        <Modal
          title={`Mark defective · Lot ${quarantineModal.lot.lotNumber || quarantineModal.lot._id}`}
          onClose={() => setQuarantineModal({open: false, lot: null})}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!conditionReason.trim()) return notify('Reason for quarantine is required.');
              setConditionBusy(true);
              try {
                const res = await quarantineStockApi({
                  lotId: quarantineModal.lot._id || quarantineModal.lot.id,
                  quantity: conditionQty,
                  serials: conditionSerials
                    ? conditionSerials
                        .split(/[\n,]+/)
                        .map((s) => s.trim())
                        .filter(Boolean)
                    : undefined,
                  reason: conditionReason.trim(),
                });
                if (res.success) {
                  notify('Stock marked as defective and removed from sellable quantity.');
                  setQuarantineModal({open: false, lot: null});
                  loadLots();
                  loadMovements();
                } else {
                  notify(res.error || 'Failed to quarantine stock.');
                }
              } finally {
                setConditionBusy(false);
              }
            }}
          >
            <div className="form-body stack">
              <p className="notice">
                Use this when an item is damaged or fails inspection but is still physically in the shop. It cannot be sold until restored or returned to the supplier.
              </p>
              <Field
                label="Quantity to mark defective *"
                hint={`Max sellable available: ${quarantineModal.lot.quantitySellable ?? quarantineModal.lot.quantityRemaining ?? 0}`}
              >
                <input
                  required
                  type="number"
                  min="1"
                  max={quarantineModal.lot.quantitySellable ?? quarantineModal.lot.quantityRemaining ?? 0}
                  value={conditionQty}
                  onChange={(e) => setConditionQty(+e.target.value)}
                />
              </Field>
              <Field label="Serial numbers (optional, one per line)">
                <textarea
                  value={conditionSerials}
                  onChange={(e) => setConditionSerials(e.target.value)}
                  placeholder="Enter specific serials to isolate if serialized..."
                />
              </Field>
              <Field label="Reason *">
                <input
                  required
                  placeholder="Damaged in transit, failed QA, factory defect..."
                  value={conditionReason}
                  onChange={(e) => setConditionReason(e.target.value)}
                />
              </Field>
            </div>
            <div className="form-actions">
              <Btn secondary onClick={() => setQuarantineModal({open: false, lot: null})}>
                Cancel
              </Btn>
              <Btn danger type="submit" disabled={conditionBusy}>
                {conditionBusy ? 'Saving…' : 'Mark defective'}
              </Btn>
            </div>
          </form>
        </Modal>
      )}

      {restoreModal.open && restoreModal.lot && (
        <Modal
          title={`Restore defective stock · Lot ${restoreModal.lot.lotNumber || restoreModal.lot._id}`}
          onClose={() => setRestoreModal({open: false, lot: null})}
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!conditionReason.trim()) return notify('Reason for restoration is required.');
              setConditionBusy(true);
              try {
                const res = await restoreStockApi({
                  lotId: restoreModal.lot._id || restoreModal.lot.id,
                  quantity: conditionQty,
                  serials: conditionSerials
                    ? conditionSerials
                        .split(/[\n,]+/)
                        .map((s) => s.trim())
                        .filter(Boolean)
                    : undefined,
                  reason: conditionReason.trim(),
                });
                if (res.success) {
                  notify('Stock restored from defective back to sellable condition.');
                  setRestoreModal({open: false, lot: null});
                  loadLots();
                  loadMovements();
                } else {
                  notify(res.error || 'Failed to restore stock.');
                }
              } finally {
                setConditionBusy(false);
              }
            }}
          >
            <div className="form-body stack">
              <p className="notice">
                Restoring moves stock from defective condition back into active sellable inventory.
              </p>
              <Field
                label="Quantity to restore *"
                hint={`Max defective available: ${restoreModal.lot.quantityDefective || 0}`}
              >
                <input
                  required
                  type="number"
                  min="1"
                  max={restoreModal.lot.quantityDefective || 0}
                  value={conditionQty}
                  onChange={(e) => setConditionQty(+e.target.value)}
                />
              </Field>
              <Field label="Serial numbers (optional, one per line)">
                <textarea
                  value={conditionSerials}
                  onChange={(e) => setConditionSerials(e.target.value)}
                  placeholder="Enter specific serials to restore if serialized..."
                />
              </Field>
              <Field label="Reason for restoration *">
                <input
                  required
                  placeholder="Repaired, false alarm, supplier replacement verified..."
                  value={conditionReason}
                  onChange={(e) => setConditionReason(e.target.value)}
                />
              </Field>
            </div>
            <div className="form-actions">
              <Btn secondary onClick={() => setRestoreModal({open: false, lot: null})}>
                Cancel
              </Btn>
              <Btn type="submit" disabled={conditionBusy}>
                {conditionBusy ? 'Restoring…' : 'Restore to sellable'}
              </Btn>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
