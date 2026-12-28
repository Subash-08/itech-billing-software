# Requirements

## User-requested behavior

| ID | Requirement | Current state / planned outcome |
|---|---|---|
| R01 | Edit a draft invoice and remove an unwanted draft | Already implemented as Edit draft / Discard draft; preserve behavior and audit |
| R02 | Correct an issued bill, including older bills | New linked dated correction, familiar editor and before/after preview |
| R03 | Cancel an issued mistaken bill | New controlled cancellation retaining number, original document and audit |
| R04 | Reuse an old cancelled invoice number on a new bill | User request recorded. Unresolved decision D01; recommended fresh number and Replaces link. Same-sale correction retains original identity |
| R05 | Add/remove products or change quantity/serial | Validate actual goods movement, affected units, allocations and later activity |
| R06 | Increase/decrease rates or discounts | Financial-only adjustment when goods are unchanged; no invented stock movement |
| R07 | Explain impact on Daily Closing and earlier dates | Post on current open day, preserve old snapshots; separate historical reopen proposal |
| R08 | Customer pays 30,000 then 18,000 on 50,000 bill, gets 2,000 reduction | 48,000 actual receipts, 2,000 linked credit adjustment, zero due |
| R09 | Bill increases from 50,000 to 55,000 | Valid reason/agreement and 5,000 dated charge adjustment; liability and tax/profit updates |
| R10 | Customer credit/debit account | Use simple Amount to collect and Available customer credit labels |
| R11 | Receive payment on its actual day, including split or partial payments | Reuse existing customer settlement/receipt logic; allocate once |
| R12 | Keep invoice clean for audit, payments/due elsewhere | Existing payments template toggle already supports hiding payment summary; preserve receipts/statements/adjustments |
| R13 | Replace a product with a more expensive/cheaper product | Guided return plus linked replacement sale; actual stock/serial/cost and credit settlement |
| R14 | Full list of edge cases, dependencies and implementation instructions | This package plus acceptance catalogue |
| R15 | Preserve features and linked records | Explicit regression gate for reports, exports, stock, payments, services, warranty and closing |
| R16 | Separate original bill and correction evidence | Original snapshot, correction documents/history and current account view remain available |
| R17 | Earlier purchase-bill-edit request | Recorded as related future scope. This package covers customer sales corrections; posted purchase cost/credit correction requires its own specification |

## Required implementation safeguards

- R18 Require an explicit server-checked correction capability and reason. Existing profit unlock is not that permission. Hide protected profit values in previews unless separately unlocked.
- R19 Preview affected customer amount, total/tax/profit deltas, stock changes, credit/refund and posting date. Apply revalidates preview versions.
- R20 Save financial/stock/serial/audit changes together. Use tenant scope, idempotency keys and the existing business-day fence.
- R21 Preserve actual payment dates, amounts and account methods. Reallocating existing credit creates no new account movement.
- R22 Clear unpaid due first for a reduction; handle excess as customer credit/refund owed. Refund only on an explicit real payment.
- R23 Preserve original invoice numbers permanently once issued. Cancelled records retain original printing identity and replacement links.
- R24 Do not make a later market-price change automatically rewrite an agreed old sale. Distinguish billing error, agreed revision and new sale.
- R25 Repeated changes operate on the latest effective version, retain every posted adjustment and prevent duplicate or excessive credits.
- R26 Price-only corrections use saved original snapshots/costs even if products/services are now archived. Added goods need current active/sellable validation.
- R27 Physical returns preserve actual condition and exact lot/serial. Wrong-recorded item/serial correction is a different audited action.
- R28 Preserve quotation/enquiry/customer/job ownership and warranty chains. Define cancellation/replacement eligibility from actual records.
- R29 Match UI, statement, PDF, ZIP, CSV, reports, notifications and closings to the same authoritative adjustment data.
- R30 A corrected balance must not be labelled cash received. Distinguish actual receipt, applied advance, return credit, price credit and outstanding.
- R31 Old-day sale remains historically reconstructable; dated cancellation/correction appears once on its posting date. Mutating only status or total is insufficient.
- R32 Finite, integer-paise calculations and deterministic line/tax/discount/rounding allocation. Mixed GST/non-GST cases require line-level rules.
- R33 Tax-adjusting credit, commercial credit without tax reduction, debit adjustment and bad-debt/write-off have different meanings. Keep a reviewed policy and appropriate documents.
- R34 No arbitrary customer balance overwrite. Corrections affect identified bills; general account adjustments require a separately approved reason/type.
- R35 Missing legacy stock, cost, payment or migration evidence gives a reconciliation error with the affected record; never invent zero cost or stock.
- R36 Keep audit records for actor, time, reason, before/after, linked operation and permission. Posted correction reversal is another linked event.
- R37 Existing read notifications do not settle a balance. New/cleared dues refresh actionable notifications.
- R38 Keep mobile forms compact and use familiar labels. Avoid exposing ledger jargon to routine users.
- R39 Changing customer or tax identity on an issued bill needs an explicit controlled path. Do not silently transfer another customer's money or job.
- R40 Source-only checks cannot certify atomicity/concurrency. Use restricted isolated database acceptance before release.

## Placement and simple user flow

Invoice detail retains its existing action area. Draft shows Edit draft, Discard draft and Issue invoice. Issued shows Receive payment, Correct invoice and Return / exchange. More contains Cancel invoice when eligible. Cancelled shows original/history and Create replacement bill. The server determines eligibility even if the UI is bypassed.

Correct invoice opens a familiar editor with latest effective values, reason and compact preview. Return / exchange asks whether goods physically came back. Customer account reuses Receive payment, Apply available credit and Statement. Print original, adjustment document and current summary have explicit labels.

## Financial outcomes to preserve

- Original 50,000; actual receipts 30,000 and 18,000; reduction 2,000 => due zero, receipts 48,000.
- Original 50,000; receipt 30,000; increase 5,000 => due 25,000.
- Fully paid 50,000; reduction 2,000 => 2,000 customer credit or actual refund owed.
- Fully paid item returned at agreed 50,000; replacement final price 55,000 => credit applied 50,000, new due 5,000.
- Original 50,000 with only 30,000 received; full return 50,000 clears old due 20,000, leaving credit 30,000. Replacement 55,000 then has due 25,000.
- Earlier concession/return credit reduces subsequent remaining entitlement. A replacement must never grant it a second time.
- Cash/Bank changes only for the amount actually received/refunded. Supplier dues do not change because a customer exchanges goods.
