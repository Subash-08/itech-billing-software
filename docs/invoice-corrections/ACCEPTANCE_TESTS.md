# Acceptance catalogue

This is the full planned acceptance catalogue. The individual baseline rows have not been comprehensively reclassified; they must not be interpreted as a completed suite. IMPLEMENTATION_REPORT.md records the narrower executed transaction/HTTP checks and their limits. Use restricted isolated test credentials, synthetic company data and independent expected calculations.

For every case capture original/effective invoice and tax values, due, actual receipt/refund totals, available credit, Cash/Bank movement, stock/serial cost and state, profit delta, dated statement/report/closing totals, audit/number identity, API status and screenshot where relevant.

## Payments and customer accounts

| ID | Scenario | Expected result | Status |
|---|---|---|---|
|T001|50,000 invoice, receive 30,000 and 18,000, reduce 2,000|Due 0; actual receipts 48,000; linked reduction 2,000; no new cash movement.|NOT RUN|
|T002|50,000 invoice, receive 30,000, increase 5,000|Due 25,000; stock and actual receipts unchanged.|NOT RUN|
|T003|Fully paid 50,000, reduce 2,000|Due 0; credit/refund owed 2,000; no cash movement until actual refund.|NOT RUN|
|T004|Unpaid due 2,000, grant reduction 5,000|Due cleared 2,000 and remaining 3,000 customer credit, subject to eligible liability; no duplicate account event.|NOT RUN|
|T005|Pay 6,000 against 5,000 due|Require explicit excess-credit choice or reject; receive 6,000 only once; available credit 1,000.|NOT RUN|
|T006|Apply existing 1,000 credit to 5,000 due|Due 4,000; credit available reduces 1,000; no cash movement.|NOT RUN|
|T007|Allocate one receipt across multiple bills/opening receivable|Allocation sums match available receipt; no over-allocation or cross-customer target.|NOT RUN|
|T008|Split Cash and Bank, then reverse receipt|Restore appropriate due and account components through explicit reversal; no duplicate reversal.|NOT RUN|
|T009|Reverse allocation after positive price adjustment|Correct increased liability cap; no false originalTotal-based rejection.|NOT RUN|
|T010|Credit partly consumed or refunded before another correction|Preserve backing and links; reject invalid edit or require controlled allocation/refund reversal.|NOT RUN|
|T011|Payment allocated to wrong bill/customer|Explicit permitted reallocation/reversal; retain genuine receipt date and prevent cross-tenant access.|NOT RUN|
|T012|Customer has both unpaid bills and available credit|Display both honestly; only explicit allocation reduces the selected bill's due.|NOT RUN|

## Correction and cancellation

| ID | Scenario | Expected result | Status |
|---|---|---|---|
|T013|Draft edit/discard/issue|Existing behavior retained; no financial/stock posting from unissued draft.|NOT RUN|
|T014|Price-only correction on old archived product|Saved original snapshots/costs used; no active-master dependency for unchanged lines.|NOT RUN|
|T015|Later market price rises but old agreed sale unchanged|No automatic retroactive customer charge.|NOT RUN|
|T016|Multiple consecutive increases/decreases|Preview latest effective version; history and due reconcile without duplicate credit.|NOT RUN|
|T017|Two staff apply same preview|At most one valid version outcome; other gets conflict and refresh.|NOT RUN|
|T018|Retry after response lost|Same idempotent result and document links; no extra audit, money or stock.|NOT RUN|
|T019|Same idempotency key with different payload|Clear conflict; no altered prior result.|NOT RUN|
|T020|Cancel mistaken undelivered unpaid same-day bill|Preview exact reversal; original number/history retained; stock restored once.|NOT RUN|
|T021|Cancel old delivered bill|Require appropriate return/record-correction/settlement path; never claim goods returned without evidence.|NOT RUN|
|T022|Cancel paid or partly paid bill|Preserve receipts; explicitly handle credit/refund or reallocation; no deletion of money history.|NOT RUN|
|T023|Cancel bill with prior return/correction/claim|Reject unsafe simple cancellation or reconcile full linked chain exactly once.|NOT RUN|
|T024|Attempt payment/return/correction on cancelled bill|Eligibility enforced on server and UI; only appropriate history/replacement actions remain.|NOT RUN|
|T025|Create replacement draft from cancelled quote-linked invoice|Fresh draft and Replaces link; quote cannot generate two active sales; customer ownership retained.|NOT RUN|
|T026|Reuse cancelled issued number|Apply final approved D01 rule; recommended reject for distinct new sale, preserve same-sale correction identity.|NOT RUN|
|T027|Change customer, GST identity or supply state|Restricted reviewed workflow; no automatic transfer of receipts/jobs/quotation ownership.|NOT RUN|
|T028|Missing legacy version or monetary aggregate|Use explicit compatible decoding where valid, otherwise reconciliation error; no invented balances.|NOT RUN|

## Stock, exchange, warranty and services

| ID | Scenario | Expected result | Status |
|---|---|---|---|
|T029|Paid item return 50,000, replacement 55,000|Old eligible stock restored; new stock deducted; credit 50,000 applied; new due 5,000.|NOT RUN|
|T030|Original 50,000, paid 30,000, full return then replacement 55,000|Clear old due 20,000; remaining credit 30,000; replacement due 25,000.|NOT RUN|
|T031|Earlier 2,000 concession then later exchange|Return only remaining eligible value; no second credit of the concession.|NOT RUN|
|T032|Partial quantity returned from mixed-cost lots|Exact units/allocations restored and saved cost slices used; unaffected units unchanged.|NOT RUN|
|T033|Returned item defective/used/non-resellable|Accurate condition bucket; unavailable for ordinary sale until permitted disposition.|NOT RUN|
|T034|Wrong serial recorded but goods did not physically return|Audited record correction of both unit histories; no fake physical return document.|NOT RUN|
|T035|Return original serial already replaced under warranty|Follow current supplied unit and replacement chain or block with clear reason.|NOT RUN|
|T036|More expensive different-product upgrade under warranty request|Distinguish paid exchange from same-product warranty replacement; validate coverage and new sale.|NOT RUN|
|T037|Archived or insufficient replacement stock|No invalid new issue; return credit remains safely usable if operations are staged.|NOT RUN|
|T038|Last available serial sold concurrently|At most one successful issue; all related corrections roll back or remain explicitly staged.|NOT RUN|
|T039|Service part already consumed before billing|No second stock deduction; removing charge does not silently restore an installed part.|NOT RUN|
|T040|Already billed/reversed service part linked to corrected invoice|Prevent double billing or orphan job link; use saved part ownership and cost.|NOT RUN|
|T041|Missing lot/allocation/serial migration evidence|Specific reconciliation error; no zero-cost or synthetic-stock workaround.|NOT RUN|
|T042|Cheaper replacement with excess credit|Keep available credit or explicitly refund difference; actual account movement only for refund.|NOT RUN|

## Tax, profit and documents

| ID | Scenario | Expected result | Status |
|---|---|---|---|
|T043|Increase by 5,000 including 18% GST|Final increase 5,000; taxable delta approximately 4,237.29 and GST 762.71, allocated deterministically.|NOT RUN|
|T044|Increase by 5,000 excluding 18% GST|Final increase 5,900; tax 900; UI clearly identifies entry mode.|NOT RUN|
|T045|Mixed GST, exempt, non-GST and interstate lines|Approved line-level tax treatment, no accidental tax on exempt/non-GST values.|NOT RUN|
|T046|Item plus invoice amount/percentage discounts, named concession and rounding|Allocate once across eligible lines; partial/final return rounds cumulatively with no extra paise.|NOT RUN|
|T047|Tax rate or catalogue price changed since original issue|Preserve historical basis; use reviewed adjustment policy instead of silently adopting current defaults.|NOT RUN|
|T048|Commercial credit with no GST reduction vs tax credit|Correct document type, separate tax effect and correct profit delta.|NOT RUN|
|T049|Price-only increase/decrease with known saved stock cost|Cost and stock unchanged; profit changes by approved net selling-value adjustment.|NOT RUN|
|T050|Cost/manual-profit value missing or profit previously overridden|Explicit review/invalidated override; no duplicate manual plus automatic profit adjustment.|NOT RUN|
|T051|Payment visibility off in invoice template|No payment/due box printed; receipts, statement and adjustment audit remain available.|NOT RUN|
|T052|Payment visibility on, bill settled partly by credit|Actual receipt amount correctly labelled; credits/advances shown separately if included.|NOT RUN|
|T053|Cancelled/original/corrected PDF after master/template/logo change|Correct saved identity/template basis retained or explicit asset fallback; original not silently rewritten.|NOT RUN|
|T054|Single PDF, batch ZIP, CSV and screen compare|Same selected document basis and reconciled numbers; no total-minus-due labelled cash received.|NOT RUN|

## Dates, reports, safety and recovery

| ID | Scenario | Expected result | Status |
|---|---|---|---|
|T055|Correction today to previously closed invoice|Original closing retained; today's sales/tax/profit delta recorded once; due current.|NOT RUN|
|T056|Correction today plus receipt on a later day|Adjustment day has zero cash effect; receipt day has actual money movement.|NOT RUN|
|T057|Current-day open closing reconciliation draft already saved|Invalidate/review impacted draft fields and profit before final close.|NOT RUN|
|T058|Current day already closed or date before opening cutoff|Clear posting rejection; no silent backdating/gate bypass.|NOT RUN|
|T059|Concurrent correction/receipt/return/day-close|Business-day, customer and invoice fences prevent inconsistent commit.|NOT RUN|
|T060|Statement range starts after original sale, includes correction|Brought-forward balance plus dated adjustment reconciles correctly.|NOT RUN|
|T061|Report range covers original date only vs correction date only vs both|Original sale, signed delta and combined totals reconcile without disappearance/double counting.|NOT RUN|
|T062|Customer profile, dues, Cashbook, dashboard, reminders and exports refresh|Same authoritative due; credit allocation never appears as new cash; stale current views refresh.|NOT RUN|
|T063|Denied permission, expired session, disabled account, another tenant ID|Server rejects protected operation; no private profit/document leakage.|NOT RUN|
|T064|Network interrupted during exchange or database/audit failure|Atomic rollback or documented resumable staged workflow; no stranded invisible credit/stock change.|NOT RUN|
|T065|Reverse a posted correction after later payments/returns|Validate all dependencies, add compensating event on current open date; prevent unbacked credit.|NOT RUN|
|T066|Mobile/keyboard modal, long reason and large history|Actions reachable, readable errors/loading/preview, focus management and paginated history.|NOT RUN|
|T067|No safe test database available|Mark mutation/concurrency acceptance BLOCKED, continue pure/source checks without production writes.|NOT RUN|

Catalogue total 67 scenarios. A scenario can require several API/UI/database assertions. This is a coverage catalogue, not a test-execution count.

Audit scenarios must also verify stored original/adjustment documents and receipt history. Tax expectations require the approved D03 policy. Monetary examples use final amounts unless explicitly labelled GST exclusive.
