# Opening-only Excel import

Excel imports add new catalogue products and initial stock or old supplier dues while a saved Opening Setup is Draft. Existing product updates through Excel remain disabled. Finalization closes import endpoints. Catalogue and inventory report exports remain available.

## Upload the 10-product sample

1. Keep the existing company and Draft v1. Confirm cash ₹50,000 and bank ₹1,50,000. Save any unsaved opening edits first.
2. Settings → Opening setup → Opening Inventory Lots & Serials → Import product list → Download template.
3. Copy rows 2–11 from the sample-products.xlsx Products sheet into the downloaded template's Products sheet. Preserve headers and the company-specific Instructions sheet. Leave Product ID and Revision blank. The standalone sample intentionally has no company ID and cannot be uploaded unchanged.
4. Upload the company template. Choose Save and preview, review row errors, select the 10 ready rows, then Create selected products. This creates catalogue details with zero stock. Saved import drafts can be resumed. A repeated identical file resumes its existing draft. Existing product names are rejected to prevent duplicate catalogue entries.
5. Close the product import. In the same Opening setup section choose Import Excel → Download template. The Product IDs sheet lists the products created in step 4.
6. Open sample-opening-stock.xlsx. Fill its Product ID column using those actual IDs in the row order below. Do not add extra columns. Blank Received date uses your selected cutoff. Serial values are synthetic test identifiers.
7. Import that completed opening-stock file. Preview rows. Fix all errors before adding. Click Add 10 ready rows. These append to the draft without changing cash, bank, existing dues, existing lots or numbering values.
8. Save draft, reopen and check all quantities and serials. Do not add the same file twice. No actual stock or ledger movements exist yet.
9. Finalize only after confirming the whole company opening position. Finalization posts lots, serials, cash, bank and old dues in one transaction. Billing begins after the cutoff.

| Opening-stock row | Product | Quantity | Unit cost before GST | Serial count |
| --- | --- | ---: | ---: | ---: |
| 2 | SAMPLE Opening Laptop | 2 | ₹20,000 | 2 |
| 3 | SAMPLE Opening Mouse | 10 | ₹300 | 0 |
| 4 | SAMPLE Opening SSD | 3 | ₹2,000 | 3 |
| 5 | SAMPLE Opening Keyboard | 5 | ₹600 | 0 |
| 6 | SAMPLE Opening Monitor | 2 | ₹6,500 | 2 |
| 7 | SAMPLE Opening Printer | 1 | ₹10,000 | 1 |
| 8 | SAMPLE Opening RAM | 4 | ₹1,200 | 0 |
| 9 | SAMPLE Opening USB Cable | 15 | ₹80 | 0 |
| 10 | SAMPLE Opening Router | 2 | ₹1,500 | 2 |
| 11 | SAMPLE Opening Used Laptop | 1 | ₹12,000 | 1 |

Expected sample totals: 10 products, 45 units, 11 serials, stock cost ₹96,000 before GST. With cash ₹50,000, bank ₹1,50,000 and no customer or supplier dues, net opening working capital is ₹2,96,000. Existing opening rows change these totals. These are synthetic tax/HSN examples, not classification recommendations for actual products.

## Manual checks

- Product import leaves the saved opening draft version and balances unchanged. Importing stock only appends rows. Save draft intentionally increments its version.
- Create products before importing quantities. Existing products can be used directly by ID without recreating them.
- Blank preferred supplier is allowed. Enter outstanding supplier bills separately under Import Excel in Supplier Opening Payables. Already-paid old purchases do not create a new payable or payment.
- Verify both quantity-tracked products and serial-tracked products. Missing, duplicate or extra serials must fail. Serial count must match quantity.
- Wrong company workbook, unknown product/supplier ID, archived product, fractional/negative stock, malformed workbook, changed headers, future received dates, zero unpaid bill, duplicate supplier reference and duplicate saved stock must show errors.
- Preview never posts inventory. Fix all row errors before Add becomes available. A change in cutoff requires another preview.
- Resume a product import without recreating applied rows. Each apply accepts at most 25 products. For larger files apply batches until complete.
- After finalization, import actions are hidden and direct requests reject. Use Purchases for new stock. Exports remain available. Existing manual workflows remain unchanged.
- Do not finalize sample stock in a company intended for real shop balances unless you intend to keep the samples.

## Validation performed

`npm run typecheck` passed. `node tests/opening-excel.integration.mjs` passed 18 grouped integration checks using a separate localhost MongoDB replica set and isolated synthetic company. Tests cover preserved Draft v1 balances/numbering, 10-product creation with zero stock, repeated uploads/apply, wrong-company files, formulas, invalid/oversized files, stock/serial/date validation, old supplier dues, duplicate saved rows, row limits, stale edits, blocked update drafts, tenant isolation, one-time finalization and locked import endpoints. Test fixtures are removed afterward.

No live company data was seeded, migrated, finalized or reset. Browser interaction, mobile layout and production deployment were not exercised in this change. Concurrent product apply and opening finalization share a transaction write on the opening setup document so imports recheck status on retry.
