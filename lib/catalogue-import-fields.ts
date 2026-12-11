export const catalogueFields = {
  id: 'Product ID',
  revision: 'Revision',
  name: 'Name',
  description: 'Description',
  category: 'Category',
  brand: 'Brand',
  condition: 'Condition',
  model: 'Model',
  hsn: 'HSN',
  cost: 'Catalogue purchase cost incl. GST (INR)',
  sellingPrice: 'Selling price incl. GST (INR)',
  priceEntryMode: 'Selling price entry mode',
  tax: 'GST rate (%)',
  low: 'Low stock warning at',
  warranty: 'Warranty months',
  preferredSupplierId: 'Preferred supplier ID',
  isSerialTracked: 'Tracking type',
} as const;

export const catalogueClearToken = '[clear]';

export type CatalogueField = keyof typeof catalogueFields;
export type CatalogueMode = 'add' | 'update';
export type CatalogueValues = Partial<Record<CatalogueField | 'quantity', string>>;
export type CatalogueRow = {
  rowNumber: number;
  values: CatalogueValues;
  status: 'Ready' | 'NeedsDetails' | 'Conflict' | 'Applied';
  errors: string[];
  warnings: string[];
  changes: {field: CatalogueField; previous: string; value: string}[];
  productId?: string;
};

export type CatalogueDraftSummary = {
  id: string;
  mode: CatalogueMode;
  createdAt: string;
  updatedAt: string;
  rowCount: number;
  appliedCount: number;
};

export type CatalogueDraft = CatalogueDraftSummary & {rows: CatalogueRow[]};
