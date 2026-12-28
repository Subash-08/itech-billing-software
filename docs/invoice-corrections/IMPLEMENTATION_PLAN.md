# Proposed implementation plan

This is a design for review, not an implementation claim.

## A. Keep invoice-level collection compatible

Recommended first release keeps one effective due projection on the invoice. Adjustment documents are a subledger linked to that invoice. Existing receipt/advance target types Invoice and OpeningReceivable remain usable. Making every debit note a new receivable target is a larger alternative and is not the recommended initial design.

Define a shared effective-liability service used by preview, receipt allocation/reversal, customer aggregates, return entitlement and reports. Start from original issued value plus active signed charge/price adjustments, then incorporate return credits once. Apply net receipt/advance allocations with reversals and any reclassification to customer credit. Never blindly subtract the same price credit through both signed adjustment and allocatedCreditPaise.

Due is nonnegative. Any excess eligible settlement is represented through available customer credit or refund owed, not a negative invoice due. Preserve actual receipt history. Net customer statement balance is derived from invoice/adjustment/return events and genuine receipts/refunds. Credit allocation is settlement, not another customer-account receipt event.

Before coding, document how each existing field is updated, especially originalTotalPaise, totalPaise, allocatedPaidPaise, allocatedReceiptPaise, allocatedAdvancePaise, allocatedCreditPaise, creditedReturnPaise and duePaise. Existing fields are not interchangeable. Decide whether totalPaise remains original or becomes effective, then update every reader consistently. Recommended originalTotal/issuedSnapshot stay original, explicit effective totals serve current views, and reports use dated event amounts.

## B. Proposed records and contracts

Add tenant-scoped invoiceAdjustments or equivalent explicit event collection. Each posted record needs original invoice/customer/number, unique adjustment number, kind, posting date, reason, actor/authorization, expected original and latest effective versions, stable line IDs, signed taxable/CGST/SGST/IGST/total/profit deltas, applicable tax policy, stock references when relevant, credit/refund/allocation links, before/after snapshots, template revision, idempotency key, request fingerprint and reversal linkage.

Use one primary event per adjustment. Derived customerAdvances, stock movements and profit projections reference it, so reports can identify and prevent duplicate counting. Failed operations must not leave posted events with missing financial/stock effects.

Proposed preview/apply routes may live under /api/sales/invoices/[id]/corrections. Cancellation and exchange can use dedicated subroutes sharing the core service. Preview does not post or reserve scarce stock. Apply recomputes eligibility, quantities, funds and permissions transactionally. A stale preview returns a specific conflict.

Permanently reserve issued numbers through a registry or equivalent unique constraint covering every consumed issued number. Backfill from original invoices and audit history with conflict detection before enabling new number-related actions. Production migration/index execution requires separate approval and backup. Keep numbering series, tenant and financial year explicit.

## C. Operation rules

Price-only correction — use saved document lines, tax and selected-stock cost, including archived master records. Zero stock movement. Create explicit financial deltas and recompute due/profit.

Cancellation — keep original document and number. Post dated reversal semantics. Check delivery, receipts/advances, prior corrections/returns, warranty claims/replacements, consumed parts and source links. Simple mistaken same-day cancellation can be offered first. An old delivered bill requires return/settlement semantics or an explicit recording correction. Cancellation must never falsely restore goods still with a customer.

Physical return/exchange — reuse current eligible original-line return, condition/serial checks and due-first credit. Replacement is a linked sale using actual active stock/current lot cost, with credit applied and any real difference received/refunded. Zero double consumption for service parts. Retain original and replacement invoice identities.

Wrong-recorded product/serial — capture what was actually supplied. Restore the erroneous stock record and consume the correct unit atomically using reviewed allowed serial transitions. Check later ownership/claims before permitting it. Distinguish recording correction from goods physically returned.

Financial reduction — apply against due first. Excess becomes available credit/refund owed. Respect earlier credits, consumed advances and refunds. A correction to a partly consumed credit may require reversal of linked allocations before changing its backing.

Financial increase — increase liability and appropriate tax/profit without moving stock or money. A later market-price change alone does not authorize a retroactive customer charge.

Original-customer change — separate restricted workflow for cancellation/reissue or audited reassignment with financial settlement. Preserve quotation/job customer ownership.

## D. Dates, reports and closing

Current implementation accepts only current Asia/Kolkata business-date posting. Require an open day and company/opening setup. Save corrections and actual money movements on their effective posting dates. Keep original invoice date and original closed snapshot.

Original-date invoices remain reconstructable even if subsequently cancelled. Current report ranges include dated correction/return/cancellation deltas exactly once. Current dues are labelled current, even when original invoice date filters are used. Statements show brought-forward balance plus dated entries.

Daily Closing needs sales/tax/correction totals, automatic or reviewable profit deltas, and actual account movement. Existing manualProfitAdjustments alone are insufficient. Opening funds still derive from preserved prior closing plus actual intervening movements. Financial credits/debits or applying an advance do not change cash/bank.

If original day is open and current, apply the same event accounting and invalidate affected draft reconciliation/profit review. If day is closed, add current-day adjustment. If today is already closed, wait for the next permitted business day; do not backdate or silently bypass the gate.

A real historical money-record error is a separate correction. Reopening old financial history requires its own owner-controlled versioned reconcile/reclose design across affected subsequent dates.

## E. Permissions and documents

Add explicit server-enforced correction/cancellation permission. No existing Owner capability was established in Identity. Granting/administration must be defined through the existing controlled account-management process. Separate authority to correct a bill from permission to see aggregate profit.

Use current invoice detail actions and composer presentation. Keep print payment visibility under the existing payments flag. Customer statement and receipts hold payment details separately. Label original invoice, adjustment document, corrected summary and replacement invoice clearly. Do not overwrite original PDF identity or show settled credit as cash received.

Tax documents and post-sale tax/commercial credit treatment need accountant approval. Full general tax-law automation and e-invoice portal operations are outside confirmed current capabilities.

## F. Delivery and verification order

1. Baseline/reference tests and confirmed decisions. Preserve existing work.
2. Shared liability/representation contract, permission boundary, dated adjustment model and number-reservation migration design.
3. Current-day financial adjustments and receipt/credit/reversal integration.
4. Statements, customer profile/dues, dashboard, reports, closings, reminders and all print/export readers. Do not ship mutation UI before these reconcile.
5. Narrow cancellation and replacement-draft handling with immutable originals.
6. Product-record corrections and physical exchange orchestration, including warranty/service links.
7. Familiar UI, accessible mobile preview, uncertainty/retry recovery and complete acceptance tests.
8. Isolated DB concurrency, legacy reconciliation, backup/rollback and explicit production approval.

Every phase records issue/requirement IDs, changed files, tests and blockers in DECISIONS_AND_TRACKER.md. Run focused checks after changes and a final production build. Do not repeatedly rerun unchanged broad suites without a new reason.
