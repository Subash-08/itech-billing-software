# Editable invoice prefixes and inventory purchase prices

## What changed

**Settings → Invoice numbering** now has **Printed prefix**, **Next sequence number**, a full preview and **Save numbering** for Sales, Service and Non-GST invoices.

Examples:

| Series | Prefix you choose | Next sequence | Result |
| --- | --- | --- | --- |
| Sales | `INV-26-27` | 261 | `INV-26-27-0261` |
| Service | `REPAIR` | 2306 | `REPAIR-2306` |
| Non-GST | `NG-26-27` | 3 | `NG-26-27-0003` |

You may keep the existing prefixes. Saving a different prefix affects future bills only. Prefixes are trimmed and saved in uppercase.

Prefixes and counters **do not change at year-end**. For example, after `INV-26-27-0261` on 31 March, the next bill on 1 April can be `INV-26-27-0262`. Its actual date and reporting financial year are still saved correctly. If you want `INV-27-28`, change it yourself in Settings.

Old bills, original invoice snapshots, templates, prices, payments, stock and closed-day balances are not rewritten by numbering Settings. Eligible cancelled-number reuse still follows its existing rules, including its financial-year and tax classification checks.

## Numbering rules

- Saving or previewing a draft consumes no number. Successful invoice issue allocates its number inside the same transaction as stock and money changes.
- Existing companies adopt their saved legacy sequence and used/archived invoice numbers. No mass renumbering or live data migration script is needed.
- A complete number already used or reserved cannot be selected through Settings. Use the existing dedicated reuse action for an eligible cancelled invoice.
- Sales, Service and Non-GST must have different active prefixes. A prefix already used by another company's series is allowed because companies are separate.
- A new, unused prefix can start at 1. Returning to a prefix used before must continue at or above its next available number. Earlier skipped/reserved positions are remembered too.
- Two simultaneous invoice issues receive different numbers. A stale Settings save is rejected and asks for refresh.
- After `9999`, the next number is `10000`, provided the complete number fits within the existing 16-character limit. It never wraps to 0001.
- Prefixes support A–Z, numbers, `/` and `-`, starting and ending with a letter or number. Maximum prefix length is 11 characters so four sequence digits still fit.
- A long prefix has less space for larger sequence values. For example, `ABCDEFGHIJK-9999` fits, while the next number would exceed 16 characters. The application blocks issue until you choose a suitable prefix.
- If invoice issue fails, number allocation, stock and payment changes roll back together.

**Opening Setup:** the same prefixes and first numbers can be entered while preparing a new company's opening draft. Saving the draft does not activate or consume them; finalization applies them atomically with the opening records. Existing finalized opening data stays locked. Refresh draft also refreshes the numbering state.

## Inventory changes

**Product → Overview → Product details** now shows:

- Selling price including GST.
- Purchase reference including GST.
- Purchase reference before GST.

The purchase reference is the catalogue default entered in the product form/import. It is not claimed to be the actual cost of every unit. Different receipts can have different prices; check their stock lots for the original supplier-bill price.

**Product → Stock lots** now shows:

- Received date and source/settlement description.
- Recorded stock cost per unit and whether recoverable GST is excluded or non-recoverable GST is included.
- Purchase price per unit including GST, purchase price before GST and the original supplier-bill GST rate when that bill is linked.
- A clear estimate/unavailable message where the historical purchase tax is missing.

Example: supplier-bill price before GST ₹1,000, GST 18%, price including GST ₹1,180. If the product's current GST later changes, this lot still uses its saved supplier bill's 18% rate.

If GST is already included in the lot's stock cost because it was not recoverable, the display does not add GST again. Supplier prices use the line price after its line discount; per-unit amounts are rounded to paise and do not include a separate whole-bill round-off.

Opening stock contains cost before GST but does not contain an original purchase tax record. Its GST-inclusive display is therefore labelled **estimate using current product GST**. A legacy cost with unknown tax basis is shown as unavailable instead of inventing a purchase price.

These are display changes. Inventory valuation, sale profit, supplier dues, quantities and serial numbers are unchanged.

## Simple manual checks after deployment

Use a test company for invoices you intend to issue or cancel.

1. Open **Settings → Invoice numbering**. Confirm your existing next values and prefixes are retained. Nothing changes merely by viewing the screen.
2. Set a test Sales prefix to `SHOP`, next number to `10`, then save. Expect preview `SHOP-0010`.
3. Open New invoice. Confirm its expected number. Save a draft, reopen Settings and verify the next number is still 10.
4. Issue the bill. Expect `SHOP-0010`; the next preview becomes `SHOP-0011`. Open an older bill and verify its original number and PDF details remain.
5. Repeat using a Service invoice and an all-Non-GST invoice. Each uses its own configured series. A mixed/GST sale continues to use Sales; a GST service uses Service.
6. Try a used number or an earlier reserved position. Saving must fail with an explanation. Do not bypass the normal cancellation/reuse screen.
7. Try assigning the same prefix to another series. It must be rejected. Use a different prefix.
8. Change to a new prefix, then change back to `SHOP`. It must not restart below its remembered next number.
9. In two browser tabs, load Settings, save a change in one, then save the stale form in the other. The stale form should ask you to refresh.
10. For an eligible cancelled test bill, use the existing reuse action and issue its replacement. Confirm the original cancelled PDF/history is retained and the ordinary next-number counter does not advance for the reused number.
11. In a fresh test company, enter custom prefixes in Opening Setup, save the draft and reload it. Prefixes, starting numbers, cash and bank should remain as entered. Finalize only if you intend to finalize that test company.
12. Open **CABINET POWER X ULTRA U900 W/0 SMPS BLACK → Overview** and check the two purchase-reference values. Then open **Stock lots** and compare a supplier-linked lot's before-GST/GST/inclusive amounts with its actual purchase bill.
13. Check an opening-stock lot: it should label the inclusive amount as an estimate. Check a purchase with non-recoverable GST: GST must not be added twice.
14. On a phone, confirm prefix fields and buttons fit the screen, and stock-lot columns scroll inside their table.

## Verification completed

- 167 unit/regression tests passed, including invoice rendering, reports, tax selection, cancellation rules and the new pricing/prefix helpers.
- 21 isolated local MongoDB checks passed: legacy adoption, remembered reservations, three series, draft/issue behavior, duplicate prevention, stale saves, two concurrent issues, simulated March-to-April continuation, imported archived numbers, tenant separation, 9999/length limits, rollback, custom-number cancellation/reuse, old snapshot preservation, opening finalization and stock-lot price enrichment.
- TypeScript and production build passed. An additional MongoDB query-plan check confirmed the duplicate-number lookup uses indexes for active, archived and reserved numbers.
- A test-loader extension issue found by the regression run was fixed so invoice-print tests correctly load the declaration component added earlier.
- No live company settings, counters, invoices, inventory or opening setup were modified during these tests. Tests used only a separate localhost database. No browser automation or live mobile-device test was run.

Developer commands:

```text
npm test
npm run typecheck
node tests/editable-invoice-prefixes.integration.mjs
npm run build
```

The integration test requires the separate local replica set `correction-test` at `127.0.0.1:27029`. Its database is `itech_editable_prefix_test`; it does not load the live environment file.
