# Manual check guide

Use a separate test company. Do not experiment with real issued invoices. This guide uses existing Purchases, Sales, customer accounts and Daily Closing; it adds no second balance ledger.

## Before starting

1. Complete Shop details and finalized Opening setup. Choose an open current business day. Posting is not backdated.
2. An administrator must explicitly grant invoice correction permission. The controlled script is `scripts/invoice-correction-permission.mjs`; its usage requires explicit database environment variables and `--confirm`. Profit unlock alone does not grant correction permission.
3. Prepare a test customer, quantity-tracked product and one received unit. Use purchase cost ₹30,000 before GST and sale price ₹50,000 including 18% GST. Preserve a screenshot of stock, supplier due, cash and bank before testing.
4. Save the original invoice PDF. Keep the original and adjustment records together. Payment-summary visibility remains controlled by the invoice template.

## Day 1: sale, payments and a reduction

| Step | What to do | What must happen |
|---|---|---|
|1|Issue the ₹50,000 invoice without payment|One unit leaves its selected lot. Customer due ₹50,000. Supplier due does not change.|
|2|Receive ₹30,000 cash, then ₹18,000 Bank/UPI|Due becomes ₹2,000. Cash increases ₹30,000 and Bank ₹18,000, exactly once.|
|3|Open Correct invoice; reduce ₹2,000; choose Financial adjustment / GST unchanged; enter an agreed reason; review then confirm|Current invoice value ₹48,000; due zero. Actual receipts remain ₹48,000. No additional account or stock movement.|
|4|Open Adjustment history and download the record|Reason, reference, date and signed amount appear. The original PDF and invoice number remain unchanged. Private profit must not appear in the downloaded record.|
|5|Check customer statement, dues, Cashbook, dashboard and Sales report for this date|The reduction appears once. ₹48,000 collected must not be shown as ₹50,000 received.|
|6|Unlock profit separately|With exact stock cost ₹30,000, original profit before GST is ₹12,372.88; commercial reduction changes it by −₹2,000. It does not reduce GST.|
|7|Review Daily Closing, count actual cash/bank and close normally|Close chronologically. Save the closed snapshot and exported records. Repeated clicks must not create duplicate changes.|

If your starting balances or other test transactions differ, compare the changes, not these absolute account balances.

## Day 2: return and replacement

Run on the next actual open business day; do not change the computer date.

1. Open the original invoice and record the actual returned unit as sellable or defective. A sellable return restores the original lot. A defective return must not become sellable.
2. For the fully settled, corrected ₹48,000 invoice above, the eligible return is ₹48,000, not ₹50,000. With Customer credit selected, available customer credit becomes ₹48,000; no money leaves Cash or Bank.
3. Open **Add items / exchange sale**, choose replacement after a return, select the recorded return and give a reason. A linked empty draft opens. Leaving and reopening it from history must resume the saved draft.
4. Select the actual replacement product/lot/serial and set its final price to ₹55,000. Issue the draft. Only the replacement units leave stock. This is a new invoice with a fresh number.
5. Open the customer account and apply ₹48,000 available credit to the new invoice. Remaining due is ₹7,000. Applying credit must not create a Cash/Bank receipt.
6. Receive the actual ₹7,000 difference. Customer due becomes zero. Verify exact account increase, stock, serial ownership and warranty coverage.
7. Check yesterday's closed snapshot remains identical. Today's return/profit adjustments and actual payment must appear on today's date. Check reports and customer statement across both dates.

Variant: original ₹50,000 invoice has only ₹30,000 paid, with a ₹2,000 concession. Returning the corrected ₹48,000 clears its ₹18,000 due and leaves ₹30,000 credit. Applying that to a ₹55,000 replacement leaves ₹25,000 due. This variant was verified through real local transactions, including issuing the replacement.

## Other required checks

| Case | Expected result |
|---|---|
|Increase ₹50,000 to ₹55,000 after ₹30,000 paid|Due becomes ₹25,000; no new money or stock movement until a real payment or goods transaction.|
|Fully paid ₹50,000 reduced by ₹2,000|₹2,000 available credit, not an automatic cash refund. Refund only through the existing explicit refund action.|
|Tax-adjusting price correction|Choose the affected taxable item. Check base, CGST/SGST or IGST, reason and signed adjustment record with your accountant-approved policy. Mixed-tax invoices require the correct original item.|
|Cancel an unpaid, undelivered mistaken bill|Stock/serials restore once; due zero; original number retained; a replacement draft has fresh identity and needs stock selected again.|
|Cancel paid/returned/claimed/service-linked bill|Clear rejection. Use settlement/return workflows; no deletion of receipts or stock history.|
|Additional product later|Use linked additional-items draft, select stock and issue. Original bill is preserved; new goods receive a new invoice.|
|Two staff use the same version|One change succeeds; stale request asks to reload. No duplicate credit or stock.|
|Retry after network interruption|Same request key returns the saved result. Refresh history before preparing another operation.|
|Today already closed|New change is rejected. Routine changes wait for a permitted current open day; historical closing is not rewritten.|
|Archived product on an old invoice|A price-only correction can use saved invoice data. New goods still need current active products and sellable stock.|
|Linked replacement customer changed|Rejected. No silent reassignment of another customer's credit or history.|
|Discard a linked draft|Original history remains. Creating another replacement/exchange with a new request can produce a new linked draft; a retry of the original request still returns its original result.|
|Original PDF vs adjustment record|Original invoice unchanged; separate record includes adjustment only. Test long reasons, multipage output and non-English text appearance.|
|CSV / XLSX / PDF / ZIP|Check original amount, adjustments, current value, actual receipts, applied advances/credits and due. The PDF/ZIP invoice is the original document, not a rewritten replacement.|
|Mobile 360–430px and desktop|Buttons wrap without covering totals; modal scrolls; fields/reason/preview/confirm remain visible; keyboard and close controls work. Physical-device appearance remains manual verification.|

## Cases deliberately stopped for reconciliation

- A whole-invoice adjustment across several items has no approved item-level return allocation. Later returns are blocked; select the affected item when recording a price change whenever its return may be needed.
- A corrected invoice that also has round-off needs explicit return-value reconciliation; the app does not guess the last paise.
- Missing legacy totals, lot balances, tracking data or unknown serial ownership must be reconciled before cancellation.
- Direct wrong-recorded item/serial changes, wrong-customer/tax-identity changes, historical reopen/reclose, editing posted purchase bills and reusing cancelled issued invoice numbers are not implemented.

Report the invoice/reference, steps, expected result and actual result for any failure. Do not repair a failed test by directly overwriting customer due, account balances or stock in MongoDB.
