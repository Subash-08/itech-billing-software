# New company setup and manual verification

This guide follows the current registration, Settings, contact, product and opening setup screens.
The amounts and contacts below are synthetic test data for a separate test company.
Use your actual financial records when setting up your working shop.

## 1. Register and approve a new company

Open /account on the live application and select Register company. Use a different email from your existing account.

| Registration field | What to enter |
|---|---|
| Company name | QA Computer Store |
| Your name | QA Store Owner |
| Email | A new email address you control |
| Login password | Choose a unique password of 12–128 characters |
| Separate profit password | Choose another password of 12–128 characters, different from the login password |

A new registration awaits operator approval. It cannot sign in until approved.
The existing approval command, run from D:/AI/itech by the person administering the application, is:

    npm run account:approve -- YOUR-NEW-EMAIL

This command uses the project's configured database. Verify the selected environment before running it.
Do not reuse the demo profit password for the new live account.

After approval, sign in through /account and verify the displayed email and company.
Opening /sales while signed out should take you to /account?next=%2Fsales.
Use /demo only for the independent public sample workspace.
A newly registered company should have its own empty records and opening setup in Draft.
It should not contain the old company's invoices, logo, stock, customer names or finalized cutoff.

## 2. Fill Settings → Shop details

The account's company name and the shop details are separate records. Fill Shop details after registration.

| Field | Required to save/post | Synthetic sample |
|---|---|---|
| Shop name | Yes | QA Computer Store |
| Contact phone | Yes, 10–15 digits | 9000002200 |
| Email | Optional, valid format when supplied | qa-store@example.com |
| Shop address | Yes | Test premises, Salem, Tamil Nadu |
| GSTIN | Optional, 15-character format when supplied | Leave blank for initial setup |
| State name | Yes | Tamil Nadu |
| GST state code | Yes, exactly two digits | 33 |
| Postal code | Yes, six digits | 636004 |
| Bank name / branch | Optional | TEST BANK — sample only |
| Bank account number | Optional | 000000000000 |
| IFSC | Optional | TEST0000000 |
| Invoice declaration | Optional | Thank you for your purchase. Contact the shop for service assistance. |
| Shop logo | Optional | Upload your own PNG/JPEG smaller than 5 MB |

For a disposable GST-format test, 33ABCDE1234F1Z5 is a synthetic format example.
It is not a verified registration. Use your own registered GSTIN for real invoices.
The current company form validates GSTIN format; this does not verify registration with a tax authority.
The bank account and IFSC above are deliberately fictional.
You may leave all bank fields blank instead.

Click Save changes, reload the page, and verify that all fields persist.
Upload the logo again in the new company. A private file ID belonging to the old company is not an onboarding input.
The local public/brand/itech-logo.png file can be used as an upload sample if you want to test the existing shop logo.
Verify the saved logo later in an invoice preview.

## 3. Add customers

Create these records under Customers before entering opening customer dues.

| Main field | QA Retail Buyer | QA Service Buyer |
|---|---|---|
| Customer name | QA Retail Buyer | QA Service Buyer |
| Phone number, required | 9000002201 | 9000002202 |
| Email | retail@example.com | service@example.com |
| Customer type | Individual | Individual |
| GSTIN | Blank | Blank |
| Address | Test customer address 1, Salem | Test customer address 2, Salem |
| Notes | Opening balance test customer | Service and collection test customer |

The expandable More contact, billing and delivery details fields are shown below.

| Extra field | Sample for QA Retail Buyer |
|---|---|
| Contact person | QA Buyer |
| Alternate phone | 9000002291 |
| City | Salem |
| State / territory | Tamil Nadu |
| PIN code | 636004 |
| Country | India |
| Delivery address | Leave blank to use billing address |
| Default payment period (days) | 7 |
| Credit limit (₹, blank = no limit) | 20000 |
| Preferred language | Tamil |
| Customer reference / referral | Opening setup test |

Current limitation found during this review:
the expanded payment period and credit limit are stored in the contact details, while the save API
reads separate top-level fields for the enforced credit limit and payment period. The displayed
extra fields therefore need a follow-up fix before relying on their enforcement.
For the financial test below, leave credit limit blank and verify invoice due dates explicitly.

## 4. Add suppliers

| Main field | QA Laptop Supplier | QA Parts Supplier |
|---|---|---|
| Supplier name, required | QA Laptop Supplier | QA Parts Supplier |
| Phone, optional | 9000002301 | 9000002302 |
| Email | laptops@example.com | parts@example.com |
| Credit period in days | 30 | 15 |
| GSTIN | Blank | Blank |
| Address | Test supplier address 1, Salem | Test supplier address 2, Salem |

Use the main supplier fields for this test.
The expandable contact details are also currently displayed for suppliers, but the supplier save
handler does not submit those expanded details. This is another follow-up issue.

Saving a supplier does not create a purchase, unpaid bill or bank payment.

## 5. Add product catalogue records at zero stock

These are test prices with GST set to 18% to produce simple calculations.
The category classifies the product. Select tracking explicitly.

| Product field | QA Laptop | QA Mouse | QA SSD |
|---|---|---|---|
| Product name | QA Laptop | QA Mouse | QA SSD |
| Product description / specifications | Test laptop, 8GB RAM, 256GB SSD | Test wired mouse | Test 500GB SSD |
| Category | Laptops | Mouse | Storage |
| Brand, required | Sample | Sample | Sample |
| Model / specifications | LAP-TEST | MOUSE-TEST | SSD-TEST |
| Condition | New | New | New |
| Inventory tracking | Serial tracked | Quantity tracked | Serial tracked |
| HSN | 84713010 | 84716060 | 85235100 |
| Purchase cost entry | Exclusive of GST | Exclusive of GST | Exclusive of GST |
| Purchase price entered | 20000 | 300 | 2000 |
| Selling price entry | Inclusive of GST | Inclusive of GST | Inclusive of GST |
| Selling price entered | 29500 | 590 | 2950 |
| GST rate % | 18 | 18 | 18 |
| Warranty in months | 12 | 6 | 12 |
| Low stock warning at | 1 | 2 | 1 |
| Supplier | QA Laptop Supplier | QA Parts Supplier | QA Parts Supplier |

HSN codes above are software test inputs. Use the correct classifications for your real goods.
Product creation sets catalogue defaults. Live products start with zero stock.
Serials are entered in Opening Setup or when stock is received.
Confirm the purchase reference totals are 23600, 354 and 2360 respectively.
Opening stock costs below are before GST, so enter 20000, 300 and 2000 there.

If you need a custom category, select Add new category and type its name.
Choose tracking correctly before the product is used. The application restricts later tracking changes.

## 6. Fill Opening Setup

Use the new company. Your old account's Finalized & Locked page is the historical setup of that company.

Choose the day immediately before your first operational test day as the cutoff.
For example, if the application says today is 28 December 2026, use 27 December 2026.
Use the application's actual current date when testing. All opening bill and stock dates must be on or before cutoff.

| Opening field | Sample |
|---|---|
| Opening Cutoff Date | Previous calendar day |
| Opening Physical Cash (₹) | 5000 |
| Opening Bank Balance (₹) | 45000 |
| Sales starting sequence | 1 |
| Service starting sequence | 1 |
| Non-GST starting sequence | 1 |

The expected number previews depend on the current financial year.
In financial year 2026–2027 they are INV-26-27-0001, SRV-26-27-0001 and NG-26-27-0001.
Starting numbers save in the opening draft and activate on finalization.
When continuing old numbering, enter the next unused number, not the last issued number.

### Customer Opening Receivables

Enter only the amount each customer still owes at cutoff.

| Customer | Invoice / Ref No | Date | Amount (₹) | Notes |
|---|---|---|---:|---|
| QA Retail Buyer | OLD-CUS-001 | Cutoff day or earlier | 12000 | Unpaid remainder from old bill |
| QA Service Buyer | OLD-CUS-002 | Cutoff day or earlier | 3000 | Old service balance |

If the old invoice was 20000 and the customer already paid 8000, enter 12000.
The prior 8000 is already part of your historical money position.
Do not record it again as a new receipt.

### Supplier Opening Payables

| Supplier | Bill / Ref No | Date | Amount (₹) | Notes |
|---|---|---|---:|---|
| QA Laptop Supplier | OLD-SUP-001 | Cutoff day or earlier | 20000 | Remaining amount owed |
| QA Parts Supplier | OLD-SUP-002 | Cutoff day or earlier | 5000 | Remaining amount owed |

If the supplier's old bill was 35000 and you paid 15000, enter 20000.
Existing paid stock still belongs in opening inventory even if the related payable is zero.
The opening stock rows and supplier balances are entered separately.

### Opening Inventory Lots & Serials

| Product | Batch / Lot | Qty | Unit cost before GST (₹) | Total Value (₹) | Serial Numbers |
|---|---|---:|---:|---:|---|
| QA Laptop | OPEN-LAP-01 | 2 | 20000 | 40000 | QA-LAP-0001, QA-LAP-0002 |
| QA Mouse | OPEN-MOUSE-01 | 5 | 300 | 1500 | Leave blank |
| QA SSD | OPEN-SSD-01 | 2 | 2000 | 4000 | QA-SSD-0001, QA-SSD-0002 |

Serials can be entered one per line or separated by commas.
There must be exactly one serial for each serial-tracked unit.
Quantity-tracked products must have no serials.
The form's received date defaults to cutoff. The current table has no separate received-date input.

Opening stock does not ask for a supplier or create a purchase bill.
Use opening payables separately for known unpaid supplier amounts.
If an old supplier or purchase date is unknown, record the stock as opening stock and note the source in your own records.
For real setup, use a reviewed inventory cost. The sample costs here are only for the test company.

### Expected opening reconciliation

| Summary | Expected |
|---|---:|
| Physical Cash | ₹5,000 |
| Bank Balance | ₹45,000 |
| Customer Receivables | ₹15,000 |
| Opening Stock Value | ₹45,500 |
| Supplier Payables | ₹25,000 |
| Net Opening Working Capital | ₹85,500 |
| Products / physical units | 3 products / 9 units |
| Individual serial units | 4 |

Working capital = Cash + Bank + customer dues + stock value − supplier dues.

## 7. Save, reload, review, finalize

1. Click Save draft.
2. Leave Settings and reopen Opening Setup.
3. Check every customer due, supplier bill, quantity, unit cost, batch and serial.
4. Confirm the mouse quantity is still 5, with total value 1500.
5. Confirm all totals match the table above.
6. Click Finalize opening setup, review its confirmation and confirm once.
7. Reload. The setup should show Finalized & Locked.
8. Check Inventory for 9 units, including the four serials.
9. Check customer balances of 12000 and 3000.
10. Check supplier balances of 20000 and 5000.
11. Check Cashbook's cash 5000 and bank 45000.
12. Check starting numbers and activity history.

Saving a draft should not post stock or money.
Finalization is atomic and locks the opening setup.
Changing an old finalized setup is restricted. Later stock or financial corrections use the current operational workflows.
Do not enter the same opening units again in a new purchase, or pay old balances a second time.

## 8. Create invoice templates

New accounts have separate templates. Templates created in the original company are not inherited.

Open Invoice templates → New template.
Use Tally-style layout, name it QA GST A4, review the field and column visibility, and save.
Select it as the default if it is not already the first default template.
For GST test invoices verify visible item/HSN, quantity, rate, amount, GST amounts and tax summary.
For Non-GST invoices click Non-GST template and save Tally Non-GST invoice.
Check that it has the intended title and hides GST columns, GSTIN and tax summary.
A Non-GST invoice uses the NG series when every item is explicitly set to Non-GST.
Changing business category to Used goods does not select Non-GST.
Any real GST treatment and document wording must use your business's actual circumstances.

## 9. Users & access

Verify the new name, email and company.
The current application uses shared company operational access, not separate configured Owner/Manager/Staff roles.
Profit totals use the separate profit password.
Invoice correction/cancellation access needs the administrator's explicit permission.
Signing up does not enable that permission automatically.

For the administrator, the existing permission utility is scripts/invoice-correction-permission.mjs.
It requires an explicitly selected MONGODB_URI and MONGODB_DB and the arguments:
YOUR-NEW-EMAIL allow --confirm
Do not test correction/cancellation until Users & access shows invoice corrections Enabled.
Use Refresh access after the administrator changes it.

## 10. Data & retention

You can inspect the storage provider and connection status.
Company master data export is JSON and should contain only the new company.
It is a master-data export; it is not a complete database recovery backup.
Private logo and service/warranty evidence uploads use the configured storage.
Custom Cloudinary configuration, if needed, asks for cloud name, API key, API secret and account password.
Use your own actual credentials only when testing that integration.
Default platform storage can be used first, if it is already configured.
A failed logo upload should show an error; verify upload and PDF logo separately.
Excel stock importing is currently hidden. Enter the sample opening rows manually.
The desktop shortcut returns to the live application. Demo is opened explicitly through /demo.

## 11. First operational day with exact expected totals

Use the actual current open day after finalizing cutoff.

1. Sell 1 QA Mouse for 590 inclusive of the sample 18% GST to QA Retail Buyer.
   Record 590 cash. Expected taxable sale 500, GST 90 and stock profit before GST 200.
   Stock becomes laptop 2, mouse 4, SSD 2 = 8 units.
   QA Retail Buyer's old opening due remains 12000; the new invoice is fully paid.
2. Receive 3000 by Bank/UPI from QA Service Buyer and allocate it to OLD-CUS-002.
   Their old due becomes zero.
3. Pay 5000 by Bank to QA Parts Supplier and allocate it to OLD-SUP-002.
   Their old payable becomes zero.
4. Record a shop expense of 100 from Cash.
5. Check Cashbook and Daily Closing.

| End-of-day item | Expected |
|---|---:|
| Opening cash | 5000 |
| Opening bank | 45000 |
| Cash invoice collection | +590 |
| Bank collection of opening customer due | +3000 |
| Bank supplier payment | −5000 |
| Cash shop expense | −100 |
| Expected closing cash | 5490 |
| Expected closing bank | 43000 |
| Total closing funds | 48490 |
| New sales billed | 590 |
| Total customer collections | 3590 |
| Remaining old customer dues | 12000 |
| Remaining supplier dues | 20000 |
| Trading profit before GST | 200 |
| Profit after the shop expense | 100 |

The 3000 old balance collection does not create a new sale.
The 5000 supplier payment settles the old payable separately from shop expenses.
Enter verified cash 5490 and bank 43000, review profit, save as needed and close.
A bank or cash mismatch must be investigated before closing.
Opening stock receipts belong to the cutoff and should not be counted as current-day purchases or profit.

## 12. Activity checks

Settings → Activity history shows the latest 20 audit records.
Use Refresh after a new action and View all activity for /activity with date filtering,
10/20/50 records per page and Previous/Next.

Expected onboarding events include:
- Company approved.
- Company settings initialized or updated.
- Created customer and supplier.
- Created product.
- Saved opening setup draft.
- Opening invoice sequence configured.
- Finalized opening setup.
- Template created.
- Invoice draft created, invoice issued.
- Customer receipt, supplier payment and expense events.
- Daily closing events.

Exact action labels differ by operation.
Some operations write several audit events. Equal-looking timestamps do not mean duplicate billing.
The Settings view shows internal audit details such as paise:
1500000 paise means ₹15000. The /activity screen uses friendlier action labels.
Settings timestamps and /activity timestamps should both be India time.
After more than 20 events, older entries should be found through /activity pagination.
An empty new company should show an empty state.
A failed activity fetch should show an error, not old/sample records.
A second company must not display the first company's audit records.

## 13. Negative and edge-case checks

- Registration with an existing email; approval pending; disabled account; wrong password.
- Login and profit passwords equal or shorter than 12 characters.
- Login after expiry returns to sign-in; /demo remains independent.
- Blank required shop fields, bad email, malformed GSTIN, non-two-digit state code, invalid PIN.
- Logo larger than 5 MB, unsupported format, failed upload, logo from a different company.
- Invalid phone, duplicate customer phone warning and archived customer/supplier.
- Blank product name/brand/category/HSN; negative prices; incorrect tracking.
- Custom category persists after reload.
- Opening cutoff today/future; invalid calendar date; old bills dated after cutoff.
- Zero/negative opening due; incomplete row; duplicate old bill reference. The current UI filters rows with missing parties or non-positive amounts before saving, so verify the saved row count and totals.
  Review duplicates manually: this review has not established a manual-row duplicate-reference rejection.
- Serial count too small/large, duplicated serials within and across lots, case/punctuation-normalized duplicates.
- Serials supplied for quantity-tracked goods.
- Blank/negative/fractional quantities; negative or invalid monetary costs; valid zero unit cost reviewed before use. Decimal rupee costs such as 300.50 are permitted.
- Opening stock quantity, batch and unit cost survive Save draft and reload.
- Changing the selected product in an opening row: recheck the unit cost and serials.
- A starting number of zero/decimal/negative, an already-used sequence, or a financial-year change before finalization.
- Open setup in two tabs, change the draft or counter in one, then finalize the other.
- Finalization failure must leave all stock, balances and counters unposted.
- Double-click/retry finalization must not double-post.
- Already-finalized opening setup must remain locked.
- A real new purchase after setup must add only newly received goods.
- Quantity or serial sold by another operation before issue must be checked again.
- Partly paid, fully paid, credit balance, refund, correction, cancellation and eligible number reuse:
  test these on additional test invoices after the exact first-day reconciliation above.
- Every manual change should appear in the correct company's history.
- Check all of the above in the live test company; /demo has different sample-only capabilities.

## Review outcome

Changes made for this onboarding review:
- Reload opening stock using the canonical qty field as well as legacy quantity.
- Keep valid zero costs when reloading.
- Preserve Batch/Lot through validation and save it on finalized opening stock.
- Activity history loading/error/refresh states and a link to the full activity screen.
- Consistent India timestamps and deterministic audit ordering for matching timestamps.

Validation:
- TypeScript passed.
- Focused isolated MongoDB integration checks passed for opening quantity/cost/batch,
  draft persistence, numbering, stale finalization, atomic rollback, tenant-isolated
  audit/activity reads and finalized setup protection.
- No new live account was registered, approved, seeded or finalized during this review.

Remaining issues identified:
- Expanded customer payment-period/credit-limit fields need mapping to their operational server fields.
- Expanded supplier contact details are not submitted by the current supplier form.
- The full real-browser onboarding and file-upload workflow needs your manual run.
