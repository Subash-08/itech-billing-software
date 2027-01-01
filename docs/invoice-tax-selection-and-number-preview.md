# Invoice tax selection and expected number — implementation and checks

Implemented in the local project at `D:/AI/itech`. The deployed Ubuntu application was not changed by this work. No live invoices were issued, no live counters were advanced, and no production stock, payments or closings were changed.

## What changed

- Sales invoice creation/editable drafts now have **Bill tax type: GST / Non-GST / Mixed**, next to Business category. Purchase and quotation screens keep their existing controls.
- **Non-GST** applies to all current items and later-added products, services, shipping and other charges. Entered rates, quantities, discounts, serials and stock selections stay intact; tax and totals recalculate through the existing functions.
- **GST** restores the known previous item rates or the available catalogue rates. Existing Exempt treatment is preserved when remembered. If the old rate cannot be recovered, the line becomes Taxable at 0% and a message asks staff to choose the correct rate; the application does not invent 18%.
- **Mixed** leaves item treatments alone. Editing an individual item away from a bulk GST/Non-GST choice selects Mixed. If all actual items are Non-GST, the NG series still applies even when the selector says Mixed. The item data remains authoritative on the server.
- Saved draft/quotation/service-job lines hydrate with their existing tax treatment. Temporary remembered tax rates are cleared when loading another source or explicitly reloading the draft.
- The sales composer now displays **Expected invoice number**, using the existing read-only numbering GET. Goods use INV, services use SRV, and entirely Non-GST bills share NG. An empty draft previews the selected tax type without reserving a number.
- All three next numbers load in one request. Item/category/tax edits use that snapshot locally rather than requesting a new number per edit. Manual refresh and a stale-window-focus refresh are available; there is no background polling interval.
- A failed preview shows an inline retry message and does not prevent saving a draft. A different financial year shows a date warning. Unavailable/exhausted series show a Settings warning. The issue endpoint remains the final authority.
- Eligible reuse drafts show their fixed cancelled invoice number rather than the next-number preview. Existing server rules still require the original goods/service and Non-GST classification; the new selector does not bypass those rules.
- The preview widget is excluded from unsaved-change tracking. Merely refreshing a read-only expected number cannot create a false discard warning. Real form edits still use the existing guard.

## Template combinations

| Items | Selected template | Result |
| --- | --- | --- |
| All Non-GST | Non-GST-only | Allowed; NG numbering |
| All Non-GST | GST-capable | Allowed with a visible warning. NG numbering and zero item GST remain; the selected design may still print GST-related labels. Choose a Non-GST layout for the intended presentation. |
| Any GST, 0%-Taxable or Exempt line / mixed bill | Non-GST-only | Blocked before draft save/issue, with a message to select a GST-capable layout. Existing server validation remains in place. |
| GST / mixed bill | GST-capable | Allowed; INV or SRV according to business category |

Implicit default layout selection follows an entirely Non-GST bill when an active Non-GST template exists. Explicitly chosen layouts are retained and checked; the app does not silently override a staff choice. Archived/unavailable template checks and revision checks remain in the existing save/issue flow. If this company has no Non-GST layout, create one in Invoice templates or deliberately retain a GST-capable layout after checking its preview.

## Numbering and data safety

- No sequence reservation endpoint was added. The preview only calls `GET /api/company/invoice-numbering`.
- Draft saves still use the existing draft endpoint. Final numbering still runs inside the existing issue transaction; no client preview number is sent as an override.
- Another user may issue first. The final issued number can therefore be later than the preview; this is expected and prevents duplicate reservation.
- Stock, receipts, customer dues, profit, tax reports and daily closing continue to derive from the existing issued line data and posting workflows. No financial formula or posting-service code was changed.
- Demo does not call the live numbering API and explicitly says numbers are assigned in demo. The snapshot is keyed by company so another company does not inherit its preview.
- No database/schema migration or permission changes are required.

## Automated verification

- Application TypeScript check: passed.
- Production build (`next build --webpack`): passed, including compilation, TypeScript, static-page generation and build traces.
- Test-library compilation: passed after repairing the existing test-only `@/` alias configuration for `workspace-fetch` imports.
- 40 focused checks passed across the new tax-selection/read-only-preview tests and existing financial-calculation, report-filter and invoice-lifecycle policy regressions.
- Covered: empty drafts; goods/service/Non-GST/mixed series; zero-rated and Exempt distinctions; remembering/reverting per-item tax rates; preserving stock/serial/discount/rate data; tax on mixed lines only; inclusive/exclusive totals; template compatibility; invalid dates and April financial-year boundaries; archived number handling; company filtering; repeated preview reads without counter/audit writes.
- The new tests are included in `npm test`. No Playwright tests or live financial mutations were run. Browser interactions, physical devices and end-to-end live issue/payment/PDF flows remain manual checks below.

## Manual checks

Deploy/restart through the normal application deployment process first if testing the hosted site. Refresh the installed PWA after deployment. Use a test company/customer for test invoices; do not issue artificial bills into real accounts merely to check a preview.

1. **Read-only preview:** Note the three current next numbers in Settings. Open New invoice, switch category and tax type, refresh the preview, then leave without issuing. Settings counters must remain unchanged.
2. **GST goods:** With New goods or Used goods and a GST item, expect the current INV number. Changing New goods to Used goods must not select NG by itself.
3. **GST service:** With Service and service-only lines, expect the current SRV number. Existing restrictions against mixing goods-sale and service-job rows remain.
4. **Non-GST before adding items:** Choose Non-GST on an empty invoice. Expect NG. Add a product/service and shipping/other charges; every added line must remain Non-GST with zero GST.
5. **Non-GST after adding items:** Start with different GST rates, quantities, stock selections and discounts. Switch to Non-GST. Verify the rate numbers, quantities, discounts, lots and serials remain, while the tax treatment and totals update.
6. **GST restoration:** Switch back to GST in the same editor. Check each previous rate and any Exempt treatment. Reopen a saved Non-GST custom-charge draft and switch to GST: if no original/catalogue rate exists, expect the explicit 0%-review warning, not an invented rate.
7. **Mixed calculation sample:** With GST-exclusive entry and no discounts, add one line at ₹1,000 with 18% and one at ₹500 Non-GST. Expect GST ₹180 and total ₹1,680, using INV for goods or SRV for service. Do not mix incompatible physical product-sale/service row kinds.
8. **Inclusive/exclusive rates:** A ₹1,000 entered exclusive rate at 18% totals ₹1,180; converting that line to Non-GST totals ₹1,000. A ₹1,000 entered inclusive rate remains a ₹1,000 total on conversion, with GST removed. Review totals after changing type; the app preserves the entered rate rather than promising the same tax-inclusive total for every entry mode.
9. **Per-line override:** In Non-GST mode change one row to 18%; expect Mixed and INV/SRV. Change every row back to Non-GST; expect NG even if the selector remains Mixed.
10. **Zero/Exempt:** Use 0% or Exempt on a line. Confirm it does not select NG unless every line explicitly uses Non-GST.
11. **Non-GST bill + GST layout:** Explicitly select a GST-capable template on an all-Non-GST bill. Expect a warning, no added GST, and NG. Check invoice preview/PDF for unwanted GST labels; select the Non-GST layout if needed.
12. **GST bill + Non-GST layout:** Select a Non-GST layout, then change an item back to GST. Expect the incompatible-layout message and no save/issue until a GST-capable template is selected. Check mixed and Exempt lines too.
13. **No Non-GST template / archived template:** Confirm the form can show a clear layout choice/warning; archived/unavailable templates must still be rejected by the existing flow.
14. **Draft reopen and source loading:** Save/reopen GST, Non-GST and mixed drafts, load a quotation and load a service job. Verify their actual item tax treatments, rates, category and number preview. A Mixed selector containing only one actual tax class can reopen as that class; no artificial Mixed flag is stored.
15. **Drafts and concurrent staff:** Save several drafts without issuing; no numbers should be consumed. In a test company issue one, refresh the other draft's preview, and verify the next number advances once. The final number is assigned by the server, so a second staff member issuing first can change the final result.
16. **Cancelled-number reuse:** Open an eligible reuse draft. Expect the fixed reused number. Try an incompatible sales/service or Non-GST classification: the existing server must reject it without posting a new bill. Verify the valid same-classification flow in a test company.
17. **Network and date:** Temporarily interrupt numbering GET in the browser, retry, then restore it. Draft editing must remain usable. A stale financial-year invoice date must show a warning; normal issue-date safeguards remain.
18. **Unsaved changes:** Refresh expected number without editing and navigate away: no false discard warning. Change tax type/rates/quantity and navigate away: the existing discard warning should still appear.
19. **Demo and company isolation:** Open /demo/sales/new while logged in. There must be no live numbering request. After signing into another company, its preview must use only its own settings.
20. **Mobile/PWA:** Check the selector, expected number, refresh control, long hints and template warnings at phone/tablet widths and in the installed app. Inputs should stay within the existing responsive form layout.
21. **After a real test issue:** Confirm the issued number, PDF, invoice list, GST/Non-GST report filters, customer due and daily-closing totals agree with the chosen item treatments. Confirm stock and money move only through the existing issue/payment steps.

## Changed application/test files

- `components/documents.tsx`
- `components/invoice-number-preview.tsx` (new)
- `lib/invoice-tax-selection.ts` (new)
- `tests/invoice-tax-selection.test.mjs` (new)
- `tests/invoice-number-preview.test.mjs` (new)
- `package.json` (test command only)
- `tsconfig.test.json` (test alias resolution only)

Pre-existing changes in `app/layout.tsx` and unrelated server documentation were left untouched. The full default suite was not rerun; only the relevant focused checks were executed to avoid repeating unrelated tests.
