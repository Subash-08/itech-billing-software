# Service job editing and numbering

## Category, tax and invoice design

Using Business category to choose sensible defaults is appropriate. Keep Bill tax type separately visible: category describes the work/product; tax type decides the tax calculation and numbering. Explicitly switching category now resets its tax/template defaults; after that you can choose a different tax type.

Follow-up fix: switching back from Service/Non-GST to New goods now selects GST, the GST Sales Invoice template and the INV preview. Used goods defaults to Non-GST, the Non-GST Sales Invoice template and NG; GST remains selectable afterward. Adding a used product as the first item in a fresh bill also follows this default unless tax was explicitly chosen. Service selects Non-GST and Service Invoice, except that taxable consumed parts retain their tax and can make the bill Mixed. Known item tax rates are restored; unknown rates are shown as 0% with a review message. Rates, quantities, discounts, stock and serial selections are retained. Incompatible rows still block changing sales/service category. Drafts reusing a cancelled number retain their original tax classification.

For the latest follow-up, 22 focused tax/category/template tests and the production build (including TypeScript) passed. No database records were changed. Manual check after deployment: switch Used goods → New goods → Service and check tax type, template and expected number each time; then choose GST manually on Used goods and verify it remains selectable. Existing saved bills do not change merely by loading them.

NG is the Non-GST goods-sales series. A preview such as NG-26-27-0003 is used when an all-Non-GST goods invoice is issued, including the default Used goods bill or a New goods bill manually changed to Non-GST. Normal Non-GST service bills use SRV instead. Historical allocated NG numbers are not automatically reclaimed when an old bill's number is corrected; drafts/previews do not consume the next number.

Subsequent explicit owner request: unused/unreserved NG-26-27-0002 has now been restored as the next NG number through a separate backed-up counter correction. Refresh the live preview; its verified next number is NG-26-27-0002 until another NG invoice is issued. Prior renumbering history remains intact.

Current implemented service defaults from the preceding change:

| Choice | Amount example | Number / design |
| --- | --- | --- |
| Service, Non-GST | ₹500 stays ₹500 | SRV / Service Invoice |
| Service, GST, exclusive, 18% | ₹500 + ₹90 = ₹590 | INV / GST Sales Invoice |
| Service, GST, inclusive, 18% | ₹500 already includes GST | INV / GST Sales Invoice |
| Service with taxable parts and Non-GST labour | Tax is kept per line | Mixed / INV / GST-capable design |

Do not decide tax solely from New/Used/Service. Applicable tax and a layout that can display it still need to match. This change does not reinterpret old invoice taxes or replace the category/tax defaults implemented earlier.

## Editing fixed

The old form displayed model, device serial, problem and condition fields but its live update request omitted them. Its estimate field was explicitly disabled. The server accepted only brand, accessories, notes, photos and status in that update.

For an unfinished job, Update Job now saves device category, brand, model, manufacturer serial, problem, intake condition, accessories and current estimate, along with the existing notes/status/photo update. It uses one transaction and the job version, so a stale screen cannot overwrite a newer save. Invalid amounts and blank required fields are rejected.

An estimate change adds an estimate-history revision. If no explicit approval/rejection status is selected, the changed estimate returns to Pending; ongoing work status is retained. The estimate does not record a receipt, change stock or alter an already-issued invoice. Device changes also leave an issued invoice's historical content intact; use the separate invoice correction workflow for a bill change.

Delivered, Cancelled and Unrepaired jobs do not expose Update Job. The server also blocks detail edits, reopening and estimate changes through the separate estimate endpoint. The existing evidence-only photo path is retained without allowing it to bypass the detail lock.

Audit history now retains the relevant before/after service details. Lists and the job detail refresh after saving. The linked invoice/customer continue to use their existing internal IDs.

## Live numbering completed

The confirmed prefix is JOB, not OB. The oldest job starts at 2304:

| Old number | New number | Customer / device |
| --- | --- | --- |
| JOB-2027-0001 | JOB-26-27-2304 | SATHIYA MURTHI / LENOVO E41-25 |
| JOB-2027-0002 | JOB-26-27-2305 | SHOiAB / HP 15-ac103mx |
| JOB-2027-0003 | JOB-26-27-2306 | Mr.Ganesh / Dell Inspiron |
| JOB-2027-0004 | JOB-26-27-2307 | Multi computers / Lenovo Ideapad |
| JOB-2027-0005 | JOB-26-27-2308 | ISHA INFOTECH / Lenovo E41-25 |
| JOB-2027-0006 | JOB-26-27-2309 | ISHA INFOTECH / Acer Aspire E1 |
| JOB-2027-0007 | JOB-26-27-2310 | ISHA INFOTECH / HP 15-r262Tu |
| JOB-2027-0008 | JOB-26-27-2311 | Sathyasundaramoorthy / Asus Tuf A15 |

Next configured job: JOB-26-27-2312. JOB intake numbers and SRV/INV invoice numbers are separate sequences even when numeric portions happen to match.

Latest follow-up: two later intakes still used the legacy calendar-year generator. JOB-MYEH3GJA-1LS (Radhakrishnan) was corrected from JOB-2027-0009 to **JOB-26-27-2312**; JOB-MYEI2DHL-KEO (Namma Office) from JOB-2027-0010 to **JOB-26-27-2313**. The current configured next job is **JOB-26-27-2314**. The first eight jobs remain unchanged. This was a separate atomic, backed-up metadata correction using the existing tested helper, not another financial posting. Backup and verification receipts: `C:/Users/Dell/Documents/ChatGPT/itech/outputs/service-job-late-renumbering-9-10/`.

The database showed the legacy ServiceJob-2027 counter advancing to 10 while the configured prefix counter remained at 2311. Therefore these intakes did not use the updated allocator. Deploy the current source, including server/service-job-numbering.ts and its call in createServiceJob, build and restart the CRM backend before creating further jobs. A browser refresh alone cannot update the server's numbering logic.

All eight changes were committed together. Internal job IDs, status, estimate, device details, invoice links, serial states, stock quantities and financial records were retained. Eight copied number references/cached responses were updated. Invoice numbers were not changed by this migration.

Original records and references are retained in serviceJobNumberCorrections and audit history. Job records also keep old-to-new number history. The detail GET and list search can resolve the old number; internal-ID links remain unchanged. Historical audit text and previously printed labels remain historical; update physical labels as needed.

The shop's explicit service-job series is stored in serviceJobNumberSeries and remains fixed until deliberately changed. The next job is allocated in its intake transaction. Duplicate numbers abort without consuming the sequence; failed intake transactions roll back the counter. New jobs in other, unconfigured companies keep their existing numbering behavior.

Lookup indexes for current and historical job numbers are registered for normal database initialization after deployment.

Private backup outside Git:

`C:/Users/Dell/Documents/ChatGPT/itech/outputs/service-job-renumbering-20270102/before-job-number-correction.ejson`

The same directory contains verified-result.json. Do not rerun this one-off correction on routine deployments; its script detects an already-applied mapping.

## Verification and limits

Nine focused local MongoDB checks passed: field/estimate persistence, before/after audit, stale versions, invalid inputs, finished-job locks, conflicting numbers, late-failure rollback, preserved linked/financial/stock data, idempotence, next-number allocation, duplicate-allocation rollback, tenant separation and real intake retry behavior. These are grouped into nine checks in tests/service-job-edit-numbering.integration.mjs.

The production build, TypeScript validation and Git whitespace check passed. Completed tests from the preceding billing change were not repeated.

Live post-correction verification compared all eight job records against their originals excluding only number/version/history/update metadata. Invoice/reference documents were compared allowing only exact old/new copied job-number values. Daily closing, money records, customer settlements, stock lots and account balances remained identical to the backup.

Browser and mobile clicks were not run. The live number changes are already applied; the new edit behavior and future job-number allocator are local source changes until deployed. Deploy before creating additional jobs, otherwise the old server code can continue its old numbering scheme. Do not claim every unrelated application workflow was retested.

## Simple manual checks after deployment

1. Refresh Services. Verify the eight new numbers above, the same customers, estimates and statuses. Open each using its existing link.
2. Open one unfinished test job. Click Update Job. Change model to `TEST Model B`, estimate from ₹500 to ₹650, serial to `TEST-SERIAL-02`, problem and condition. Save. Reopen and verify every value in the form, list, heading and job details. Check Activity history for the change.
3. Change an approved test estimate. Verify the new estimate is Pending unless you explicitly approved it in the status selection. It must not create a payment or change an existing invoice amount.
4. Open the same unfinished job in two tabs. Save in the first, then save a different change in the second. The second must show a conflict; reload before editing again.
5. Open delivered JOB-26-27-2304, 2305 or 2306. Update Job should be absent. Its invoice link, amount, payment status and original invoice details must remain correct.
6. Create one new test intake with a customer, HP, Laptop, model `TEST Intake`, problem `Battery check`, estimate ₹500. After saving, expect JOB-26-27-2312 if no job was created since the correction. Refreshing/retrying the same request must not create another job.
7. Test an invalid/negative estimate and a blank model: save must fail without changing the job. Customer selection remains fixed for an existing job.
8. Check stock parts/serials, customer statement, cashbook and the old closed-day totals. Device/estimate edits and renumbering alone must not change balances, stock or profit.
9. Search by an old JOB-2027 number and by the new JOB-26-27 number. The same job should be found. Check a narrow phone screen for the form and action buttons.

Use a clearly labelled test job for editing tests rather than changing real customer work merely for testing. Do not create unnecessary real receipts or close a day as a test.
