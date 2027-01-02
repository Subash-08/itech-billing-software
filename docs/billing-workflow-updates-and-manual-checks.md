# Billing changes and simple checks

## What changed

| Place | Change |
| --- | --- |
| Cashbook → Sales breakdown | Cash and Bank receipts now follow the receipt's invoice allocations. Payments taken after issuing a bill are included. |
| Invoice → Payment history | Added **Change account** for receipts on unclosed days. Choose the payment component, Cash/UPI/bank transfer/card, and a reason. |
| Cashbook, dashboard and daily closing | An account correction changes the Cash/Bank split without counting another customer payment. |
| Settings → Shop details | Added a declaration preview. `**bold**`, `*italic*` and `***bold italic***` are supported. |
| Invoice preview, printing and PDF generation | Declaration formatting is rendered instead of printing the asterisks. Line breaks stay in place. HTML is treated as text. |
| Enquiry form | Added **Save & create quotation**. Ordinary Save still saves only the enquiry. Pressing Enter uses ordinary Save. |
| Enquiries → Quotations | View linked quotations or attach an existing quotation for the same customer. Search and pages load 20 results at a time. |
| Quotation → Related actions | Added **View source enquiry**. The quotation keeps its enquiry link when edited. |
| Service invoice → Related actions | Added **View source service job** using the job ID already saved on the invoice. |

No live invoice, receipt, template, opening balance or numbering counter was changed during this work. Test transactions were created only in a separate localhost test database. These code changes still need deployment to your server.

## Your ₹500 cash receipt

The live records show:

- Invoice **NG-26-27-0002**, SHOiAB, dated 2 January 2027: ₹500.
- Receipt **RCP-2027-0008**: ₹500 received in Cash and allocated to this invoice.
- Remaining due: ₹0.

The stored receipt was correct. Cashbook previously expected an invoice ID directly on the money movement. This receipt connects through its allocation instead, so the old display missed it. After deploying, check this date: **Cash ₹500, Bank ₹0, outstanding ₹0** for this invoice, unless you subsequently change or reverse its payment.

An invoice settled using an earlier customer balance can legitimately show no new Cash/Bank receipt on the selected day. The fix does not invent a payment in that situation. Split receipts are divided proportionally between their invoice allocations; unused excess stays separate from invoice collections. Account shares reconcile exactly, including odd paise.

## How payment correction works

Example: you entered ₹500 as Cash, but the customer actually paid through GPay.

1. Open the invoice and find **Payment history**.
2. Click **Change account** on that receipt.
3. Choose **Bank / GPay · UPI**, enter the reason and save.
4. Cash decreases by ₹500 and Bank increases by ₹500 compared with the incorrect entry.
5. The bill amount, amount received, customer's due, stock and profit remain unchanged.
6. Cashbook and daily closing show the corrected account split. Activity history records the correction.

This is for correcting a wrongly recorded account. If you physically move correctly recorded cash into your bank, use **Move cash & bank** instead.

Rules:

- Today's receipts and older receipts on unclosed days can be corrected, provided today's business day is also open.
- A closed receipt date cannot be edited. Neither can a reversed receipt or a future-dated receipt.
- An older unclosed receipt is corrected on its original receipt date; already closed days stay untouched.
- For a split receipt, choose one component. Its amount and the other components stay unchanged.
- Bank-to-bank method changes, such as Card to UPI, change the description without moving money.
- There must be enough money in the wrongly credited account to remove that entry. An invalid destination balance also blocks saving.
- Duplicate retries do not move money twice. Stale edits must be refreshed.
- If saving fails halfway, the entire change rolls back.
- Reversing the receipt later uses its corrected account.
- A receipt shared across multiple bills is still one receipt: changing its account changes the payment history for every linked bill.
- Receipt amounts, customer refunds and payment allocations are not edited by this action.

## Enquiry and quotation checks

1. Create a sample enquiry for a test customer, requirement **Laptop upgrade**, budget ₹30,000. Click **Save enquiry**. No quotation should be created.
2. Edit it and choose **Save & create quotation**. The quotation form should open with the same customer selected.
3. Add a product or service using the existing quotation rules and save the quotation.
4. Return to Enquiries and click **Quotations** on that enquiry. The saved quotation should appear.
5. Open the quotation and use **View source enquiry**. It should open the correct enquiry.
6. Edit the quotation and save it again. Its enquiry link should remain.
7. To link an existing quotation, choose **Attach existing quotation**, search its number and click **Link quotation**.
8. Only unlinked, unconverted Draft/Shared-or-Sent/Accepted quotations for that same customer are offered. Cancelled, converted, differently linked or another customer's quotations cannot be attached.
9. Closed and won enquiries can show existing linked quotations but cannot receive a new quotation through this action.
10. A linked enquiry's customer cannot be changed to someone else. Create another enquiry for another customer.

Quotations remain optional. They do not reserve stock, take payments or issue invoices. Older quotations whose enquiry link was never saved are not guessed or automatically backfilled; attach an eligible quotation manually.

## Declaration and service link checks

1. In Settings → Shop details, enter `1. **Important condition**` and a second line `2. *Warranty note*`.
2. Confirm the preview shows bold and italic text without asterisks. Save only if you want these terms for future bills.
3. Open an invoice, check Print/PDF preview and download its PDF. Check wrapping, bold text and all numbered lines.
4. Existing issued invoices continue to use their saved seller details and declaration text. Changing Settings does not replace an older bill's saved declaration.
5. Open **INV-MYCKPXB6-PHI** and find **View source service job** under Related actions. It should open **JOB-MYCKDAN6-KU4**.
6. An invoice with no saved service-job link should not show a guessed job link.

The supplied SRV-26-27-2305 PDF was inspected. Its declaration visibly contained raw `**` markers. A generated sample PDF was also rendered and inspected after the formatting change. Browser invoice/PDF and mobile checks remain manual; no browser automation was run.

## Payment manual test with safe sample data

Use a test company or a clearly labelled test bill on an open day:

1. Create a ₹500 service invoice and receive ₹500 in Cash. Note Cash and Bank balances.
2. Confirm due ₹0 and one ₹500 receipt.
3. Change that receipt to Bank/UPI. Expect Cash **minus ₹500**, Bank **plus ₹500**, same combined funds, due ₹0 and unchanged profit.
4. Check Cashbook, dashboard, customer statement, activity and the daily closing preview. Total customer money received should still be ₹500.
5. Repeat with a ₹1,000 bill paid ₹300 Cash + ₹200 Bank. Change only the ₹300 component to Bank. Expect ₹500 received in Bank and ₹500 still due.
6. Change UPI to Card on a Bank component. Balances should not move.
7. Refresh and reopen the bill. The selected account and method should remain saved.
8. Try editing the same receipt in two tabs. The stale tab should ask you to refresh.
9. Check a closed day's bill. Its closed receipts should have no Change account action, and a direct request should also be rejected.
10. If you use the existing receipt-reversal workflow, confirm that reversing the corrected receipt removes money from the corrected account and restores the appropriate due.

Also check the enquiry modal, quotation picker, payment dialog and declaration preview on a narrow phone screen. Tables may scroll within their table container; buttons should wrap and stay accessible.

## Invoice numbering — implemented in the follow-up change

Editable Sales, Service and Non-GST prefixes, persistent counters across year-end, duplicate checks and Opening Setup support are now implemented. The earlier plan has been superseded by [the implementation report and manual checks](editable-prefixes-and-inventory-prices.md). Previously issued bills remain unchanged.

## Tests completed

- **31 new focused tests:** declaration formatting/HTML safety/PDF wrapping, receipt attribution and exact account totals, numbering beyond 9999, account correction protections and quotation linking protections.
- **62 related regression tests:** invoice detail reads, customer balances, closing settlement, PDF adjustment presentation, financial calculations and tax selection.
- **11 real localhost MongoDB checks:** receipt allocation display, account correction, correct daily closing totals, retry/stale handling, reversal afterward, quotation pagination/linking/create/edit, transaction rollback and closed-day protection.
- TypeScript check and production build passed. Generated declaration PDF visually checked.
- No live financial mutations, seed, deployment or opening finalization was performed. Full live-browser and mobile-device testing remain the manual checks above.

New developer test commands:

```text
node node_modules/typescript/bin/tsc --project tsconfig.test.json
node --test tests/billing-request-changes.test.mjs
node tests/billing-request-changes.integration.mjs
```

The integration test is restricted to `127.0.0.1:27029`, replica set `correction-test`, database `itech_billing_request_changes_test`. It never loads the live environment file. Start that separate local replica set before running it.
