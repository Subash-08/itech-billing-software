# Closed-day sales and profit report

## What changed

View report now returns and displays the invoices issued on the selected date, its profit adjustments, saved sales/receipt/expense/profit totals, and opening/movement/closing cash and bank balances. The previous closed-day response stopped after returning only the closing snapshot, so the screen's missing summary and row fields could appear empty or as zero.

Saved closing totals remain authoritative. Later invoice payments, reductions, cancellations or returns do not rewrite those day totals. The invoice rows retain their current-value/current-due/settlement presentation, clearly labelled as including later activity. Invoice links use the same internal IDs and current printed numbers. This change does not backdate adjustments or change original closing records.

Closed reports contain no profit-edit inputs, count-edit inputs, Save profit, Save counts or Finish closing action. Missed-closing action prompts are hidden on a closed report. Holidays/empty days show an explicit no-sales message. Existing notes and verified balances are displayed as text.

Profit fields remain present while locked. Header Unlock profit reloads the report and reveals trading profit, net profit and invoice/adjustment profits. Locking or expiry hides them again; API responses also redact the profit values. Zero and negative profits remain valid display values. Unlocking a closed report never makes it editable.

The counts-save endpoint now rejects closed days under the same transactional day gate as closing. Open-day count saves return the updated review version; the page keeps it so Save counts followed by Finish closing does not fail merely because saving the draft changed the gate version.

## Checks completed

- Nine focused isolated MongoDB checks passed: date/tenant filtering, closed sales rows, negative adjustment profits, locked/unlocked/expired access, fixed snapshots versus current dues, saved cash/bank balances, holiday/empty reports, no mutation on reads, rejected closed-day edits, protection with a lagging gate, open-day draft saving and successful closing after saving counts.
- Production build and TypeScript passed. No unrelated completed workflow suites were rerun.
- A read-only check using the current local implementation against live Atlas confirmed 1 January 2027 returns six sales rows, matching its saved six-invoice count, sales ₹37,450, cash closing ₹38,500 and bank closing ₹18,950. Profit remained protected. The saved closing record was unchanged. No live profit unlock was bypassed.
- Browser/mobile interactions were not automated; check them after deployment.

No live business data was modified for this feature. Only local test data was created in an isolated database.

## What to check manually after deployment

1. Go to Daily closing → 1 January 2027 → View report. Confirm the six invoice rows, sales ₹37,450, cash closing ₹38,500 and bank closing ₹18,950. Invoice rows may reflect later settlements; the headline totals must remain the saved day totals.
2. Before unlocking, the profit summary and each row's profit must say Locked. Use the header Unlock profit. Verify amounts appear, including zero/negative adjustments where applicable. Lock again and verify amounts disappear.
3. Confirm there are no editable profit or cash/bank count fields, Save buttons or Finish closing button on this closed report. Its closing note should be text. Opening a report must not create Activity or financial entries.
4. Open an invoice link and confirm it opens the correct bill. Navigate back, then choose another date; the previous date's rows must not flash under the new heading while it loads.
5. On an open day, verify profit editing after unlock, count entry and Save counts still work. At the actual end of that day, verify Finish closing uses the saved review version. Do not close a real day just to test this.
6. Check a holiday or no-sales day and a phone-width screen. The sales table should show the empty message and remain horizontally scrollable on narrow screens.

Deploy the changed source and restart the CRM. No database migration, reseeding or renumbering script is needed.
