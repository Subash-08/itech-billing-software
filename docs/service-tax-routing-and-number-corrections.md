# Service billing and invoice number corrections

## What changed

New service bills now default to Non-GST. An entered service price of ₹500 stays ₹500 and uses the Service Invoice design and SRV sequence. Explicit GST service bills use the GST Sales Invoice design and share the INV sequence with GST goods sales. They remain classified as Service in reports.

| Selection | Entered rate | GST example | Bill total | Number series / design |
| --- | ---: | --- | ---: | --- |
| Service, Non-GST | ₹500 | None | ₹500 | SRV / Service Invoice |
| Service, GST, exclusive | ₹500 | 18%, added separately | ₹590 | INV / GST Sales Invoice |
| Service, GST, inclusive | ₹500 | 18%, already included | ₹500 | INV / GST Sales Invoice |
| Service, Mixed | Per-line values | Each line keeps its treatment | Calculated per line | INV / GST-capable design |
| Goods, all Non-GST | Per-line values | None | Calculated per line | NG / Non-GST Sales Invoice |

The configured prefixes remain editable; the table uses the current company prefixes. Drafts and number previews do not consume numbers. Changing the service inclusive/exclusive option keeps the entered numeric rate and recalculates tax. Goods retain their existing price conversion behavior. GST rates are still editable; choose the applicable treatment/rate for the actual transaction.

Service-job labour defaults to Non-GST for new bills. Recorded stock parts retain their product tax and pricing treatment; a bill with taxable parts can therefore be Mixed and use INV until you explicitly choose the intended bill treatment. Stock/serial allocations remain intact. Existing issued bills and saved draft tax treatments are not silently converted.

GST service bills are blocked from issuance with a layout that hides GST totals or is Non-GST-only. Selecting GST chooses the GST Sales Invoice layout when available. Reports and print overrides also check template compatibility. Existing saved historical layouts remain available for historical invoices.

Batch PDF tables now have matching horizontal margins to prevent a small table-width overflow warning.

## Live number corrections completed

Company: tenant ae3d9424-cb81-4288-b5c2-a0e9bf50b312 in itech_billing_live.

| Customer | Before | After | Unchanged total |
| --- | --- | --- | ---: |
| SATHIYA MURTHI | SRV-26-27-0001 | SRV-26-27-2304 | ₹5,500 |
| Mr.Ganesh | SRV-26-27-2304 | SRV-26-27-2305 | ₹750 |
| Sandeep | SRV-26-27-2305 | SRV-26-27-2306 | ₹1,500 |
| SHOiAB | NG-26-27-0002 | SRV-26-27-2307 | ₹500 |

Next numbers verified: SRV-26-27-2308, INV-26-27-0261 and NG-26-27-0003. These previews can advance after another bill is issued.

Later owner-requested follow-up: NG-26-27-0002 was verified unused and unreserved after SHOiAB's service bill was renamed. A separate backed-up, audited counter correction now sets **NG-26-27-0002** as the next NG number. The original service-number correction archive remains unchanged. No invoice, tax, payment, stock or closing record was changed by the counter correction. Backup and verification: `C:/Users/Dell/Documents/ChatGPT/itech/outputs/ng-next-number-0002/`.

All four changes were committed together in one transaction. Internal invoice IDs, customers, source-job links, dates, totals, GST calculations, payments, dues, stock and serials were retained. Four copied number references/cached responses were updated. No financial adjustment, receipt, refund or stock movement was created by this metadata correction. Daily closing records and account balances were compared against the backup and remained identical.

Historical GST treatment was deliberately preserved: renaming an old service bill does not remove its original GST. SHOiAB remains Non-GST despite now having an SRV number. Report tax filters use tax treatment rather than the printed prefix.

Original records and snapshots are retained in the invoiceNumberCorrections archive with the mapping and audit events. Existing audit history is retained. Previously downloaded PDFs cannot change; download fresh copies to get the corrected numbers.

Backup outside the source repository:

`C:/Users/Dell/Documents/ChatGPT/itech/outputs/service-invoice-renumbering-20270102/before-number-correction.ejson`

Verification receipts are in the same directory: verified-result.json and read-only-report-verification.json. Keep this private backup outside Git.

## Checks completed

- 174 automated regression tests passed.
- 16 isolated local MongoDB workflow checks passed: duplicate conflicts, stale versions, rollback after failure, idempotence, copied references, Dates/ObjectIds, unchanged financials/stock/closings, routing, inclusive/exclusive amounts, invalid layouts, draft numbering, Mixed service, report filters and batch ZIP names/manifest.
- Production build and TypeScript checks passed. Git whitespace check passed.
- Read-only checks against live Atlas confirmed all four corrected numbers in the Sales report's Service filter; the Non-GST filter includes SHOiAB and excludes the taxable SATHIYA bill. Live next-number settings and original archives were verified.

No test sale or payment was added to the live company for this change. Workflow mutations used an isolated local test database, which has been stopped. Browser clicks, mobile layout and downloads from the deployed server still need the checks below; they were not claimed as tested.

## What to deploy

The four number corrections are already in the live database. The new service defaults, routing, template checks and price-mode behavior are local code changes and require deployment to the server. Do not rerun the number correction as part of every deployment; its CLI is also guarded against applying the same correction twice.

## Simple manual checks after deployment

1. Reload Sales and open each of the four bills above. Verify the new number, unchanged total, payment status and source service-job link. Download fresh PDFs.
2. Open Reports, choose 1–2 January 2027, then Service. Check the four new numbers. Filter Non-GST: SHOiAB's SRV-26-27-2307 should appear; a number prefix does not determine GST. Check Tax summary against the original taxes. Download the invoice ZIP and check PDF filenames and printed numbers.
3. Create a test Service bill with labour ₹500. It should start Non-GST, show the Service Invoice design, total ₹500 and preview SRV-26-27-2308 if no intervening bill has been issued. Save/reopen the draft: no number should be consumed.
4. On a separate test service draft select GST at 18% and exclusive pricing. Rate ₹500 should give base ₹500, GST ₹90 and total ₹590; select GST Sales Invoice. Preview should use the next INV number.
5. Switch that draft to inclusive pricing. The rate remains ₹500; base is approximately ₹423.73 and GST ₹76.27, total ₹500. Check payment amount before issuance. Delete unused test drafts or use a test company for issued tests.
6. Switch back to Non-GST. Total should be ₹500 and numbering should return to SRV. An incompatible GST service layout must not be allowed to issue a GST bill.
7. Create a service-job bill containing a stocked part. Verify the correct part GST, quantity, serial and pricing mode; new Non-GST labour must not silently remove GST from the part. Check the Mixed selection and INV preview.
8. After any test issuance, verify customer due, receipt account, cashbook and today's closing. Money should move only when an actual payment/refund is recorded. Old closed-day totals must stay unchanged.
9. For an eligible cancelled bill, reuse its reserved number with the original customer, sales/service and tax classification. Reuse follows that bill's saved number rather than allocating a new one. A changed classification must be rejected. Do this in a test company, not by cancelling one of the real paid bills above.
10. Check phone view, Preview, single PDF and batch download. Existing templates, cancelled watermark/history and old layout snapshots should remain as before.

These checks cover the implemented paths; they are not a claim that every possible application workflow or production browser has been exhaustively tested.
