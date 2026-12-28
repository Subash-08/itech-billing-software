# Seeded store workflow — 17 December 2026

Seed applied to the existing company in database `itech_dev`, with the user's approval. Existing records were retained. New sample names/references contain **SEED DEC26**. The company's totals now include these test transactions; this dataset must not be treated as a real audited shop ledger.

## Closing and money verification

- Every date from **18 September through 16 December 2026** is closed: **90 consecutive days**.
- The **28 original closed snapshots** were preserved exactly.
- **17 December remains open**, so new corrections, receipts and returns can be tested today.
- Every closed Cash/Bank amount matches movements recorded up to that date. Current balances also match the full ledger.
- Current Cash: **₹1,37,650.00**. Current Bank: **₹54,100.00**.
- Customer/supplier bill dues and seeded stock/serial conservation were independently checked.
- Missing historical dates were closed as calculated test reconciliation, explicitly labelled as **not verified physical cash counts**. Only inactive dates became holidays.
- The existing service invoice SRV-2026-2027-0003 received the approved sample manual profit **₹3,322.03**. Its missing direct-cost evidence was not presented as a known actual cost. Existing sale prices/payments were not rewritten.

## Added and existing records

|Collection|Before|After|Added|
|---|---:|---:|---:|
|customers|5|8|3|
|suppliers|2|4|2|
|products|5|11|6|
|serviceCatalog|3|4|1|
|purchases|14|19|5|
|purchaseReceipts|14|17|3|
|supplierPayments|9|12|3|
|supplierReturns|4|6|2|
|supplierCreditNotes|4|5|1|
|supplierAdvances|2|3|1|
|supplierRefunds|1|2|1|
|invoices|17|30|13|
|customerReceipts|21|31|10|
|customerReturns|0|2|2|
|customerAdvances|0|3|3|
|customerRefunds|0|1|1|
|stockLots|15|21|6|
|serialUnits|21|32|11|
|serviceJobs|4|7|3|
|enquiries|2|8|6|
|quotations|2|4|2|
|warranties|15|26|11|
|dailyClosings|28|90|62|
|invoiceAdjustments|0|3|3|

## Seven completed sample days

|Date|What to review|
|---|---|
|10 Dec|New suppliers and products; serialized and quantity stock received on credit; a posted printer bill awaiting stock; refreshment expense.|
|11 Dec|₹50,000 laptop sale, ₹30,000 cash and ₹18,000 bank receipts; mouse sale; partial supplier payment.|
|12 Dec|₹2,000 agreed reduction settles the laptop due; non-GST used-laptop sale; enquiry sources and custom category; sent quotation; service intake.|
|13 Dec|One mouse returned, customer credit applied to another invoice; SSD sent back to supplier and accepted credit note.|
|14 Dec|Service estimate approved, SSD consumed once, service invoice and split payments, delivery; supplier payment and cash-to-bank transfer.|
|15 Dec|Separate invoice raised from ₹50,000 to ₹55,000, partial receipt; unpaid undelivered bill cancelled safely; SSD sale with warranty; internet expense.|
|16 Dec|Corrected laptop returned for ₹48,000 credit; linked ₹55,000 replacement uses credit plus ₹7,000 bank payment; editable replacement draft; repaired warranty claim.|
|17 Dec — open|Invoice ready for correction; invoice eligible for cancellation; discount draft; quotation converted and issued; partial stock receipt and unposted purchase draft; manual counted-stock addition; defective stock and pending supplier return credit; customer/supplier advances and partial refunds; open service jobs.|

## Start manual testing here

1. Refresh the application. Filter dashboard, Cashbook and reports to **10–17 December 2026**. Search **SEED DEC26** in customers, suppliers, inventory and services.
2. Open [today’s unpaid mouse invoice](http://localhost:3000/sales/INV-MXR6JGW0-K4F). Try an agreed ₹100 reduction or increase. Review the preview before applying. Stock and Cash/Bank must not change from a price-only correction. Verify due, history and current-day reports.
3. Open [the ₹55,000 increased invoice](http://localhost:3000/sales/INV-MXOBNRK0-UGV). It has a ₹20,000 receipt and ₹35,000 due. Receive a small payment today and verify only today’s money movement changes; its earlier closing stays unchanged.
4. Open [the returned/corrected original invoice](http://localhost:3000/sales/INV-MXILWCW0-4RU) and [its replacement invoice](http://localhost:3000/sales/INV-MXPR3M80-5IF). Verify the original ₹48,000 receipts, return credit, new stock/serial and ₹7,000 difference appear once.
5. Open [the cancellation-ready unpaid invoice](http://localhost:3000/sales/INV-MXR6JGW0-K3S). Only cancel it if testing that scenario. Confirm undelivered goods; stock should restore once. Repeating the request must not restore stock twice.
6. Open [the already cancelled sample invoice](http://localhost:3000/sales/INV-MXOBNRK0-1WP). The original number remains reserved; use its linked replacement draft. Do not reuse its number for a different sale.
7. Edit [the sample discount draft](http://localhost:3000/sales/new?edit=INV-MXR6JGW0-JNC). Check invoice amount discount, discount label and template visibility. Draft edits must not move stock or money.
8. Open [the completed service job](http://localhost:3000/services/JOB-MXK1C7K0-EM6) and [its service invoice](http://localhost:3000/sales/INV-MXMW7WW0-MOX). The consumed SSD must not be deducted again by invoicing.
9. In the new Alpha supplier, inspect posted/partial/pending/draft purchases, payment allocation and the return awaiting credit. In Beta supplier, review accepted credit, advance and partial refund. Applying existing credit must not create another bank payment.
10. Review the customer deposit and partial refund. An unused ₹1,000 credit intentionally coexists with unpaid bills until explicitly applied. Beta similarly retains ₹4,000 supplier advance.
11. Export CSV/XLSX/PDF/ZIP for the selected dates. Compare source records and adjustments. Test the existing templates with the sample invoices; no template or existing logo was replaced.
12. Test mobile layouts using these same records. Uploaded photos/files, delivery of WhatsApp/email messages, and Excel-import errors require manual testing; no fake uploaded files or outbound messages were created.

## Seeded stock expected after seeding

|Product|Sellable|Defective|
|---|---:|---:|
|SEED DEC26 Laptop|2|0|
|SEED DEC26 Mouse|17|1|
|SEED DEC26 Printer|0|0|
|SEED DEC26 SSD|1|0|
|SEED DEC26 USB cable|5|0|
|SEED DEC26 Used laptop|1|0|

Serial-tracked sellable/defective counts match serial-unit states. The zero-stock printer is intentional: its supplier bill is posted but the stock is still expected. The USB cable represents previously missed counted stock added through a stock adjustment with cost, without inventing a supplier payment.

## Important observations

- The first mouse partial-return credit is **₹799.99**, because the existing return calculation distributes paise across taxable value and GST components cumulatively. The seed applied the exact saved credit rather than rounding it to ₹800; the remaining unit retains the final paise. This behaviour is worth reviewing if equal per-unit cash refunds are required.
- A legacy service-part stock mirror was out of sync in rehearsal. Consumption/reversal now keep it synchronized; only new seeded lots were reconciled. Canonical physical quantities and financial amounts were not changed by that projection repair.
- Accountant approval of commercial versus GST-adjusting credit/return treatment remains necessary. Sample completion does not certify statutory tax documents or every application edge case.
- Do not close today until finished testing. Tomorrow, review counts and close it normally before the next day, following the existing chronological workflow.

## Backup and repeat safety

Tenant-scoped backup: `C:/Users/Dell/Documents/ChatGPT/itech/Store Workflow Seed 2026-12-17/backup` — 40 business collections and 610 original records, excluding passwords and other companies. Original closed snapshots were compared after seeding. Keep this backup private.

Seeder: `scripts/seed-store-workflow.mjs`. It uses actual application services, transaction/idempotency and closing rules. A scenario clock exists only inside this operator seed process; no server backdating switch or system-clock change was added. Completed steps are checkpointed; completed runs do not duplicate records. Never run seed commands concurrently.

Verification JSON and execution logs are saved beside the backup. No production deployment was performed. Do not delete sample records manually after posting; removing them requires a separate reviewed restore/reset procedure because bills, money, stock and closed days are linked.
