# Current code and dependencies

## Verified source behavior

| Area | Source anchors | Existing behavior and consequence |
|---|---|---|
| Draft edit/cancel | server/sales-service.ts:700,720; app/api/sales/invoices/[id]/route.ts | Only Draft version can edit/cancel. DELETE retains Cancelled record |
| Actions | components/documents.tsx:3435; components/sales-modals.tsx:894 | Draft actions, receipt and original-reference return navigation exist |
| Issue posting | server/sales-service.ts:736,830,908 | Exact stock allocations, costs, number, issuedSnapshot, settlement, service/quote/warranty links |
| Date and closing gate | server/sales-posting.ts:14; server/business-day.ts:63 | Financial posting limited to current Asia/Kolkata date and current open business day |
| Customer receipt | server/customer-ledger.ts:116,232 | Customer financialVersion lock, split components, due allocation and excess-advance rules |
| Credit use | server/customer-ledger.ts:328 | Advance allocation settles invoice/opening due without a new money movement |
| Return | server/sales-returns.ts:109,167,305,509 | Cumulative eligibility, discount/tax/cost proration, exact stock restoration, due-first credit/excess |
| Reversals | server/customer-ledger.ts:637,814,946 | Receipt, allocation and refund reversal infrastructure |
| Statement | server/customer-ledger.ts:1082 | Original invoices/opening dues, receipts, refunds, returns and reversals; prior-range and current events |
| Closing | server/closing-service.ts:330,892 | Prior snapshot carry-forward; issued sale-date totals and profit adjustments |
| Number index | server/db.ts:372 | Current unique invoice-number index applies only to Issued documents |
| Active validation | server/sales-service.ts:265,285 | Normal composer preparation resolves active products/services, unsuitable wholesale for old archived unchanged lines |
| Serial transitions | server/serial-identity.ts:259 | Canonical identity and explicit versioned status transitions |
| Warranty | server/warranties.ts:124; lib/warranty-coverage.ts | Same-product serial replacement chain and original expiry; distinct from a paid product upgrade |
| Service parts | server/sales-service.ts:775; server/service-* | Previously consumed parts already reduced stock; billing must not deduct them again |
| Templates | components/templates.tsx:246; lib/extensions.ts | Existing payments flag labelled Paid and outstanding summary |
| Print/export | components/reference-invoice.tsx:87; lib/exports.ts:37; app/api/sales/invoices/export-zip/route.ts:376 | Payment-summary visibility exists in multiple paths and must remain consistent |
| Customer UX | components/customer-settlement.tsx:18; components/people.tsx:538; components/account-history.tsx | Multi-bill receipt, opening due/advances, profiles and statement/export are reusable |
| Permission | server/security.ts:8; server/auth.ts | Identity includes user/tenant/session/profit access; no established bill-correction permission |
| Reminders | app/api/company/attention/route.ts; components/attention-menu.tsx | Dated unread/read actions; positive issued due drives invoice reminders |

## Integration traps requiring implementation work

1. lib/mappers.ts around mapInvoiceFromApi currently derives paid from total minus due. ZIP export similarly labels that difference Amount Received. Credits can settle due without cash. Replace with explicit actual-receipt and allocation semantics in every display/export path.
2. mapInvoiceFromApi chooses issuedSnapshot based on Issued status. A new cancellation status must still print the original saved document.
3. customer-ledger.ts:590-591 caps restored due with originalTotalPaise minus allocatedCreditPaise. Positive corrections must enter this calculation or legitimate later reversal can fail.
4. Statements need both pre-range and in-range correction events. Advance creation/allocation must not count the same credit twice.
5. Existing closing profit adjustments do not represent sales and tax deltas. Corrections require dated sales, tax and profit integration.
6. Changing an old Issued invoice to Cancelled alone makes status-filtered historical queries lose the original sale. Introduce explicit dated history semantics.
7. Return proration knows existing customerReturns but not new financial-only corrections. Integrate previous adjustments into remaining return entitlement.
8. Physical product returns reject NoStock. A price-only correction needs its own financial operation.
9. Current invoice UI uses status !== Draft for payment/return actions, which includes Cancelled. Tighten UI and API eligibility.
10. No general delivery-confirmation mechanism was established. Cancellation eligibility cannot assume Issued means delivered or undelivered.
11. The current issue API generates numbers on issue; it has no approved manual reuse contract. Existing partial uniqueness must be strengthened before new cancellation/manual-number behavior.

## Files to trace together before implementation

Core — server/sales-service.ts, sales-schema.ts, sales-posting.ts, sales-calculations.ts, sales-returns.ts, customer-ledger.ts, closing-service.ts, closing-schema.ts, business-day.ts, purchase-service.ts transaction helper, master-service.ts customer aggregates, audit.ts, db.ts, auth.ts and security.ts.

Stock — server/serial-identity.ts, warranties.ts, service job/consumed-part modules; lib/warranty-coverage.ts, sale-line-calculation.ts and gst.ts.

API — app/api/sales/invoices/**, sales/returns, sales/receipts/**, sales/advances/**, sales/allocations/**, sales/refunds/**, sales/customers/[id]/**, company/dashboard, company/reports, company/attention, closings/**.

UI — components/documents.tsx, sales-modals.tsx, customer-settlement.tsx, returns.tsx, finance.tsx, people.tsx, account-history.tsx, dashboard.tsx, money-desk.tsx, daybook.tsx, store.tsx, templates.tsx, reference-invoice.tsx, attention-menu.tsx.

Representation/output — lib/domain.ts, mappers.ts, extensions.ts, report-filters.ts, exports.ts; individual invoice downloads, batch print/ZIP, invoice CSV, customer statement exports and document library snapshots.

Tests — existing domain, pricing, financial-calculation, report-filter, phase4 and customer-return tests; inspect isolation setup before execution.

## Dependency map

~~~mermaid
flowchart LR
  OriginalInvoice --> Correction
  Correction --> CustomerDue
  Correction --> DatedSalesTaxProfit
  Correction --> AuditAndDocuments
  CustomerDue --> ReceiptAllocation
  ReceiptAllocation --> ActualCashbook
  ActualCashbook --> DailyClosing
  DatedSalesTaxProfit --> DailyClosing
  PhysicalReturn --> StockAndSerial
  PhysicalReturn --> Credit
  Credit --> ReplacementInvoice
  ReplacementInvoice --> StockAndWarranty
~~~
